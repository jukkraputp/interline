//! Which files a helper changed. Git tells that in a repository. Elsewhere, and in a folder that git was told to ignore, the files are compared as they lie there.
use crate::git;
use anyhow::Result;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

/// More than this is too much to go through before and after every helper.
const MOST: usize = 50_000;
type Files = BTreeMap<PathBuf, (u64, Option<SystemTime>)>;

pub enum Watch { Git(PathBuf, String), Files(PathBuf, Option<Files>) }
impl Watch {
    pub async fn start(folder: &Path, repo: Option<&Path>) -> Result<Watch> {
        if let Some(r) = repo && !git::left_out(folder).await { return Ok(Watch::Git(r.into(), git::snapshot(r).await?)); }
        let f = folder.to_path_buf();
        Ok(Watch::Files(f.clone(), tokio::task::spawn_blocking(move || files(&f)).await?))
    }
    /// As `git diff --name-status` writes it. None when it cannot be told.
    pub async fn changed(self) -> Result<Option<String>> {
        match self {
            Watch::Git(r, before) => git::diff_names(&r, &before, &git::snapshot(&r).await?).await.map(Some),
            Watch::Files(f, before) => {
                let after = tokio::task::spawn_blocking(move || files(&f)).await?;
                Ok(before.zip(after).map(|(a, b)| compare(&a, &b)))
            }
        }
    }
}
fn compare(a: &Files, b: &Files) -> String {
    let mut out: BTreeMap<&PathBuf, char> = b.iter().filter_map(|(p, v)| match a.get(p) { None => Some((p, 'A')), Some(o) if o != v => Some((p, 'M')), _ => None }).collect();
    out.extend(a.keys().filter(|p| !b.contains_key(*p)).map(|p| (p, 'D')));
    out.iter().map(|(p, c)| format!("{c}\t{}", p.to_string_lossy().replace(std::path::MAIN_SEPARATOR, "/"))).collect::<Vec<_>>().join("\n")
}
fn files(root: &Path) -> Option<Files> {
    let (mut out, mut todo) = (Files::new(), vec![root.to_path_buf()]);
    while let Some(d) = todo.pop() {
        for e in std::fs::read_dir(&d).into_iter().flatten().flatten() {
            let (p, Ok(m)) = (e.path(), e.metadata()) else { continue };
            // A link is one entry of its own, and is not followed out of the folder.
            if m.is_dir() { if e.file_name() != ".git" { todo.push(p); } continue; }
            if out.len() >= MOST { return None; }
            if let Ok(r) = p.strip_prefix(root) { out.insert(r.into(), (m.len(), m.modified().ok())); }
        }
    }
    Some(out)
}

/// Where a helper may not write without git to bring things back: what holds everything of the person's, and what holds keys and settings.
pub fn too_wide(folder: &Path, home: &Path) -> bool {
    let Ok(rest) = folder.strip_prefix(home) else {
        // On Windows the drive is a part of its own, and holds the system beside the rest.
        if cfg!(windows) { return folder.components().count() <= 3 || folder.components().nth(2).is_some_and(|c| ["windows", "program files", "program files (x86)", "programdata"].contains(&c.as_os_str().to_string_lossy().to_lowercase().as_str())); }
        return folder.components().count() <= 2;
    };
    let parts: Vec<_> = rest.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
    match parts.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        [] => true,
        [one] => one.starts_with('.') || ["Desktop", "Documents", "Downloads", "Library", "Movies", "Music", "Pictures", "Public", "Applications", "Videos", "OneDrive"].contains(&one),
        ["Library", "CloudStorage" | "Mobile Documents", ref more @ ..] => more.len() < 2,
        ["Library" | "AppData" | ".ssh" | ".gnupg" | ".aws" | ".interline", ..] => true,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    #[test]
    fn nor_on_windows() {
        let home = Path::new(r"C:\Users\x");
        for p in [r"C:\Users\x", r"C:\Users\x\OneDrive", r"C:\Users\x\AppData\Local\a", r"C:\", r"C:\code", r"C:\Windows\System32\a", r"C:\Program Files\a\b"] { assert!(too_wide(Path::new(p), home), "{p}"); }
        for p in [r"C:\Users\x\shop", r"C:\Users\x\OneDrive\shop", r"D:\code\shop"] { assert!(!too_wide(Path::new(p), home), "{p}"); }
    }
    #[cfg(unix)]
    #[test]
    fn what_a_helper_may_not_write_in() {
        let home = Path::new("/Users/x");
        for p in ["/Users/x", "/Users/x/Documents", "/Users/x/.claude", "/Users/x/.ssh/keys", "/Users/x/Library/Preferences/a", "/Users/x/Library/CloudStorage/Drive", "/Applications", "/tmp"] { assert!(too_wide(Path::new(p), home), "{p}"); }
        for p in ["/Users/x/shop", "/Users/x/Documents/copy", "/Users/x/.codex/tmp/copy", "/Users/x/Library/CloudStorage/Drive/shop", "/private/tmp/copy", "/Volumes/disk/shop"] { assert!(!too_wide(Path::new(p), home), "{p}"); }
    }
    #[test]
    fn tells_what_changed_without_git() {
        let d = std::env::temp_dir().join(format!("interline-watch-{}", std::process::id()));
        std::fs::create_dir_all(d.join("in")).unwrap();
        for f in ["same", "in/edited", "gone"] { std::fs::write(d.join(f), "1").unwrap(); }
        let a = files(&d).unwrap();
        std::fs::write(d.join("in/edited"), "22").unwrap(); std::fs::write(d.join("in/new"), "").unwrap(); std::fs::remove_file(d.join("gone")).unwrap();
        assert_eq!(compare(&a, &files(&d).unwrap()), "D\tgone\nM\tin/edited\nA\tin/new");
        std::fs::remove_dir_all(d).unwrap();
    }
}
