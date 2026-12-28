//! Disk space. New worktrees are full checkouts, and both CLIs keep long histories, so Interline
//! says what a worktree will take, keeps some space free for the rest of the computer, and shows
//! where the space went.
use crate::say;
use crate::error::user;
use crate::git;
use crate::paths::{HOME, at, write_atomic};
use crate::types::Project;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

const MB: u64 = 1024 * 1024;

pub fn gb(mb: u64) -> String { if mb >= 1024 { format!("{:.1} GB", mb as f64 / 1024.0) } else { format!("{mb} MB") } }

/// In MB. Zero means "work it out from this disk".
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings { pub reserve_mb: u64 }

/// The disk that holds Interline's folder.
#[derive(Debug, Clone, Copy, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Volume {
    pub total_mb: u64,
    pub free_mb: u64,
    /// What must stay free, worked out if the person did not say.
    pub reserve_mb: u64,
    /// What the person set, zero included.
    pub set_mb: u64,
}
impl Volume {
    pub fn now(s: Settings) -> Option<Volume> {
        let (total, free) = (fs4::total_space(&*HOME).ok()? / MB, fs4::available_space(&*HOME).ok()? / MB);
        Some(Volume { total_mb: total, free_mb: free, set_mb: s.reserve_mb, reserve_mb: if s.reserve_mb == 0 { (total / 20).clamp(2048, 20_480) } else { s.reserve_mb } })
    }
    /// Below this, helpers are stopped: a full disk breaks databases, git and other programs.
    pub fn critical_mb(&self) -> u64 { (self.reserve_mb / 4).min(1024) }
}
pub fn load_settings() -> Settings { fs::read_to_string(at("disk.yaml")).ok().and_then(|t| serde_yaml_ng::from_str(&t).ok()).unwrap_or_default() }
pub fn save_settings(s: Settings) -> Result<()> {
    let total = Volume::now(s).map_or(u64::MAX, |v| v.total_mb);
    if s.reserve_mb != 0 && !(512..=total).contains(&s.reserve_mb) { return Err(user(say!("The reserved space has to be between 512 MB and {}, or left automatic", "พื้นที่ที่กันไว้ต้องอยู่ระหว่าง 512 MB ถึง {} หรือปล่อยเป็นอัตโนมัติ", gb(total)))); }
    write_atomic(&at("disk.yaml"), &serde_yaml_ng::to_string(&s)?)
}

/// Space a folder really takes. Links are not followed, and a file with several names counts once.
pub fn size_mb(root: &Path) -> u64 {
    let (mut bytes, mut seen, mut todo) = (0u64, HashSet::new(), vec![root.to_path_buf()]);
    while let Some(p) = todo.pop() {
        let Ok(m) = fs::symlink_metadata(&p) else { continue };
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if !m.is_dir() && m.nlink() > 1 && !seen.insert((m.dev(), m.ino())) { continue; }
            bytes += m.blocks() * 512;
        }
        #[cfg(not(unix))]
        { let _: &mut HashSet<(u64, u64)> = &mut seen; bytes += m.len(); }
        if m.is_dir() { todo.extend(fs::read_dir(&p).into_iter().flatten().flatten().map(|e| e.path())); }
    }
    bytes.div_ceil(MB)
}
pub async fn sizes(paths: Vec<PathBuf>) -> Vec<u64> {
    tokio::task::spawn_blocking(move || paths.iter().map(|p| size_mb(p)).collect()).await.unwrap_or_default()
}

/// What one new worktree of a project should take.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Estimate {
    pub worktree_mb: u64,
    /// Files in git and the ones copied along.
    pub files_mb: u64,
    /// Files outside git, such as node_modules or target, which setup or a build creates again.
    pub ignored_mb: u64,
    /// Worktrees Claude Code made in this project.
    pub claude_worktrees_mb: u64,
}
pub async fn estimate(p: &Project) -> Result<Estimate> {
    let repo = PathBuf::from(&p.path);
    let own = repo.join(".claude/worktrees");
    let copied: u64 = sizes(p.copy.iter().map(|f| repo.join(f)).collect()).await.iter().sum();
    let ignored: Vec<_> = git::ignored(&repo).await?.into_iter().filter(|f| !own.starts_with(f)).collect();
    let (files_mb, ignored_mb) = (git::checkout_bytes(&repo).await?.div_ceil(MB) + copied, sizes(ignored).await.iter().sum::<u64>().saturating_sub(copied));
    Ok(Estimate { worktree_mb: (files_mb + ignored_mb).max(1), files_mb, ignored_mb, claude_worktrees_mb: if own.exists() { sizes(vec![own]).await[0] } else { 0 } })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sizes_count_each_file_once_and_stay_inside() {
        let d = std::env::temp_dir().join(format!("interline-size-{}", std::process::id()));
        fs::create_dir_all(d.join("a")).unwrap();
        fs::write(d.join("a/big"), vec![1u8; 3 * MB as usize]).unwrap();
        fs::hard_link(d.join("a/big"), d.join("again")).unwrap();
        #[cfg(unix)] std::os::unix::fs::symlink("/usr", d.join("out")).unwrap();
        let n = size_mb(&d);
        fs::remove_dir_all(&d).unwrap();
        // Windows does not say which files are one and the same.
        assert!((if cfg!(windows) { 6..=6 } else { 3..=4 }).contains(&n), "{n}");
    }
}
