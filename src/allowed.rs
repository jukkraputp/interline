//! What the person has said yes to for good: tools of connectors and commands that sessions run from here may use without
//! asking, in one folder or in all. Interline answers for them, in turns that go by their own word. Someone who is to be
//! asked about first stays that way.
use crate::error::user;
use crate::host::{NO_FOLDER, simple_prefix};
use crate::lang::tr;
use crate::paths::{Real, at, write_atomic};
use crate::types::*;
use anyhow::Result;
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;

/// By folder, with this one for every folder.
pub const ALL: &str = "*";
pub type Rules = BTreeMap<String, Vec<String>>;
static ONE: Mutex<()> = Mutex::new(());

pub fn load() -> Rules { std::fs::read_to_string(at("allowed.yaml")).ok().and_then(|t| serde_yaml_ng::from_str::<Option<Rules>>(&t).unwrap_or_else(|e| { eprintln!("allowed.yaml: {e}"); None })).unwrap_or_default() }
fn change(f: impl FnOnce(&mut Rules)) -> Result<()> {
    let _one = ONE.lock().unwrap();
    let mut all = load();
    f(&mut all);
    all.retain(|_, r| !r.is_empty());
    write_atomic(&at("allowed.yaml"), &serde_yaml_ng::to_string(&all)?)
}
/// `mcp__Server` or `mcp__Server__tool`, as Claude Code writes them, or `run:` and how a command begins.
fn checked(rule: &str) -> Result<String> {
    let r = rule.trim();
    let bad = || user(tr("Give the name of a connector, or how a command begins", "ใส่ชื่อ connector หรือต้นคำสั่ง"));
    if r.len() > 600 || r.chars().any(char::is_control) { return Err(bad()); }
    if let Some(c) = r.strip_prefix("run:") {
        let c = c.trim();
        // One of these alone would be a yes to everything there is.
        let first = c.split_whitespace().next().unwrap_or_default().rsplit('/').next().unwrap_or_default();
        if c.is_empty() { return Err(bad()); }
        if c.split_whitespace().count() == 1 && ["sh", "bash", "zsh", "fish", "dash", "python", "python3", "node", "ruby", "perl", "sudo", "env", "eval", "exec", "xargs", "ssh", "powershell", "pwsh", "cmd", "osascript"].contains(&first) { return Err(user(tr("That would allow every command there is. Write more of the command", "แบบนี้เท่ากับอนุญาตทุกคำสั่ง ใส่คำสั่งให้ยาวกว่านี้"))); }
        return Ok(format!("run:{c}"));
    }
    let name = r.strip_prefix("mcp__").unwrap_or(r);
    if name.trim_matches('_').is_empty() || name.contains(['*', '"', '\'']) { return Err(bad()); }
    let (server, tool) = name.split_once("__").map_or((name, None), |(s, t)| (s, Some(t)));
    if plain(server) == "interline" { return Err(user(tr("Interline's own tools ask by rules of their own", "เครื่องมือของ Interline มีการถามของตัวเองอยู่แล้ว"))); }
    Ok(tool.filter(|t| !t.is_empty()).map_or_else(|| format!("mcp__{server}"), |t| format!("mcp__{server}__{t}")))
}
pub fn add(folder: &str, rule: &str) -> Result<()> {
    let rule = checked(rule)?;
    let folder = if folder == ALL { ALL.into() } else { match Path::new(folder).real() { Ok(p) if p.is_absolute() && p.is_dir() && p.parent().is_some() => p.to_string_lossy().into_owned(), _ => return Err(user(tr("This folder was not found", "ไม่พบโฟลเดอร์นี้"))) } };
    change(|all| { let r = all.entry(folder).or_default(); if !r.contains(&rule) { r.push(rule); r.sort(); } })
}
pub fn remove(folder: &str, rule: &str) -> Result<()> { change(|all| if let Some(r) = all.get_mut(folder) { r.retain(|x| x != rule); }) }

/// The two CLIs do not write the name of a connector in the same way.
fn plain(s: &str) -> String { s.chars().map(|c| if c.is_alphanumeric() { c.to_ascii_lowercase() } else { '_' }).collect() }
/// Whether a rule covers what is asked, which is written as a rule itself.
fn covers(rule: &str, asked: &str) -> bool {
    if let (Some(r), Some(a)) = (rule.strip_prefix("run:"), asked.strip_prefix("run:")) { return r == a || simple_prefix(a, r); }
    let (Some(r), Some(a)) = (rule.strip_prefix("mcp__"), asked.strip_prefix("mcp__")) else { return false };
    let split = |s: &str| s.split_once("__").map_or((plain(s), None), |(s, t)| (plain(s), Some(t.to_string())));
    let ((rs, rt), (s, t)) = (split(r), split(a));
    rs == s && (rt.is_none() || rt == t)
}
/// What "always here" would add for a request, if that can be said yes to for good.
pub fn rule_for(p: &Pending, folder: &str) -> Option<String> { p.rule.clone().filter(|_| !Path::new(folder).starts_with(at(NO_FOLDER))) }
/// Every rule that holds in a folder.
pub fn of(folder: &str) -> Vec<String> { load().into_iter().filter(|(f, _)| f == ALL || Path::new(folder).starts_with(f)).flat_map(|(_, r)| r).collect() }
pub fn lets(folder: &str, p: &Pending) -> bool { p.rule.as_ref().is_some_and(|asked| of(folder).iter().any(|r| covers(r, asked))) }
/// The rules in Claude Code's own words, without those that cannot be said in them exactly.
pub fn for_claude(rules: &[String]) -> Vec<String> {
    rules.iter().filter_map(|r| match r.strip_prefix("run:") {
        Some(c) => c.chars().all(|x| x.is_ascii_alphanumeric() || " _./:=@,+-".contains(x)).then(|| c.trim_end_matches([':', ' '])).filter(|c| !c.is_empty()).map(|c| format!("Bash({c}:*)")),
        None => { let r = r.strip_prefix("mcp__")?; let (s, t) = r.split_once("__").map_or((r, None), |(s, t)| (s, Some(t))); let s: String = s.chars().map(|c| if c.is_ascii_alphanumeric() || "_-".contains(c) { c } else { '_' }).collect(); Some(t.map_or_else(|| format!("mcp__{s}"), |t| format!("mcp__{s}__{t}"))) }
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_yes_covers_what_it_says_and_no_more() {
        for (r, a) in [("mcp__Roblox_Studio", "mcp__Roblox_Studio__upload_image"), ("mcp__Roblox Studio", "mcp__Roblox_Studio__upload_image"), ("mcp__Roblox_Studio", "mcp__Roblox Studio"), ("mcp__a__b", "mcp__a__b"), ("run:rojo upload", "run:rojo upload --asset 1"), ("run:a | b", "run:a | b")] { assert!(covers(r, a), "{r} {a}"); }
        for (r, a) in [("mcp__a__b", "mcp__a__c"), ("mcp__a__b", "mcp__a"), ("mcp__a", "mcp__ab__c"), ("run:rojo upload", "run:rojo upload; rm -rf ~"), ("run:rojo upload", "run:rojo uploads"), ("run:rojo upload", "run:rojo upload $(x)"), ("run:mcp__a", "mcp__a"), ("run:a | b", "run:a | b c")] { assert!(!covers(r, a), "{r} {a}"); }
    }
    #[test]
    fn claude_code_gets_them_in_its_own_words() {
        let r = ["run:rojo upload", "run:a | b", "run:x (y)", "mcp__Roblox Studio", "mcp__a__b"].map(String::from);
        assert_eq!(for_claude(&r), ["Bash(rojo upload:*)", "mcp__Roblox_Studio", "mcp__a__b"]);
    }
    #[test]
    fn some_would_be_a_yes_to_everything() {
        assert_eq!((checked("Roblox Studio").unwrap(), checked("mcp__a__b").unwrap(), checked("run: rojo upload ").unwrap()), ("mcp__Roblox Studio".into(), "mcp__a__b".into(), "run:rojo upload".into()));
        for r in ["", "run:", "run:bash", "run:/bin/sh", "run:sudo", "mcp__", "*", "mcp__*", "interline", "mcp__interline__ask", "run:a\nb"] { assert!(checked(r).is_err(), "{r}"); }
    }
}
