use crate::lang::tr;
use crate::say;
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
        bail!("{}", say!("git {what} failed: {}", "git {what} ไม่สำเร็จ: {}", proc::tail(format!("{}\n{}", d.out.trim(), d.err.trim()).trim(), 1500)));
    }
    Ok(d.out)
}
async fn git(cwd: &Path, args: &[&str]) -> Result<String> { raw(cwd, args, Keep::Head(1_000_000)).await }
async fn quiet(cwd: &Path, args: &[&str]) { let _ = git(cwd, args).await; }

#[derive(Debug, Serialize)]
pub struct Repo { pub root: String, pub sha: String, pub branch: String, pub dirty: bool }

pub async fn inspect(path: &str) -> Result<Repo> {
    let p = Path::new(path);
    if !p.is_absolute() || !p.is_dir() { return Err(user(say!("The folder {path} was not found", "ไม่พบโฟลเดอร์ {path}"))); }
    let root = crate::paths::native(git(p, &["rev-parse", "--show-toplevel"]).await.map_err(|_| user(tr("This folder is not a git repository yet. Run git init and make a first commit", "โฟลเดอร์นี้ยังไม่เป็น git repository รัน git init แล้ว commit ครั้งแรกก่อน")))?.trim());
    let r = Path::new(&root);
    let sha = git(r, &["rev-parse", "--verify", "HEAD"]).await.map_err(|_| user(tr("This repository has no commit yet. Make the first one before you start", "repository นี้ยังไม่มี commit สร้าง commit แรกก่อน แล้วค่อยเริ่มงาน")))?.trim().to_string();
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
        if rel.as_os_str().is_empty() || !rel.components().all(|c| matches!(c, Component::Normal(_))) { return Err(user(say!("Files to copy have to be inside the project: {f}", "ไฟล์ที่ให้คัดลอกต้องอยู่ในโปรเจกต์: {f}"))); }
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
/// Whether git leaves this folder out, such as one for things that are built.
pub async fn left_out(folder: &Path) -> bool { git(folder, &["check-ignore", "-q", "."]).await.is_ok() }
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
        if d.code != 0 { bail!("{}", say!("git {} failed: {}", "git {} ไม่สำเร็จ: {}", args[0], d.err.trim())); }
        Ok(d.out.trim().to_string())
    };
    let r = async { step(&["add", "-A"]).await?; step(&["write-tree"]).await }.await;
    let _ = fs::remove_file(&index);
    r
}

/// A commit seen as a fix: what it is called and which files it touched.
#[derive(Debug)]
pub struct Fix { pub sha: String, pub subject: String, pub at: u64, pub files: Vec<String> }
fn fixes(out: &str) -> Vec<Fix> {
    out.split('\u{1}').skip(1).filter_map(|c| {
        let mut l = c.lines();
        let mut h = l.next()?.splitn(3, '\t');
        Some(Fix { sha: h.next()?.into(), at: h.next()?.parse::<u64>().ok()? * 1000, subject: h.next()?.into(), files: l.filter(|f| !f.is_empty()).map(String::from).collect() })
    }).collect()
}
const AS_FIX: &str = "--format=%x01%H%x09%ct%x09%s";
pub async fn history(repo: &Path, most: usize) -> Result<Vec<Fix>> {
    Ok(fixes(&raw(repo, &["-c", "core.quotePath=false", "log", "--no-merges", "--name-only", "--no-renames", "-n", &most.to_string(), AS_FIX], Keep::Head(8 << 20)).await?))
}
pub async fn fix(repo: &Path, sha: &str) -> Result<Fix> {
    if !(7..=64).contains(&sha.len()) || !sha.bytes().all(|b| b.is_ascii_hexdigit()) { return Err(user(tr("A commit is given by its git hash", "commit ต้องเป็นรหัสของ git"))); }
    git(repo, &["rev-parse", "--verify", "-q", &format!("{sha}^")]).await.map_err(|_| user(tr("This commit was not found, or it is the first one and has nothing before it to compare with", "ไม่พบ commit นี้ หรือเป็น commit แรกซึ่งไม่มีของเดิมให้เทียบ")))?;
    let out = git(repo, &["-c", "core.quotePath=false", "show", "--first-parent", "--name-only", "--no-renames", AS_FIX, sha]).await?;
    fixes(&out).pop().ok_or_else(|| user(tr("Could not read this commit", "อ่าน commit นี้ไม่ได้")))
}
/// Writes files of one commit into a folder, through an index of its own. No paths means all of them.
async fn write_out(repo: &Path, commit: &str, to: &Path, paths: &[String]) -> Result<()> {
    let index = std::env::temp_dir().join(format!("interline-index-{}", crate::bridge::new_id()));
    let step = async |args: Vec<&str>| {
        let mut c = proc::command("git", repo, &vec![("GIT_INDEX_FILE".into(), Some(index.to_string_lossy().into_owned())), ("LC_ALL".into(), Some("C".into()))]);
        c.args(&args);
        let d = proc::run(c, Keep::Head(4096)).await?;
        if d.code != 0 { bail!("{}", say!("git {} failed: {}", "git {} ไม่สำเร็จ: {}", args[0], d.err.trim())); }
        Ok(())
    };
    let prefix = format!("--prefix={}/", to.display());
    let r = async {
        step(vec!["read-tree", commit]).await?;
        let mut a = vec!["checkout-index", "-f", "-q", &prefix];
        if paths.is_empty() { a.push("-a"); } else { a.push("--"); a.extend(paths.iter().map(String::as_str)); }
        step(a).await
    }.await;
    let _ = fs::remove_file(&index);
    r
}
/// The files of one commit, without any history.
pub async fn export(repo: &Path, commit: &str, to: &Path) -> Result<()> { fs::create_dir_all(to)?; write_out(repo, commit, to, &[]).await }
/// Puts these files as the commit has them, or takes them away when it has none.
pub async fn place(repo: &Path, commit: &str, files: &[String], to: &Path) -> Result<()> {
    let has = raw(repo, &["-c", "core.quotePath=false", "ls-tree", "-r", "--name-only", "--full-tree", commit], Keep::Head(16 << 20)).await?;
    let has: std::collections::HashSet<&str> = has.lines().collect();
    for f in files {
        // Whoever worked here may have left a link in the way, which would lead the writing elsewhere.
        let mut at = to.to_path_buf();
        for part in Path::new(f).components() {
            at.push(part);
            if at.symlink_metadata().is_ok_and(|m| m.file_type().is_symlink()) { fs::remove_file(&at)?; }
        }
        if !has.contains(f.as_str()) && at.is_file() { fs::remove_file(&at)?; }
    }
    let there: Vec<String> = files.iter().filter(|f| has.contains(f.as_str())).cloned().collect();
    if there.is_empty() { Ok(()) } else { write_out(repo, commit, to, &there).await }
}
/// Makes a folder a repository, with the names the person has set.
pub async fn init(at: &Path) -> Result<()> { git(at, &["init", "--quiet"]).await.map(|_| ()) }
/// Makes a folder a repository of its own, with what is in it as the only commit.
pub async fn begin(at: &Path) -> Result<()> {
    git(at, &["init", "-q", "-b", "main"]).await?;
    git(at, &["add", "-A"]).await?;
    git(at, &["-c", "user.name=Interline", "-c", "user.email=interline@localhost", "-c", "commit.gpgsign=false", "commit", "-q", "--no-verify", "--allow-empty", "-m", "Start"]).await.map(drop)
}
/// Copies a folder whole. Where the disk can share the blocks, it does.
pub async fn copy_tree(from: &Path, to: &Path) -> Result<()> {
    // Windows has no `cp`.
    if cfg!(windows) {
        fn all(from: &Path, to: &Path) -> std::io::Result<()> {
            if !from.is_dir() { return fs::copy(from, to).map(drop); }
            fs::create_dir_all(to)?;
            for f in fs::read_dir(from)? { let f = f?; all(&f.path(), &to.join(f.file_name()))?; }
            Ok(())
        }
        let (a, b) = (from.to_path_buf(), to.to_path_buf());
        return tokio::task::spawn_blocking(move || all(&a, &b)).await?.map_err(Into::into);
    }
    let tries: &[&[&str]] = if cfg!(target_os = "macos") { &[&["-cR"], &["-R"]] } else { &[&["-a", "--reflink=auto"], &["-R"]] };
    let mut last = String::new();
    for t in tries {
        let mut c = proc::command("cp", Path::new("/"), &vec![]);
        c.args(*t).arg(from).arg(to);
        let d = proc::run(c, Keep::Tail(2000)).await?;
        if d.code == 0 { return Ok(()); }
        last = d.err;
        let _ = fs::remove_dir_all(to);
    }
    bail!("{}", say!("Could not copy: {}", "คัดลอกไม่ได้: {}", last.trim()))
}
