use crate::error::user;
use crate::proc::{self, Keep};
use anyhow::{Result, bail};
use serde::Serialize;
use std::path::{Component, Path, PathBuf};
use std::fs;

async fn raw(cwd: &Path, args: &[&str], keep: Keep) -> Result<String> {
    let mut c = proc::command("git", cwd, &vec![("GIT_TERMINAL_PROMPT".into(), Some("0".into())), ("LC_ALL".into(), Some("C".into()))]);
    c.args(args);
    let d = proc::run(c, keep).await?;
    if d.code != 0 {
        let what = args.iter().find(|a| !a.starts_with('-') && !a.contains('=')).unwrap_or(&"");
        bail!("git {what} ไม่สำเร็จ: {}", proc::tail(format!("{}\n{}", d.out.trim(), d.err.trim()).trim(), 1500));
    }
    Ok(d.out)
}
async fn git(cwd: &Path, args: &[&str]) -> Result<String> { raw(cwd, args, Keep::Head(1_000_000)).await }
async fn quiet(cwd: &Path, args: &[&str]) { let _ = git(cwd, args).await; }

#[derive(Debug, Serialize)]
pub struct Repo { pub root: String, pub sha: String, pub branch: String, pub dirty: bool }

pub async fn inspect(path: &str) -> Result<Repo> {
    let p = Path::new(path);
    if !p.is_absolute() || !p.is_dir() { return Err(user(format!("ไม่พบโฟลเดอร์ {path}"))); }
    let root = git(p, &["rev-parse", "--show-toplevel"]).await.map_err(|_| user("โฟลเดอร์นี้ยังไม่เป็น git repository รัน git init แล้ว commit ครั้งแรกก่อน"))?.trim().to_string();
    let r = Path::new(&root);
    let sha = git(r, &["rev-parse", "--verify", "HEAD"]).await.map_err(|_| user("repository นี้ยังไม่มี commit สร้าง commit แรกก่อน แล้วค่อยเริ่มงาน"))?.trim().to_string();
    let branch = git(r, &["rev-parse", "--abbrev-ref", "HEAD"]).await?.trim().to_string();
    let dirty = !git(r, &["status", "--porcelain"]).await?.trim().is_empty();
    Ok(Repo { root, sha, branch, dirty })
}

pub async fn add_worktree(repo: &Path, path: &Path, branch: &str, from: &str) -> Result<()> {
    git(repo, &["worktree", "add", "-b", branch, &path.to_string_lossy(), from]).await.map(drop)
}
pub async fn remove_worktree(repo: &Path, path: &Path, branch: Option<&str>) {
    if path.exists() { quiet(repo, &["worktree", "remove", "--force", &path.to_string_lossy()]).await; }
    quiet(repo, &["worktree", "prune"]).await;
    if let Some(b) = branch { quiet(repo, &["branch", "-D", b]).await; }
}

/// What a fresh checkout takes, counting whole disk blocks.
pub async fn checkout_bytes(repo: &Path) -> Result<u64> {
    let out = raw(repo, &["ls-tree", "-r", "-l", "HEAD"], Keep::Head(64 << 20)).await?;
    Ok(out.lines().filter_map(|l| l.split_whitespace().nth(3)?.parse::<u64>().ok()).map(|n| n.div_ceil(4096) * 4096).sum())
}
/// Files and folders that git ignores, with whole folders given once.
pub async fn ignored(repo: &Path) -> Result<Vec<PathBuf>> {
    let out = raw(repo, &["-c", "core.quotePath=false", "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"], Keep::Head(4 << 20)).await?;
    Ok(out.split('\0').filter(|s| !s.is_empty()).map(|s| repo.join(s)).collect())
}
/// Copies untracked files the project needs, such as .env, and refuses paths that leave the project.
pub fn copy_extras(repo: &Path, worktree: &Path, files: &[String]) -> Result<()> {
    fn copy(from: &Path, to: &Path) -> std::io::Result<()> {
        if from.is_dir() {
            fs::create_dir_all(to)?;
            for e in fs::read_dir(from)? { let e = e?; copy(&e.path(), &to.join(e.file_name()))?; }
            return Ok(());
        }
        if let Some(d) = to.parent() { fs::create_dir_all(d)?; }
        fs::copy(from, to).map(drop)
    }
    for f in files {
        let rel: PathBuf = Path::new(f).components().filter(|c| *c != Component::CurDir).collect();
        if rel.as_os_str().is_empty() || !rel.components().all(|c| matches!(c, Component::Normal(_))) { return Err(user(format!("ไฟล์ที่ให้คัดลอกต้องอยู่ในโปรเจกต์: {f}"))); }
        if repo.join(&rel).exists() { copy(&repo.join(&rel), &worktree.join(&rel))?; }
    }
    Ok(())
}

/// Commits everything in the worktree. Returns false when nothing changed.
pub async fn commit_all(cwd: &Path, message: &str, exclude: &[String]) -> Result<bool> {
    git(cwd, &["add", "-A"]).await?;
    // Copied files such as .env must not enter history even if the project forgot to ignore them.
    for f in exclude { quiet(cwd, &["reset", "-q", "--", f]).await; }
    if git(cwd, &["diff", "--cached", "--name-only"]).await?.trim().is_empty() { return Ok(false); }
    let known = git(cwd, &["config", "user.email"]).await.is_ok_and(|s| !s.trim().is_empty());
    let mut args = if known { vec![] } else { vec!["-c", "user.name=Interline", "-c", "user.email=interline@localhost"] };
    args.extend(["-c", "commit.gpgsign=false", "commit", "-q", "--no-verify", "-m", message]);
    git(cwd, &args).await?;
    Ok(true)
}
/// Back to the last commit. Ignored files such as node_modules stay.
pub async fn reset_hard(cwd: &Path, keep: &[String]) -> Result<()> {
    git(cwd, &["reset", "-q", "--hard"]).await?;
    let mut args = vec!["clean", "-fdq"];
    for k in keep { args.extend(["-e", k]); }
    git(cwd, &args).await.map(drop)
}
pub async fn head(cwd: &Path) -> Result<String> { Ok(git(cwd, &["rev-parse", "HEAD"]).await?.trim().into()) }
pub async fn diff(cwd: &Path, from: &str, to: &str, max: usize) -> Result<String> {
    raw(cwd, &["diff", "--no-color", "--no-ext-diff", "-M", from, to], Keep::Head(max)).await
}
/// One line per changed file: how it changed, and its path.
pub async fn diff_names(cwd: &Path, from: &str, to: &str) -> Result<String> { Ok(git(cwd, &["-c", "core.quotePath=false", "diff", "--no-color", "--name-status", "-M", from, to]).await?.trim().into()) }
/// How many commits a branch has that HEAD does not.
pub async fn ahead(repo: &Path, branch: &str) -> u64 { git(repo, &["rev-list", "--count", &format!("HEAD..{branch}")]).await.ok().and_then(|s| s.trim().parse().ok()).unwrap_or(0) }

/// The working files as they are now, uncommitted and untracked ones included, as a git tree.
/// It uses an index of its own, so what the person has staged is left alone.
pub async fn snapshot(repo: &Path) -> Result<String> {
    let index = std::env::temp_dir().join(format!("interline-index-{}", crate::bridge::new_id()));
    let own = PathBuf::from(git(repo, &["rev-parse", "--path-format=absolute", "--git-path", "index"]).await?.trim());
    if own.exists() { fs::copy(&own, &index)?; } // keeps git from reading every file again
    let step = async |args: &[&str]| {
        let mut c = proc::command("git", repo, &vec![("GIT_INDEX_FILE".into(), Some(index.to_string_lossy().into_owned())), ("LC_ALL".into(), Some("C".into()))]);
        c.args(args);
        let d = proc::run(c, Keep::Head(4096)).await?;
        if d.code != 0 { bail!("git {} ไม่สำเร็จ: {}", args[0], d.err.trim()); }
        Ok(d.out.trim().to_string())
    };
    let r = async { step(&["add", "-A"]).await?; step(&["write-tree"]).await }.await;
    let _ = fs::remove_file(&index);
    r
}
