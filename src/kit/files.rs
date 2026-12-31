//! Skills and agents: files the CLI reads at the start of a session.
use crate::paths::Real;
use crate::lang::tr;
use crate::say;
use super::{From, change_claude, change_codex, claude_settings, codex_config, in_list, plugins};
use crate::accounts::home;
use crate::error::user;
use crate::git::copy_tree;
use crate::host::line;
use crate::paths::{at, user_home, write_atomic};
use crate::types::*;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind { Skills, Agents }
impl Kind {
    fn word(self) -> &'static str { match self { Kind::Skills => "skill", Kind::Agents => "agent" } }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// What the CLI calls it.
    pub name: String,
    pub about: String,
    pub from: From,
    /// The plugin it belongs to.
    pub plugin: Option<String>,
    pub path: PathBuf,
    pub on: bool,
    /// Whether the CLI can leave this one out.
    pub can_switch: bool,
    /// Why the CLI will not use it, as far as can be told from the file.
    pub problem: String,
}

/// The name and description at the top of a file. Many are not quite YAML, and both CLIs read those too.
fn head(text: &str) -> Option<(String, String)> {
    let norm = text.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    let (h, _) = norm.strip_prefix("---\n")?.split_once("\n---")?;
    if let Ok(v) = serde_yaml_ng::from_str::<Value>(h) && v.is_object() {
        let s = |k: &str| match &v[k] { Value::String(s) => s.trim().into(), Value::Number(n) => n.to_string(), _ => String::new() };
        return Some((s("name"), s("description")));
    }
    let line = |k: &str| h.lines().find_map(|l| l.strip_prefix(k)?.strip_prefix(':')).unwrap_or_default().trim().trim_matches(['"', '\'']).to_string();
    Some((line("name"), line("description")))
}
fn role(text: &str) -> Result<(String, String), String> {
    let d: toml_edit::DocumentMut = text.parse().map_err(|e: toml_edit::TomlError| say!("The TOML is not written correctly: {}", "TOML ผิดรูปแบบ: {}", e.message()))?;
    let s = |k: &str| d.get(k).and_then(|v| v.as_str()).unwrap_or_default().trim().to_string();
    if s("developer_instructions").is_empty() { return Err(tr("developer_instructions is missing", "ขาด developer_instructions").into()); }
    Ok((s("name"), s("description")))
}
/// Reads one file. `usual` is its name when the file does not give one.
fn read(kind: Kind, agent: Agent, path: &Path, usual: &str, from: From, plugin: Option<&str>) -> Entry {
    let e = |name: &str, about: String, problem: String| Entry { name: if name.is_empty() { usual.into() } else { name.into() }, about, from, plugin: plugin.map(String::from), path: path.into(), on: true, can_switch: false, problem };
    let text = match fs::read_to_string(path) { Ok(t) => t, Err(x) => return e("", String::new(), say!("Could not read the file: {x}", "อ่านไฟล์ไม่ได้: {x}")) };
    match (kind, agent) {
        (Kind::Agents, Agent::Codex) => match role(&text) { Ok((n, d)) => e(&n, d.clone(), if d.is_empty() { tr("description is missing", "ขาด description").into() } else { String::new() }), Err(p) => e("", String::new(), p) },
        // Claude calls a skill by its folder, whatever the file says, and takes the first line when nothing describes it.
        (Kind::Skills, Agent::Claude) => {
            let d = head(&text).map(|h| h.1).unwrap_or_default();
            e("", if d.is_empty() { text.lines().map(|l| l.trim_start_matches('#').trim()).find(|l| !l.is_empty() && !l.starts_with("---")).unwrap_or_default().into() } else { d }, String::new())
        }
        _ => {
            let (n, d) = head(&text).unwrap_or_default();
            let problem = if n.is_empty() || d.is_empty() { tr("name or description is missing at the top", "ขาด name หรือ description ในส่วนหัว").into() } else { String::new() };
            e(&n, d, problem)
        }
    }
}
fn stem(p: &Path) -> String { p.file_stem().unwrap_or_default().to_string_lossy().into_owned() }
fn skills_in(dir: &Path, agent: Agent, from: From, plugin: Option<&str>) -> Vec<Entry> {
    fs::read_dir(dir).into_iter().flatten().flatten().map(|d| d.path()).filter(|p| p.join("SKILL.md").is_file())
        .map(|p| read(Kind::Skills, agent, &p.join("SKILL.md"), &p.file_name().unwrap_or_default().to_string_lossy(), from, plugin)).collect()
}
/// Codex's agents, the person's and the project's, by name and what they are for.
pub fn codex_agents(a: &Account, project: &Path) -> Vec<(String, String)> {
    let mut seen = std::collections::HashSet::new();
    [project.join(".codex/agents"), folder(Kind::Agents, a)].iter().flat_map(|d| agents_in(d, Agent::Codex, From::Own, None, 0)).filter(|e| e.on && !e.name.is_empty() && seen.insert(e.name.clone())).map(|e| (e.name, e.about)).collect()
}
fn agents_in(dir: &Path, agent: Agent, from: From, plugin: Option<&str>, deep: u8) -> Vec<Entry> {
    let end = if agent == Agent::Codex { "toml" } else { "md" };
    fs::read_dir(dir).into_iter().flatten().flatten().map(|d| d.path()).flat_map(|p| {
        if p.is_dir() { return if deep > 0 { agents_in(&p, agent, from, plugin, deep - 1) } else { vec![] }; }
        if p.extension().is_none_or(|x| x != end) { return vec![]; }
        vec![read(Kind::Agents, agent, &p, &stem(&p), from, plugin)]
    }).collect()
}
fn folder(kind: Kind, a: &Account) -> PathBuf { home(a).join(match kind { Kind::Skills => "skills", Kind::Agents => "agents" }) }

pub async fn list(kind: Kind, a: &Account) -> Result<Vec<Entry>> {
    let mut all = match (kind, a.agent) {
        (_, Agent::Agy | Agent::Assistant) => return Err(crate::accounts::not_for_agy()),
        (Kind::Skills, Agent::Codex) => codex_skills(a).await?,
        (_, Agent::Codex) => agents_in(&folder(kind, a), a.agent, From::Own, None, 0),
        (_, Agent::Claude) => {
            let set = claude_settings(a)?;
            let find = |dir: &Path, from, plugin: Option<&str>| if kind == Kind::Skills { skills_in(dir, a.agent, from, plugin) } else { agents_in(dir, a.agent, from, plugin, 4) };
            let mut own = find(&folder(kind, a), From::Own, None);
            for e in &mut own {
                e.can_switch = true;
                e.on = match kind { Kind::Skills => set["skillOverrides"][&e.name] != "off", Kind::Agents => !denied(&set, &e.name) };
            }
            for p in plugins::installed(a).await.unwrap_or_default() {
                let Some(root) = &p.path else { continue };
                own.extend(find(&root.join(match kind { Kind::Skills => "skills", Kind::Agents => "agents" }), From::Plugin, Some(&p.id)).into_iter().map(|mut e| { e.on = p.on; e }));
            }
            own
        }
    };
    let rank = |f: From| match f { From::Own => 0, From::Shared => 1, From::Plugin => 2, _ => 3 };
    all.sort_by(|a, b| (rank(a.from), &a.plugin, a.name.to_lowercase()).cmp(&(rank(b.from), &b.plugin, b.name.to_lowercase())));
    Ok(all)
}
fn is_ban(v: &Value, name: &str) -> bool { v.as_str().and_then(|s| s.strip_prefix("Agent(").or(s.strip_prefix("Task("))?.strip_suffix(')')) == Some(name) }
fn denied(set: &Value, name: &str) -> bool { set["permissions"]["deny"].as_array().into_iter().flatten().any(|v| is_ban(v, name)) }

/// Codex knows which skills it has and which are off, so it is asked.
async fn codex_skills(a: &Account) -> Result<Vec<Entry>> {
    let v = line::with(a, false, Duration::from_secs(25), async |l| l.ask("skills/list", json!({ "cwds": [*crate::paths::HOME], "forceReload": true })).await).await?;
    let (mine, shared) = (folder(Kind::Skills, a), user_home().join(".agents/skills"));
    let real = |p: &Path| p.real().unwrap_or_else(|_| p.into());
    let mut all: Vec<Entry> = vec![];
    for part in v["data"].as_array().into_iter().flatten() {
        for s in part["skills"].as_array().into_iter().flatten() {
            let path = PathBuf::from(s["path"].as_str().unwrap_or_default());
            let plugin = s["pluginId"].as_str().map(String::from);
            let from = if plugin.is_some() { From::Plugin } else if s["scope"] != "user" { From::Cli } else if real(&path).starts_with(real(&shared)) && !path.starts_with(&mine) { From::Shared } else { From::Own };
            if s["scope"] == "repo" { continue; }
            let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
            let about = [&s["interface"]["shortDescription"], &s["shortDescription"], &s["description"]].into_iter().map(text).find(|s| !s.is_empty()).unwrap_or_default();
            all.push(Entry { name: text(&s["name"]), about, from, plugin, path, on: s["enabled"] != false, can_switch: true, problem: String::new() });
        }
        for e in part["errors"].as_array().into_iter().flatten() {
            let path = PathBuf::from(e["path"].as_str().unwrap_or_default());
            let name = path.parent().and_then(Path::file_name).unwrap_or_default().to_string_lossy().into_owned();
            let from = if path.starts_with(&mine) { From::Own } else if path.starts_with(&shared) { From::Shared } else { From::Plugin };
            all.push(Entry { name, about: String::new(), from, plugin: None, path, on: true, can_switch: false, problem: e["message"].as_str().unwrap_or(tr("Could not be read", "อ่านไม่ได้")).into() });
        }
    }
    Ok(all)
}

/// Only something the list shows can be reached from the page, so a made-up path gets nowhere.
async fn find(kind: Kind, a: &Account, path: &Path) -> Result<Entry> {
    list(kind, a).await?.into_iter().find(|e| e.path == path).ok_or_else(|| user(say!("This {} is gone", "ไม่พบ {} นี้แล้ว", kind.word())))
}
async fn own(kind: Kind, a: &Account, path: &Path) -> Result<Entry> {
    let e = find(kind, a, path).await?;
    if !matches!(e.from, From::Own | From::Shared) { return Err(user(say!("This {} comes from somewhere else and cannot be edited or deleted here", "{} นี้มาจากที่อื่น แก้หรือลบที่นี่ไม่ได้", kind.word()))); }
    Ok(e)
}

#[derive(Debug, Serialize)]
pub struct Opened { pub entry: Entry, pub source: String, /** Other files in the skill's folder. */ pub files: Vec<String> }
pub async fn open(kind: Kind, a: &Account, path: &Path) -> Result<Opened> {
    let entry = find(kind, a, path).await?;
    let source = fs::read_to_string(path).map_err(|e| user(say!("Could not read {}: {e}", "อ่าน {} ไม่ได้: {e}", path.display())))?;
    let mut files = vec![];
    if kind == Kind::Skills && let Some(d) = path.parent() { walk(d, d, &mut files); files.retain(|f| f != "SKILL.md"); files.sort(); }
    Ok(Opened { entry, source, files })
}
fn walk(root: &Path, dir: &Path, out: &mut Vec<String>) {
    for d in fs::read_dir(dir).into_iter().flatten().flatten() {
        if out.len() >= 200 { return; }
        let p = d.path();
        if d.file_type().is_ok_and(|t| t.is_dir()) { walk(root, &p, out); } else if let Ok(r) = p.strip_prefix(root) { out.push(r.to_string_lossy().into_owned()); }
    }
}

/// A file the CLI would ignore is not worth saving.
fn check(kind: Kind, agent: Agent, source: &str) -> Result<()> {
    let (name, about) = match (kind, agent) {
        (Kind::Agents, Agent::Codex) => role(source).map_err(user)?,
        _ => head(source).ok_or_else(|| user(tr("It has to begin with a part between two --- that gives name and description", "ต้องขึ้นต้นด้วยส่วนหัวระหว่าง --- ที่บอก name และ description")))?,
    };
    if name.is_empty() || about.is_empty() { return Err(user(tr("It needs both name and description, because agents decide by them when to call it", "ต้องมีทั้ง name และ description เพราะตัว agent ใช้ตัดสินใจว่าจะเรียกเมื่อไหร่"))); }
    Ok(())
}
fn name_ok(n: &str) -> Result<&str> {
    if !n.is_empty() && n.len() <= 64 && n.starts_with(|c: char| c.is_ascii_alphanumeric()) && n.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') { Ok(n) }
    else { Err(user(say!("The name \"{n}\" can have only a-z 0-9 and -, and up to 64 characters", "ชื่อ \"{n}\" ใช้ได้เฉพาะ a-z 0-9 และ - ยาวไม่เกิน 64 ตัว"))) }
}
pub async fn save(kind: Kind, a: &Account, path: &Path, source: &str) -> Result<()> {
    if (kind, a.agent) != (Kind::Skills, Agent::Claude) { check(kind, a.agent, source)?; }
    own(kind, a, path).await?;
    write_atomic(&path.real()?, source)
}
pub fn create(kind: Kind, a: &Account, name: &str, source: &str) -> Result<PathBuf> {
    check(kind, a.agent, source)?;
    let dir = folder(kind, a);
    let file = match (kind, a.agent) { (_, Agent::Agy | Agent::Assistant) => return Err(crate::accounts::not_for_agy()), (Kind::Skills, _) => dir.join(name_ok(name)?).join("SKILL.md"), (_, Agent::Claude) => dir.join(format!("{}.md", name_ok(name)?)), (_, Agent::Codex) => dir.join(format!("{}.toml", name_ok(name)?)) };
    if file.exists() || kind == Kind::Skills && file.parent().is_some_and(Path::exists) { return Err(user(say!("There is already a {} named {name}", "มี {} ชื่อ {name} อยู่แล้ว", kind.word()))); }
    if let Some(d) = file.parent() { fs::create_dir_all(d)?; }
    write_atomic(&file, source)?;
    Ok(file)
}

pub async fn switch(kind: Kind, a: &Account, path: &Path, on: bool) -> Result<()> {
    let e = find(kind, a, path).await?;
    if !e.can_switch { return Err(user(if e.from == From::Plugin { tr("Switch the whole plugin on or off instead", "เปิดหรือปิดที่ปลั๊กอินทั้งตัว") } else { tr("Codex cannot switch off a single agent. Delete it if you do not use it", "Codex ปิด agent ทีละตัวไม่ได้ ถ้าไม่ใช้ให้ลบ") })); }
    match (kind, a.agent) {
        (_, Agent::Codex) => line::with(a, false, Duration::from_secs(25), async |l| l.ask("skills/config/write", json!({ "path": path, "enabled": on })).await).await.map(|_| ()),
        (Kind::Skills, _) => change_claude(a, |v| forget_skill(v, &e.name, !on)),
        (Kind::Agents, _) => change_claude(a, |v| in_list(v, &["permissions", "deny"], format!("Agent({})", e.name).into(), !on, |x| is_ban(x, &e.name))),
    }
}
fn forget_skill(v: &mut Value, name: &str, off: bool) {
    if off { if !v["skillOverrides"].is_object() { v["skillOverrides"] = json!({}); } v["skillOverrides"][name] = "off".into(); return; }
    let Some(o) = v.get_mut("skillOverrides").and_then(Value::as_object_mut) else { return };
    o.shift_remove(name);
    if o.is_empty() && let Some(v) = v.as_object_mut() { v.shift_remove("skillOverrides"); }
}

/// Moves it out of the CLI's reach and into Interline's backups. A link is only taken away.
pub async fn remove(kind: Kind, a: &Account, path: &Path) -> Result<String> {
    let e = own(kind, a, path).await?;
    let thing = if kind == Kind::Skills { path.parent().unwrap_or(path) } else { path };
    let kept = if thing.is_symlink() { fs::remove_file(thing)?; String::new() } else {
        let to = at("backups").join(format!("{}-{}-{}", crate::bridge::now(), kind.word(), thing.file_name().unwrap_or_default().to_string_lossy()));
        // A rename does not cross disks.
        if fs::rename(thing, &to).is_err() {
            copy_tree(thing, &to).await?;
            if thing.is_dir() { fs::remove_dir_all(thing)?; } else { fs::remove_file(thing)?; }
        }
        to.to_string_lossy().into_owned()
    };
    // Nothing is left behind that would switch off a later one of the same name.
    match a.agent {
        Agent::Claude => change_claude(a, |v| if kind == Kind::Skills { forget_skill(v, &e.name, false) } else { in_list(v, &["permissions", "deny"], Value::Null, false, |x| is_ban(x, &e.name)) })?,
        Agent::Codex if kind == Kind::Skills && codex_config(a)?.get("skills").is_some() => change_codex(a, |d| {
            let Some(s) = d.get_mut("skills").and_then(|s| s.as_table_like_mut()) else { return Ok(()) };
            if let Some(l) = s.get_mut("config").and_then(|c| c.as_array_of_tables_mut()) { l.retain(|t| t.get("path").and_then(|p| p.as_str()).is_none_or(|p| Path::new(p) != path)); if l.is_empty() { s.remove("config"); } }
            if s.is_empty() { d.remove("skills"); }
            Ok(())
        })?,
        Agent::Codex | Agent::Agy | Agent::Assistant => {}
    }
    Ok(kept)
}

/// Gives another account the same skill or agent. Both CLIs read the same kind of skill, but not the same kind of agent.
pub async fn copy(kind: Kind, a: &Account, path: &Path, to: &Account) -> Result<()> {
    let e = find(kind, a, path).await?;
    if kind == Kind::Agents && a.agent != to.agent { return Err(user(tr("The two CLIs write agents in different ways. Use a role in a playbook to work across them", "agent ของสองค่ายเขียนคนละแบบ ใช้บทบาทใน Playbook แทนถ้าอยากใช้ข้ามค่าย"))); }
    let thing = if kind == Kind::Skills { path.parent().unwrap_or(path) } else { path };
    let (dir, name) = (folder(kind, to), thing.file_name().unwrap_or_default());
    let there = dir.join(name);
    if there.exists() || there.is_symlink() { return Err(user(say!("{} already has a {} named {}", "{} มี {} ชื่อ {} อยู่แล้ว", to.label, kind.word(), e.name))); }
    fs::create_dir_all(&dir)?;
    // What a link points at is copied, so the two do not change together by surprise.
    copy_tree(&thing.real()?, &there).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_heads_that_are_not_quite_yaml() {
        assert_eq!(head("---\nname: a\ndescription: Does things\n---\nx"), Some(("a".into(), "Does things".into())));
        assert_eq!(head("---\r\nname: a\r\ndescription: Use when: the user asks: now\r\n---\r\nx"), Some(("a".into(), "Use when: the user asks: now".into())));
        assert_eq!(head("---\nname: a\ndescription: >\n  two\n  lines\n---\n"), Some(("a".into(), "two lines".into())));
        assert_eq!(head("no head"), None);
        assert!(role("name = \"a\"\ndescription = \"b\"\n").is_err() && role("name = \"a\"\ndeveloper_instructions = \"b\"\n").is_ok());
        assert!(is_ban(&"Task(db)".into(), "db") && !is_ban(&"Agent(db2)".into(), "db") && !is_ban(&"Agent".into(), "db"));
        for bad in ["", "-a", "../x", "A", "a b", "a/b"] { assert!(name_ok(bad).is_err(), "{bad}"); }
    }
}
