//! Messages for a Codex session that is at work in an app of its own: the ChatGPT app, or an editor. Nobody outside can reach
//! the turn that runs there, and `codex queue` only waits for its end. But Codex runs hooks after every step, and what a hook
//! says goes into the turn. So a message lies in a folder here, and a hook, which is this program again, takes it from there.
use crate::accounts::{home, own_command};
use crate::error::user;
use crate::host::line;
use crate::lang::tr;
use crate::paths::{Real, at, write_atomic};
use crate::proc;
use crate::say;
use crate::types::*;
use anyhow::Result;
use serde_json::{Value, json};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Codex puts anything longer into a file, of which the session sees only the beginning. Longer ones go the usual way.
pub const LONGEST: usize = 9000;
fn place(thread: &str) -> PathBuf { at("heed").join(thread) }

/// A message that lies ready for the next step of a session.
pub struct Laid(PathBuf);
impl Laid {
    pub fn new(thread: &str, id: &str, text: &str) -> Result<Laid> {
        static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let dir = place(thread);
        fs::create_dir_all(&dir)?;
        // In the order they came, whatever their ids are.
        let f = dir.join(format!("{:015}-{:06}-{id}.txt", crate::bridge::now(), NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
        write_atomic(&f, text)?;
        Ok(Laid(f))
    }
    pub fn taken(&self) -> bool { !self.0.exists() }
    /// Takes it back. False when the session was quicker. Only one of the two can remove a file.
    pub fn back(self) -> bool { let r = fs::remove_file(&self.0).is_ok(); if let Some(d) = self.0.parent() { let _ = fs::remove_dir(d); } r }
}
/// What was laid out when Interline closed, and nobody took since: for which session, the id and the text. It does not lie there any more after this.
pub fn left() -> Vec<(String, String, String)> {
    let mut files: Vec<PathBuf> = fs::read_dir(at("heed")).into_iter().flatten().flatten().flat_map(|d| fs::read_dir(d.path()).into_iter().flatten().flatten()).map(|f| f.path()).collect();
    files.sort_by_key(|f| f.file_name().map(ToOwned::to_owned));
    let part = |p: &Path| Some((p.parent()?.file_name()?.to_str()?.to_string(), p.file_stem()?.to_str()?.rsplit('-').next()?.to_string()));
    let all = files.iter().filter_map(|f| { let ((to, id), t) = (part(f)?, fs::read_to_string(f).ok()?); fs::remove_file(f).is_ok().then_some((to, id, t)) }).collect();
    let _ = fs::remove_dir_all(at("heed"));
    all
}

/// The hook: `interline heed`, with what Codex says about the step on its input. It never fails, and says nothing when there is nothing.
pub fn run() {
    let mut said = String::new();
    let _ = std::io::stdin().read_to_string(&mut said);
    if let Some(v) = serde_json::from_str::<Value>(&said).ok().and_then(|v| answer(&v, &at("heed"))) { println!("{v}"); }
}
fn answer(v: &Value, all: &Path) -> Option<Value> {
    // A subagent works under the session's id, but the message is not for it.
    let id = v["session_id"].as_str().filter(|i| crate::outside::plain(i) && v["agent_id"].is_null())?;
    let dir = all.join(id);
    let mut files: Vec<PathBuf> = fs::read_dir(&dir).ok()?.flatten().map(|f| f.path()).filter(|f| f.extension().is_some_and(|e| e == "txt")).collect();
    files.sort();
    let mut out = String::new();
    for f in files {
        let Ok(t) = fs::read_to_string(&f) else { continue };
        // The rest comes with the next step.
        if !out.is_empty() && out.len() + t.len() > LONGEST { break; }
        if fs::remove_file(&f).is_err() { continue; }
        if !out.is_empty() { out.push_str("\n\n"); }
        out.push_str(&t);
    }
    let _ = fs::remove_dir(&dir);
    (!out.is_empty()).then(|| json!({ "hookSpecificOutput": { "hookEventName": "PostToolUse", "additionalContext": out } }))
}

fn file(a: &Account) -> PathBuf { home(a).join("hooks.json") }
fn mine() -> Value { json!({ "hooks": [{ "type": "command", "command": own_command(&["heed"]), "timeout": 5, "additionalContextLimit": 10_000 }] }) }
fn is_mine(g: &Value) -> bool { g["hooks"].as_array().is_some_and(|h| h.len() == 1 && h[0]["command"].as_str().is_some_and(|c| c.ends_with(" 'heed'"))) }
/// Where the hook stands in the file, when it is the one of this very program.
fn stands(v: &Value) -> Option<usize> { v["hooks"]["PostToolUse"].as_array()?.iter().position(|g| *g == mine()) }
/// Whether Codex runs the hook: it is there, and the person has let it. Sessions that were open before may not have it yet.
pub fn installed(a: &Account) -> bool {
    if a.agent != Agent::Codex || cfg!(windows) { return false; }
    let f = file(a);
    let Some(i) = fs::read_to_string(&f).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).as_ref().and_then(stands) else { return false };
    let Some(d) = fs::read_to_string(crate::accounts::codex_config(a)).ok().and_then(|t| t.parse::<toml_edit::DocumentMut>().ok()) else { return false };
    let Some(all) = d.get("hooks").and_then(|h| h.get("state")).and_then(|s| s.as_table_like()) else { return false };
    let end = format!("hooks.json:post_tool_use:{i}:0");
    all.iter().any(|(k, s)| k.ends_with(&end) && s.get("trusted_hash").is_some_and(|h| h.as_str().is_some_and(|h| !h.is_empty())) && s.get("enabled").and_then(|e| e.as_bool()) != Some(false))
}
/// Adds the hook or takes it out. The person's own hooks stay as they are, and in their places: Codex remembers by these which of them it may run.
pub async fn set(a: &Account, on: bool) -> Result<()> {
    if a.agent != Agent::Codex { return Err(user(tr("Only Codex needs this", "ส่วนนี้มีไว้สำหรับ Codex เท่านั้น"))); }
    if cfg!(windows) { return Err(user(tr("This does not work on Windows yet", "ส่วนนี้ยังใช้บน Windows ไม่ได้"))); }
    let f = file(a);
    let before = fs::read_to_string(&f).unwrap_or_default();
    let wrong = || user(say!("{} is not written correctly, so nothing was changed", "{} ผิดรูปแบบ เลยไม่ได้แก้อะไร", f.display()));
    let mut v: Value = if before.trim().is_empty() { json!({}) } else { serde_json::from_str(&before).map_err(|_| wrong())? };
    if !change(&mut v, on) { return Err(wrong()); }
    let after = format!("{}\n", serde_json::to_string_pretty(&v)?);
    if after != before && (on || !before.is_empty()) {
        fs::create_dir_all(home(a))?;
        let real = f.real().unwrap_or_else(|_| f.clone());
        if !before.is_empty() { fs::copy(&real, real.with_extension("json.before-interline"))?; }
        write_atomic(&real, &after)?;
    }
    if !on { return Ok(()); }
    // Codex runs no hook that the person has not looked at. They have: the page says what it does, and this is their click. Only this one is let.
    let want = own_command(&["heed"]);
    line::with(a, false, Duration::from_secs(30), async |l| {
        let all = l.ask("hooks/list", json!({ "cwds": [home(a)] })).await?;
        let h = all["data"][0]["hooks"].as_array().into_iter().flatten().find(|h| h["command"] == want.as_str()).cloned()
            .ok_or_else(|| user(tr("This Codex does not run hooks. It may be too old, or they are switched off in it", "Codex ตัวนี้ไม่รัน hook อาจเก่าเกินไปหรือปิด hook ไว้")))?;
        let key = h["key"].as_str().unwrap_or_default();
        l.ask("config/batchWrite", json!({ "edits": [{ "keyPath": "hooks.state", "value": { key: { "trusted_hash": h["currentHash"], "enabled": true } }, "mergeStrategy": "upsert" }], "reloadUserConfig": true })).await?;
        Ok(())
    }).await?;
    if installed(a) { Ok(()) } else { Err(user(tr("Codex saved it, but the hook does not show in its settings", "Codex บันทึกแล้ว แต่ยังอ่านไม่เจอ hook ในการตั้งค่า"))) }
}
/// False when the file is not what Codex takes.
fn change(v: &mut Value, on: bool) -> bool {
    let Some(top) = v.as_object_mut() else { return false };
    let Some(hooks) = top.entry("hooks").or_insert_with(|| json!({})).as_object_mut() else { return false };
    let Some(all) = hooks.entry("PostToolUse").or_insert_with(|| json!([])).as_array_mut() else { return false };
    let had = all.iter().position(is_mine);
    match (had, on) {
        (Some(i), true) => all[i] = mine(),
        (None, true) => all.push(mine()),
        // An empty one keeps those behind it in their places.
        (Some(i), false) => if i + 1 == all.len() { all.pop(); } else { all[i] = json!({ "hooks": [] }); },
        (None, false) => {}
    }
    if all.is_empty() { hooks.remove("PostToolUse"); }
    true
}

/// Takes the messages of this program out of Codex's own queue, so that they can go into the turn that runs. The session keeps the rest.
pub async fn pull(a: &Account, thread: &str, ours: impl Fn(&str) -> bool) -> Result<Vec<String>> {
    line::with(a, false, Duration::from_secs(30), async |l| {
        let all = l.ask("thread/queue/list", json!({ "threadId": thread, "limit": 100 })).await?;
        let mut out = vec![];
        for q in all["data"].as_array().into_iter().flatten() {
            let Some(t) = q["input"].as_array().filter(|i| i.len() == 1).and_then(|i| i[0]["text"].as_str()).filter(|t| t.len() <= LONGEST && ours(t)) else { continue };
            // The app may have begun with it in the meantime.
            if l.ask("thread/queue/delete", json!({ "threadId": thread, "queuedSubmissionId": q["id"] })).await?["deleted"] == true { out.push(t.to_string()); }
        }
        Ok(out)
    }).await.map_err(|e| { eprintln!("codex queue: {}", proc::headline(&format!("{e:#}"), 200)); e })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_step_takes_what_lies_ready_for_its_session_once() {
        let all = std::env::temp_dir().join(format!("interline-heed-{}", std::process::id()));
        let dir = all.join("t-1");
        let lay = |n: &str, t: &str| { fs::create_dir_all(&dir).unwrap(); fs::write(dir.join(n), t).unwrap(); };
        let ask = |v: Value| answer(&v, &all).map(|v| v["hookSpecificOutput"]["additionalContext"].as_str().unwrap().to_string());
        assert_eq!(ask(json!({ "session_id": "t-1" })), None);
        lay("2-b.txt", "second"); lay("1-a.txt", "first");
        assert_eq!(ask(json!({ "session_id": "t-2" })), None); assert_eq!(ask(json!({ "session_id": "../t-1" })), None);
        assert_eq!(ask(json!({ "session_id": "t-1", "agent_id": "x" })), None, "a subagent is not who it is for");
        assert_eq!(ask(json!({ "session_id": "t-1" })).as_deref(), Some("first\n\nsecond"));
        assert_eq!(ask(json!({ "session_id": "t-1" })), None);
        lay("1.txt", &"a".repeat(LONGEST - 10)); lay("2.txt", "what comes after");
        assert_eq!(ask(json!({ "session_id": "t-1" })).map(|t| t.len()), Some(LONGEST - 10)); assert_eq!(ask(json!({ "session_id": "t-1" })).as_deref(), Some("what comes after"));
        let _ = fs::remove_dir_all(all);
    }
    #[test]
    fn the_hooks_of_the_person_stay_where_they_are() {
        let own = json!({ "hooks": { "PostToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "lint" }] }], "Stop": [] }, "note": 1 });
        let mut v = own.clone();
        assert!(change(&mut v, true) && change(&mut v, true)); assert_eq!(v["hooks"]["PostToolUse"].as_array().unwrap().len(), 2); assert_eq!(stands(&v), Some(1));
        let mut w = v.clone(); w["hooks"]["PostToolUse"].as_array_mut().unwrap().push(json!({ "hooks": [{ "type": "command", "command": "later" }] }));
        assert!(change(&mut v, false)); assert_eq!(v, own);
        assert!(change(&mut w, false)); assert_eq!(w["hooks"]["PostToolUse"][2]["hooks"][0]["command"], "later");
        let mut none = json!({}); assert!(change(&mut none, true) && change(&mut none, false)); assert_eq!(none, json!({ "hooks": {} }));
        assert!(!change(&mut json!([]), true));
    }
}
