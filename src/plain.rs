//! Sessions that go by the instructions of the folder they work in and by no others: neither what the person wrote for all of
//! their work on this computer, nor what lies in the folders above the project.
use crate::accounts;
use crate::error::user;
use crate::lang::tr;
use crate::paths::{Real, at};
use crate::types::{Account, Agent};
use anyhow::Result;
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use tokio::process::Command;

/// Whether a CLI can be made to. AGY has no way.
pub fn can(agent: Agent) -> bool { agent != Agent::Agy }
pub fn refused() -> anyhow::Error { user(tr("AGY cannot leave out the instructions for the whole computer. Pick Claude Code or Codex", "AGY ปิดไฟล์คำสั่งส่วนกลางของเครื่องไม่ได้ เลือก Claude Code หรือ Codex แทน")) }

/// The top of the project: the git repository around the folder, or the folder itself.
fn root(folder: &Path) -> &Path { folder.ancestors().find(|p| p.join(".git").exists()).unwrap_or(folder) }

/// A path as a pattern. Claude Code turns a backslash into a slash, so what means something in a pattern cannot be marked with
/// one: a question mark stands for it, as for any one letter.
fn exactly(p: &Path) -> String {
    let p = p.to_string_lossy();
    let p = if cfg!(windows) { p.replace('\\', "/") } else { p.into_owned() };
    p.chars().map(|c| if "\\*[]{}()!+@|".contains(c) { '?' } else { c }).collect()
}
/// What Claude Code is told to leave out. Its files import others, which then stay out as well.
pub fn claude(a: &Account, folder: &Path) -> Value {
    let home = accounts::home(a);
    let mut out = vec![];
    let real = home.real().ok().filter(|r| *r != home);
    for h in std::iter::once(home).chain(real) { out.push(exactly(&h.join("CLAUDE.md"))); out.push(exactly(&h.join("rules")) + "/**"); }
    for d in root(folder).ancestors().skip(1) {
        for f in ["CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", ".claude/CLAUDE.md"] { out.push(exactly(&d.join(f))); }
        out.push(exactly(&d.join(".claude").join("rules")) + "/**");
    }
    json!({ "claudeMdExcludes": out })
}

/// Codex reads AGENTS.md in its own folder and cannot be told not to. So it gets a folder where everything is a link to the real
/// one, except that file: the login, the settings and the conversations stay the same, and are written to where they are.
pub fn codex(a: &Account, c: &mut Command) -> Result<()> {
    let (home, to) = (accounts::home(a), at("codex-homes").join(&a.id));
    links(&home, &to).map_err(|e| if cfg!(windows) { user(tr("On Windows, Codex can leave out the instructions for the whole computer only with Developer Mode switched on. Pick Claude Code instead", "บน Windows ต้องเปิด Developer Mode ก่อน Codex จึงจะปิดไฟล์คำสั่งส่วนกลางได้ เลือก Claude Code แทนได้")) } else { e })?;
    c.env("CODEX_HOME", &to);
    // Which hooks the person lets run is kept by where the file with them is.
    if let Some(t) = trusted(&home, &to) { c.arg("-c").arg(t); }
    Ok(())
}
fn links(home: &Path, to: &Path) -> Result<()> {
    fs::create_dir_all(to)?;
    // What Codex would otherwise make anew in there, apart from the real one.
    for d in ["sessions", "thread-writer-locks"] { fs::create_dir_all(home.join(d))?; }
    // There even before the files are: a login that comes later is found, and two that renew it at once wait for each other.
    let always = ["auth.json", "auth.lock"];
    let mut names: Vec<std::ffi::OsString> = fs::read_dir(home)?.filter_map(|e| Some(e.ok()?.file_name())).filter(|n| !n.to_string_lossy().to_uppercase().starts_with("AGENTS")).collect();
    for n in always { if !names.iter().any(|x| x == n) { names.push(n.into()); } }
    for e in fs::read_dir(to)?.filter_map(Result::ok) {
        let p = e.path();
        // Left from before: gone since, or pointing to where the account was.
        if p.is_symlink() && (!names.contains(&e.file_name()) || fs::read_link(&p)? != home.join(e.file_name())) { fs::remove_file(&p).or_else(|_| fs::remove_dir(&p))?; }
    }
    for n in names {
        let (from, there) = (home.join(&n), to.join(&n));
        if there.is_symlink() || there.exists() { continue; }
        #[cfg(unix)] let made = std::os::unix::fs::symlink(&from, &there);
        #[cfg(windows)] let made = if from.is_dir() { std::os::windows::fs::symlink_dir(&from, &there) } else { std::os::windows::fs::symlink_file(&from, &there) };
        // Another session that starts at the same moment may have been first.
        if let Err(e) = made && e.kind() != std::io::ErrorKind::AlreadyExists { return Err(e.into()); }
    }
    Ok(())
}
fn trusted(home: &Path, to: &Path) -> Option<String> {
    let d: toml_edit::DocumentMut = fs::read_to_string(home.join("config.toml")).ok()?.parse().ok()?;
    let homes: Vec<PathBuf> = [Some(home.to_path_buf()), home.real().ok()].into_iter().flatten().collect();
    let mut all = toml_edit::InlineTable::new();
    for (k, v) in d.get("hooks")?.get("state")?.as_table_like()?.iter() {
        let Some(rest) = homes.iter().find_map(|h| k.strip_prefix(&*h.to_string_lossy())).filter(|r| r.starts_with(['/', '\\'])) else { continue };
        let Some(t) = v.as_table_like() else { continue };
        let mut one = toml_edit::InlineTable::new();
        for (n, x) in t.iter() { if let Some(x) = x.as_value() { one.insert(n, x.clone().decorated("", "")); } }
        for to in [Some(to.to_path_buf()), to.real().ok()].into_iter().flatten() { all.insert(format!("{}{rest}", to.display()), one.clone().into()); }
    }
    (!all.is_empty()).then(|| format!("hooks.state={all}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_what_is_above_the_project_is_left_out() {
        let d = std::env::temp_dir().join(format!("il-plain-{}", std::process::id()));
        let repo = d.join("up (1)").join("repo");
        fs::create_dir_all(repo.join(".git")).unwrap();
        fs::create_dir_all(repo.join("sub")).unwrap();
        let a: Account = serde_json::from_value(json!({ "id": "x", "agent": "claude", "dir": d.join("cfg") })).unwrap();
        let v = claude(&a, &repo.join("sub"));
        let all: Vec<&str> = v["claudeMdExcludes"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
        assert!(all.contains(&exactly(&d.join("cfg/CLAUDE.md")).as_str()) && all.iter().any(|p| p.ends_with("cfg/rules/**")));
        assert!(all.iter().any(|p| p.ends_with("up ?1?/CLAUDE.md")), "{all:?}");
        assert!(!all.iter().any(|p| p.contains("repo")), "{all:?}");
        fs::remove_dir_all(d).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn a_home_without_agents_md_shares_everything_else() {
        let d = std::env::temp_dir().join(format!("il-links-{}", std::process::id()));
        let (home, to) = (d.join("home"), d.join("to"));
        fs::create_dir_all(&home).unwrap();
        for (f, t) in [("AGENTS.md", "x"), ("AGENTS.override.md", "x"), ("config.toml", ""), ("old", "x")] { fs::write(home.join(f), t).unwrap(); }
        links(&home, &to).unwrap();
        assert!(!to.join("AGENTS.md").exists() && !to.join("AGENTS.override.md").exists() && to.join("old").exists() && to.join("sessions").is_dir());
        // A login that comes later is there at once, and one that is renewed is written to where it was.
        fs::write(home.join("auth.json"), "one").unwrap();
        assert_eq!(fs::read_to_string(to.join("auth.json")).unwrap(), "one");
        fs::write(to.join("auth.json"), "two").unwrap();
        assert_eq!(fs::read_to_string(home.join("auth.json")).unwrap(), "two");
        fs::remove_file(home.join("old")).unwrap();
        fs::write(home.join("config.toml"), format!("[hooks.state.\"{}/hooks.json:stop:0:0\"]\ntrusted_hash = \"h\"\nenabled = true\n[hooks.state.\"/elsewhere/hooks.json:stop:0:0\"]\ntrusted_hash = \"h\"\n", home.display())).unwrap();
        links(&home, &to).unwrap();
        assert!(!to.join("old").is_symlink() && to.join("auth.json").is_symlink());
        let t = trusted(&home, &to).unwrap();
        assert!(t.starts_with("hooks.state={") && t.contains(&format!("{}/hooks.json:stop:0:0", to.display())) && !t.contains("elsewhere"), "{t}");
        fs::remove_dir_all(d).unwrap();
    }
}
