//! What each account's CLI can do beyond its own tools: skills, agents, plugins and connectors.
//! Everything is read from, and changed in, the CLI's own files or through its own commands.
pub mod connectors;
pub mod files;
pub mod plugins;

use crate::paths::Real;
use crate::say;
use crate::accounts::{self, bin, env_for, home};
use crate::error::user;
use crate::paths::{HOME, write_atomic};
use crate::proc::{self, Keep};
use crate::types::*;
use anyhow::Result;
use serde::Serialize;
use serde_json::{Map, Value};
use std::fs;
use std::path::PathBuf;

/// Where something comes from, which decides what can be done with it here.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum From { Own, Shared, Plugin, Cli, Vendor, Bridge }

/// Runs one of the CLI's own commands for this account and gives what it printed.
async fn cli(a: &Account, args: &[&str]) -> Result<String> {
    let mut c = proc::command(bin(a.agent), &HOME, &env_for(a));
    c.args(args);
    let run = tokio::time::timeout(std::time::Duration::from_secs(180), proc::run(c, Keep::Head(8_000_000))).await
        .map_err(|_| user(say!("{} took more than 3 minutes, so it was stopped. Check the internet and try again", "{} ใช้เวลาเกิน 3 นาที เลยหยุดไว้ เช็กอินเทอร์เน็ตแล้วลองใหม่", a.agent.name())))?;
    let d = run.map_err(|e| if e.downcast_ref::<std::io::Error>().is_some_and(|e| e.kind() == std::io::ErrorKind::NotFound) { user(say!("The command {} was not found on this computer", "ไม่พบคำสั่ง {} ในเครื่อง", a.agent.id())) } else { e })?;
    if d.code == 0 { return Ok(d.out); }
    Err(user(say!("{} could not do it\n{}", "{} ทำให้ไม่ได้\n{}", a.agent.name(), said(&d.out, &d.err))))
}
/// The part of a failed command's words that says what went wrong.
fn said(out: &str, err: &str) -> String {
    if let Some(v) = out.lines().rev().find_map(|l| serde_json::from_str::<Value>(l).ok()) {
        // Some marketplaces have a command of their own run before an install. That is for the person to read and allow.
        if let Some(c) = v["shownCommand"]["command"].as_str() { return say!("This source wants to run a command before it installs. Read it and confirm it yourself in a terminal\n{c}", "แหล่งนี้ให้รันคำสั่งก่อนติดตั้ง อ่านและยืนยันเองใน Terminal ก่อน\n{c}"); }
        if let Some(m) = v["message"].as_str().or(v["error"].as_str()) { return m.into(); }
    }
    let words = |s: &str| s.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with("WARNING:")).collect::<Vec<_>>().join("\n");
    let e = words(err);
    proc::tail(&if e.is_empty() { words(out) } else { e }, 600).into()
}
/// Never let something typed into the page be read as an option.
fn plain<'a>(s: &'a str, what: &str) -> Result<&'a str> {
    let s = s.trim();
    if s.is_empty() || s.starts_with('-') || s.chars().any(char::is_control) { return Err(user(say!("The {what} \"{s}\" cannot be used", "{what} \"{s}\" ใช้ไม่ได้"))); }
    Ok(s)
}

fn settings_file(a: &Account) -> PathBuf { let f = home(a).join("settings.json"); f.real().unwrap_or(f) }
/// Claude's settings for this account. A file that cannot be read is an error, so that it is never written over.
fn claude_settings(a: &Account) -> Result<Value> {
    let f = settings_file(a);
    match fs::read_to_string(&f) {
        Ok(t) if t.trim().is_empty() => Ok(Value::Object(Map::new())),
        Ok(t) => serde_json::from_str::<Value>(&t).ok().filter(Value::is_object).ok_or_else(|| user(say!("{} is not written correctly. Fix it first", "{} ผิดรูปแบบ แก้ให้ถูกก่อน", f.display()))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Value::Object(Map::new())),
        Err(e) => Err(user(say!("Could not read {}: {e}", "อ่าน {} ไม่ได้: {e}", f.display()))),
    }
}
fn change_claude(a: &Account, change: impl FnOnce(&mut Value)) -> Result<()> {
    let before = claude_settings(a)?;
    let mut after = before.clone();
    change(&mut after);
    if after == before { return Ok(()); }
    fs::create_dir_all(home(a))?;
    write_atomic(&settings_file(a), &(serde_json::to_string_pretty(&after)? + "\n"))
}
/// Puts `item` in the list at `path`, or takes everything out of it that `is` picks. An emptied list goes with its key.
fn in_list(v: &mut Value, path: &[&str], item: Value, on: bool, is: impl Fn(&Value) -> bool) {
    let Some((last, parents)) = path.split_last() else { return };
    if on {
        let mut at = v;
        for k in parents { if !at[*k].is_object() { at[*k] = Value::Object(Map::new()); } at = &mut at[*k]; }
        if !at[*last].is_array() { at[*last] = Value::Array(vec![]); }
        if let Some(l) = at[*last].as_array_mut() && !l.iter().any(&is) { l.push(item); }
        return;
    }
    let mut at = Some(v);
    for k in parents { at = at.and_then(|v| v.get_mut(*k)); }
    let Some(o) = at.and_then(Value::as_object_mut) else { return };
    if let Some(l) = o.get_mut(*last).and_then(Value::as_array_mut) { l.retain(|x| !is(x)); if l.is_empty() { o.shift_remove(*last); } }
}

fn codex_config(a: &Account) -> Result<toml_edit::DocumentMut> {
    let f = accounts::codex_config(a);
    let t = match fs::read_to_string(&f) { Ok(t) => t, Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(), Err(e) => return Err(user(say!("Could not read {}: {e}", "อ่าน {} ไม่ได้: {e}", f.display()))) };
    t.parse().map_err(|e| user(say!("{} is not written correctly. Fix it first\n{e}", "{} ผิดรูปแบบ แก้ให้ถูกก่อน\n{e}", f.display())))
}
fn change_codex(a: &Account, change: impl FnOnce(&mut toml_edit::DocumentMut) -> Result<()>) -> Result<()> {
    let mut d = codex_config(a)?;
    let before = d.to_string();
    change(&mut d)?;
    let after = d.to_string();
    if after == before { return Ok(()); }
    fs::create_dir_all(home(a))?;
    let f = accounts::codex_config(a);
    write_atomic(&f.real().unwrap_or(f), &after)
}
/// The table `[outer."name"]`, made when it is not there.
fn codex_table<'a>(d: &'a mut toml_edit::DocumentMut, outer: &str, name: &str) -> Result<&'a mut dyn toml_edit::TableLike> {
    let all = d.entry(outer).or_insert_with(|| { let mut t = toml_edit::Table::new(); t.set_implicit(true); toml_edit::Item::Table(t) });
    let all = all.as_table_like_mut().ok_or_else(|| user(say!("{outer} in config.toml is not a table, so nothing was changed", "{outer} ใน config.toml ไม่ใช่ตาราง เลยไม่ได้แก้อะไร")))?;
    if all.get(name).is_none() { all.insert(name, toml_edit::table()); }
    all.get_mut(name).and_then(|t| t.as_table_like_mut()).ok_or_else(|| user(say!("{outer}.{name} in config.toml is not a table, so nothing was changed", "{outer}.{name} ใน config.toml ไม่ใช่ตาราง เลยไม่ได้แก้อะไร")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn a_list_in_settings_grows_and_shrinks_without_touching_the_rest() {
        let mut v = json!({ "zeta": 1, "permissions": { "allow": ["Read"], "deny": ["Bash(rm:*)"] }, "alpha": 2 });
        let was = v.clone();
        let is = |x: &Value| x == "Agent(db)";
        in_list(&mut v, &["permissions", "deny"], "Agent(db)".into(), true, is);
        in_list(&mut v, &["permissions", "deny"], "Agent(db)".into(), true, is);
        assert_eq!(v["permissions"]["deny"], json!(["Bash(rm:*)", "Agent(db)"]));
        assert_eq!(v.as_object().unwrap().keys().collect::<Vec<_>>(), ["zeta", "permissions", "alpha"], "the order stays");
        in_list(&mut v, &["permissions", "deny"], Value::Null, false, is);
        assert_eq!(v, was);
        let mut empty = json!({});
        in_list(&mut empty, &["permissions", "deny"], Value::Null, false, is);
        assert_eq!(empty, json!({}));
        in_list(&mut empty, &["denied"], 1.into(), true, |x| x == 1);
        in_list(&mut empty, &["denied"], 1.into(), false, |x| x == 1);
        assert_eq!(empty, json!({}));
    }
    #[test]
    fn says_what_went_wrong() {
        assert_eq!(said("", "WARNING: proceeding\n\nError: no such marketplace\n"), "Error: no such marketplace");
        assert_eq!(said("note\n{\"outcome\":\"error\",\"message\":\"Plugin x not found\"}\n", ""), "Plugin x not found");
        assert!(said("{\"shownCommand\":{\"command\":\"curl x\"}}", "").ends_with("curl x"));
        for bad in ["", " ", "-y", "a\nb"] { assert!(plain(bad, "x").is_err()); }
    }
}
