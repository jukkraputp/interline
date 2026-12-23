//! Finds the person's git projects, so they can pick one instead of walking through folders.
use crate::accounts;
use crate::paths::{at, user_home};
use crate::types::Agent;
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize)]
pub struct Found { pub name: String, pub path: PathBuf, pub used: Option<Agent>, /// When its history last moved, in ms.
    pub at: u64 }

/// Folders that hold no projects, or so many files that looking takes too long.
const SKIP: [&str; 14] = ["node_modules", "target", "dist", "build", "vendor", "Library", "Applications", "Movies", "Music", "Pictures", "Public", "venv", "snap", "miniconda3"];
/// macOS asks the person for permission when a program looks in here, so this never does so unasked.
const GUARDED: [&str; 3] = ["Desktop", "Documents", "Downloads"];

/// Projects either CLI has worked in, then whatever else is in the home folder. Newest work first.
pub fn projects() -> Vec<Found> {
    let mut all: HashMap<PathBuf, Option<Agent>> = HashMap::new();
    for a in accounts::load().unwrap_or_default() {
        for p in accounts::worked_in(&a) { if is_repo(&p) && let Ok(p) = p.canonicalize() { all.entry(p).or_insert(Some(a.agent)); } }
    }
    let mut repos = vec![];
    walk(&user_home(), 0, Instant::now() + Duration::from_secs(3), &mut repos);
    for p in repos { if let Ok(p) = p.canonicalize() { all.entry(p).or_insert(None); } }
    let own = at("").canonicalize().unwrap_or_default();
    let mut all: Vec<Found> = all.into_iter().filter(|(p, _)| !p.starts_with(&own)).map(|(path, used)| Found { name: path.file_name().unwrap_or_default().to_string_lossy().into_owned(), at: moved(&path), path, used }).collect();
    all.sort_by_key(|f| std::cmp::Reverse(f.at));
    all.truncate(500);
    all
}
/// A folder of its own. Extra worktrees and submodules have a file there instead.
fn is_repo(p: &Path) -> bool { p.join(".git").is_dir() }
fn moved(p: &Path) -> u64 {
    [".git/logs/HEAD", ".git/index", ".git"].iter().filter_map(|f| p.join(f).metadata().ok()?.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).max().unwrap_or(0)
}
fn walk(dir: &Path, depth: usize, until: Instant, out: &mut Vec<PathBuf>) {
    if depth > 0 && is_repo(dir) { out.push(dir.into()); return; }
    if depth == 5 || out.len() >= 500 || Instant::now() > until { return; }
    for d in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = d.file_name();
        let name = name.to_string_lossy();
        if name.starts_with('.') || SKIP.contains(&&*name) || (depth == 0 && cfg!(target_os = "macos") && GUARDED.contains(&&*name)) { continue; }
        // Links are left alone: they may lead in circles or to another disk.
        if d.file_type().is_ok_and(|t| t.is_dir()) { walk(&d.path(), depth + 1, until, out); }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn stops_at_a_repository_and_skips_the_rest() {
        let base = std::env::temp_dir().join(format!("interline-found-{}", std::process::id()));
        for d in ["code/app/.git", "code/app/packages/inner/.git", "code/node_modules/x/.git", ".cache/y/.git", "notes"] { std::fs::create_dir_all(base.join(d)).unwrap(); }
        std::fs::create_dir_all(base.join("code/tree")).unwrap();
        std::fs::write(base.join("code/tree/.git"), "gitdir: elsewhere").unwrap();
        let mut out = vec![];
        super::walk(&base, 0, std::time::Instant::now() + std::time::Duration::from_secs(5), &mut out);
        std::fs::remove_dir_all(&base).unwrap();
        assert_eq!(out, [base.join("code/app")]);
    }
}
