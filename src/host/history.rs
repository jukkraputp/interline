//! Reads a conversation back from the CLI's own record, for sessions that are open elsewhere or were
//! left alone for a while. The form of these files is not promised, so what is not understood is left out.
use crate::lang::tr;
use crate::say;
use super::Change;
use crate::agents::unwrap_shell;
use crate::proc::clip;
use crate::sessions::{called, find_record, tail, typed};
use crate::types::*;
use serde_json::{Value, json};

/// Enough for a long conversation without reading hundreds of MB.
const MOST: u64 = 6 << 20;

pub fn read(a: &Account, native: &str, folder: &str) -> Option<Vec<Item>> {
    let file = find_record(a, native, folder)?;
    let rows = tail(&file, file.metadata().ok()?.len(), MOST)?;
    let mut items: Vec<Item> = vec![];
    for c in rows.iter().flat_map(|r| match a.agent { Agent::Claude => claude_row(r), Agent::Codex => codex_row(r), Agent::Agy | Agent::Assistant => vec![] }) {
        match c {
            Change::Item(i) => match items.iter_mut().find(|x| x.id == i.id) { Some(x) => *x = i, None => items.push(i) },
            Change::Ended(id, out, ok) => if let Some(x) = items.iter_mut().find(|x| x.id == id) { x.output = clip(out.trim_end(), 12_000); x.state = if ok { StepState::Done } else { StepState::Failed }; },
            Change::Shown(id, m) => if let Some(x) = items.iter_mut().find(|x| x.id == id) { x.media = m; },
            _ => {}
        }
    }
    let skip = items.len().saturating_sub(400);
    Some(items.split_off(skip))
}
/// What was said and done in a Codex session, in the form that Codex takes it in again, for a login that cannot open the rest.
/// Its reasoning is left out, since that is locked to the account that it was made on. So is a last message without an answer.
pub fn carried(a: &Account, native: &str, folder: &str) -> Vec<Value> {
    const ROOM: usize = 600_000;
    let Some(rows) = find_record(a, native, folder).and_then(|f| tail(&f, f.metadata().ok()?.len(), MOST)) else { return vec![] };
    let person = |p: &Value| p["type"] == "message" && p["role"] == "user";
    let mut all: Vec<Value> = rows.into_iter().filter(|r| r["type"] == "response_item").map(|mut r| r["payload"].take()).filter(|p| match p["type"].as_str() {
        Some("message") => p["role"] == "assistant" || person(p) && typed(&p["content"].as_array().into_iter().flatten().filter_map(|c| c["text"].as_str()).collect::<Vec<_>>().join("\n")).is_some(),
        Some(t) => ["function_call", "function_call_output", "custom_tool_call", "custom_tool_call_output"].contains(&t),
        None => false,
    }).map(|mut p| { if let Some(o) = p.as_object_mut() { for k in ["id", "internal_chat_message_metadata_passthrough", "encrypted_content"] { o.remove(k); } } p }).collect();
    while all.last().is_some_and(person) { all.pop(); }
    // The newest that fit, from a message of the person's on, so that no answer stands there without its question.
    let mut size = 0;
    let fits = all.iter().rev().take_while(|p| { size += p.to_string().len(); size <= ROOM }).count();
    let from = all.len() - fits;
    let from = from + all[from..].iter().position(person).unwrap_or(fits);
    all.split_off(from)
}
fn when(r: &Value) -> u64 { r["timestamp"].as_str().and_then(millis).unwrap_or(0) }
/// `2026-12-23T15:31:47.986Z`, the only form either CLI writes.
fn millis(s: &str) -> Option<u64> {
    let n = |a: usize, b: usize| s.get(a..b)?.parse::<i64>().ok();
    let (y, m, d) = (n(0, 4)?, n(5, 7)?, n(8, 10)?);
    // Days since 1970, counting years from March so that the leap day comes last.
    let (y, m) = if m > 2 { (y, m - 3) } else { (y - 1, m + 9) };
    let days = 365 * y + y / 4 - y / 100 + y / 400 + (153 * m + 2) / 5 + d - 1 - 719_468;
    let secs = days * 86_400 + n(11, 13)? * 3600 + n(14, 16)? * 60 + n(17, 19)?;
    u64::try_from(secs * 1000 + n(20, 23).unwrap_or(0)).ok()
}
/// What was read between two steps of the work stands in the record as an attachment, not as a message.
fn between(r: &Value) -> Option<Value> {
    let a = &r["attachment"];
    if r["type"] != "attachment" || a["type"] != "queued_command" { return None; }
    let t = a["prompt"].as_str().map(String::from).unwrap_or_else(|| a["prompt"].as_array().into_iter().flatten().filter_map(|c| c["text"].as_str()).collect::<Vec<_>>().join("\n"));
    Some(json!({ "type": "user", "uuid": r["uuid"], "timestamp": r["timestamp"], "isMeta": a["isMeta"], "isSidechain": r["isSidechain"], "message": { "content": t } }))
}
fn claude_row(r: &Value) -> Vec<Change> {
    let read = between(r);
    let r = read.as_ref().unwrap_or(r);
    if r["isSidechain"] == true || (r["isMeta"] == true && !r["message"]["content"].as_str().is_some_and(|t| super::letters::unwrap(t).is_some())) || !matches!(r["type"].as_str(), Some("user" | "assistant")) { return vec![]; }
    let at = when(r);
    claude_message(r, true).into_iter().map(|c| if let Change::Item(i) = c { Change::Item(Item { at, ..i }) } else { c }).collect()
}
/// A message of Claude Code, which has the same form in its stream and in its record.
pub fn claude_message(m: &Value, with_person: bool) -> Vec<Change> {
    let (id, content) = (m["uuid"].as_str().unwrap_or_default(), &m["message"]["content"]);
    let person = |t: &str, n: usize| typed(t).map(|_| Change::Item(Item { id: format!("{id}.{n}"), ..Item::user(&called(t).filter(|_| t.trim_start().starts_with('<')).unwrap_or_else(|| t.trim().into())) }));
    let mut out = vec![];
    if let Some(t) = content.as_str() && with_person && m["type"] == "user" { out.extend(person(t, 0)); }
    for (n, c) in content.as_array().into_iter().flatten().enumerate() {
        match (m["type"].as_str(), c["type"].as_str()) {
            (Some("assistant"), Some("text")) => if let Some(t) = c["text"].as_str().filter(|t| !t.trim().is_empty()) { out.push(Change::Item(Item::text(&format!("{id}.{n}"), t))); },
            (Some("assistant"), Some("tool_use")) => out.push(Change::Item(claude_step(c))),
            (Some("user"), Some("text")) if with_person => out.extend(c["text"].as_str().and_then(|t| person(t, n))),
            (Some("user"), Some("tool_result")) => {
                let t = c["content"].as_str().map(String::from).unwrap_or_else(|| c["content"].as_array().into_iter().flatten().filter_map(|x| x["text"].as_str()).collect::<Vec<_>>().join("\n"));
                out.push(Change::Ended(c["tool_use_id"].as_str().unwrap_or_default().into(), t, c["is_error"] != true));
                let media = crate::files::pictures(&c["content"]);
                if !media.is_empty() { out.push(Change::Shown(c["tool_use_id"].as_str().unwrap_or_default().into(), media)); }
            }
            _ => {}
        }
    }
    out
}
fn claude_step(c: &Value) -> Item {
    let (id, name, i) = (c["id"].as_str().unwrap_or_default(), c["name"].as_str().unwrap_or("tool"), &c["input"]);
    let s = |k: &str| i[k].as_str().unwrap_or_default().to_string();
    let file = || if s("file_path").is_empty() { s("notebook_path") } else { s("file_path") };
    match name {
        "Bash" | "PowerShell" => Item::step(id, "command", &s("command")),
        "Edit" | "Write" | "MultiEdit" | "NotebookEdit" => Item { detail: change_of(name, i), ..Item::step(id, "edit", &file()) },
        "Read" => Item::step(id, "read", &file()),
        "Grep" | "Glob" => Item::step(id, "search", &s("pattern")),
        "mcp__interline__ask" => Item { detail: s("agent"), ..Item::step(id, "ask", &s("task")) },
        "ExitPlanMode" => Item { detail: s("plan"), ..Item::step(id, "plan", tr("Plan", "แผน")) },
        "AskUserQuestion" => Item::step(id, "question", i["questions"][0]["question"].as_str().unwrap_or(tr("Question", "คำถาม"))),
        "Task" | "Agent" => Item { detail: s("prompt"), ..Item::step(id, "tool", &say!("sub-agent {}", "agent ย่อย {}", s("description"))) },
        n => Item { detail: arguments(i), ..Item::step(id, "tool", &n.strip_prefix("mcp__").map_or_else(|| n.to_string(), |x| x.replace("__", " "))) },
    }
}
/// An edit as removed and added lines.
pub fn change_of(name: &str, i: &Value) -> String {
    let lines = |mark: char, t: &str| t.lines().map(|l| format!("{mark}{l}\n")).collect::<String>();
    let one = |e: &Value| lines('-', e["old_string"].as_str().unwrap_or("")) + &lines('+', e["new_string"].as_str().unwrap_or(""));
    let t = match name {
        "Write" => lines('+', i["content"].as_str().unwrap_or("")),
        "NotebookEdit" => lines('+', i["new_source"].as_str().unwrap_or("")),
        "MultiEdit" => i["edits"].as_array().into_iter().flatten().map(one).collect::<Vec<_>>().join("\n"),
        _ => one(i),
    };
    clip(&t, 12_000)
}
/// The input of a tool that has no view of its own, as `name: value` lines.
pub fn arguments(i: &Value) -> String {
    clip(&i.as_object().into_iter().flatten().map(|(k, v)| format!("{k}: {}", v.as_str().map_or_else(|| v.to_string(), String::from))).collect::<Vec<_>>().join("\n"), 4000)
}
/// The messages of Interline's that stand one after the other in a text, each with its own marks.
fn called_out(mut t: &str) -> Vec<&str> {
    let mut all = vec![];
    while let Some(id) = t.trim_start().strip_prefix("[Interline ").and_then(|r| r.split_once(": message from ")).map(|(id, _)| id) {
        let end = format!("\n\n[/Interline {id}]");
        let Some(i) = t.find(&end) else { break };
        all.push(t[..i + end.len()].trim_start());
        t = &t[i + end.len()..];
    }
    all
}
fn codex_row(r: &Value) -> Vec<Change> {
    let (p, at) = (&r["payload"], when(r));
    if r["type"] != "response_item" { return vec![]; }
    let words = || p["content"].as_array().into_iter().flatten().filter_map(|c| c["text"].as_str()).collect::<Vec<_>>().join("\n");
    let call = p["call_id"].as_str().unwrap_or_default();
    let item = match (p["type"].as_str().unwrap_or_default(), p["role"].as_str()) {
        ("message", Some("user")) => {
            // Codex writes each picture down between tags of its own, with the place it came from.
            let (mut t, mut seen) = (vec![], vec![]);
            for c in p["content"].as_array().into_iter().flatten().filter_map(|c| c["text"].as_str()) {
                if c.trim() == "</image>" { continue; }
                if let Some(tag) = c.trim().strip_prefix("<image name=") { seen.extend(tag.split_once("path=\"").and_then(|(_, r)| r.split_once('"')).map(|(p, _)| p.to_string())); continue; }
                t.push(c);
            }
            let t = t.join("\n");
            if typed(&t).is_none() && seen.is_empty() { return vec![]; }
            let mut i = Item::user(t.trim());
            for p in seen { if !i.media.contains(&p) { i.media.push(p); } }
            Item { id: p["id"].as_str().map_or_else(|| format!("{at}.{}.u", r["ordinal"]), String::from), ..i }
        }
        // What a hook of Interline's put into the work. Several may stand in one.
        ("message", Some("developer")) => {
            let t = words();
            return called_out(&t).into_iter().enumerate().map(|(n, t)| Change::Item(Item { at, id: format!("{at}.{}.d{n}", r["ordinal"]), ..Item::user(t) })).collect();
        }
        ("message", Some("assistant")) => { let t = words(); if t.trim().is_empty() { return vec![]; } Item::text(p["id"].as_str().unwrap_or(&format!("{at}.{}.a", r["ordinal"])), &t) }
        ("function_call", _) => {
            let a: Value = p["arguments"].as_str().and_then(|a| serde_json::from_str(a).ok()).unwrap_or_default();
            match (p["namespace"].as_str(), p["name"].as_str().unwrap_or("tool")) {
                (Some("mcp__interline"), "ask") => Item { detail: a["agent"].as_str().unwrap_or("").into(), ..Item::step(call, "ask", a["task"].as_str().unwrap_or("")) },
                (Some(n), t) => Item { detail: arguments(&a), ..Item::step(call, "tool", &format!("{} {t}", n.trim_start_matches("mcp__"))) },
                (None, t) => match a["cmd"].as_str().or(a["command"].as_str()) { Some(c) => Item::step(call, "command", &unwrap_shell(c)), None => Item { detail: arguments(&a), ..Item::step(call, "tool", t) } },
            }
        }
        ("custom_tool_call", _) => {
            let t = p["input"].as_str().unwrap_or("");
            let files: Vec<&str> = t.lines().filter_map(|l| ["*** Update File: ", "*** Add File: ", "*** Delete File: "].iter().find_map(|k| l.strip_prefix(k))).collect();
            if files.is_empty() { Item { detail: clip(t, 4000), ..Item::step(call, "tool", p["name"].as_str().unwrap_or("tool")) } } else { Item { detail: clip(t, 12_000), ..Item::step(call, "edit", &files.join(", ")) } }
        }
        ("function_call_output" | "custom_tool_call_output", _) => {
            let o = &p["output"];
            let t = o.as_str().map(String::from).or_else(|| o["content"].as_str().map(String::from)).unwrap_or_else(|| o.as_array().into_iter().flatten().filter_map(|c| c["text"].as_str()).collect::<Vec<_>>().join("\n"));
            let ok = o["success"] != false && !t.lines().take(6).any(|l| l.starts_with("Process exited with code ") && !l.ends_with("code 0"));
            // What follows this line is what the command printed. The rest is Codex's own notes.
            let t = t.split_once("\nOutput:\n").map_or(t.clone(), |(_, x)| x.to_string());
            let media = crate::files::pictures(o);
            let mut c = vec![Change::Ended(call.into(), t, ok)];
            if !media.is_empty() { c.push(Change::Shown(call.into(), media)); }
            return c;
        }
        _ => return vec![],
    };
    vec![Change::Item(Item { at, ..item })]
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn reads_the_time() { assert_eq!(millis("2026-12-23T15:31:47.986Z"), Some(1_798_039_907_986)); assert_eq!(millis("2024-02-29T00:00:00.000Z"), Some(1_709_164_800_000)); assert_eq!(millis("soon"), None); }
    #[test]
    fn reads_a_claude_conversation() {
        let rows = [
            json!({ "type": "user", "uuid": "a", "timestamp": "2026-12-23T15:31:47.986Z", "message": { "content": "fix it" } }),
            json!({ "type": "assistant", "uuid": "b", "message": { "content": [{ "type": "text", "text": "On it" }, { "type": "tool_use", "id": "t1", "name": "Edit", "input": { "file_path": "a.ts", "old_string": "x", "new_string": "y" } }] } }),
            json!({ "type": "user", "uuid": "c", "message": { "content": [{ "type": "tool_result", "tool_use_id": "t1", "content": "done" }] } }),
        ];
        let all: Vec<Change> = rows.iter().flat_map(claude_row).collect();
        let Change::Item(u) = &all[0] else { panic!() }; assert_eq!((u.kind, u.at), (ItemKind::User, 1_798_039_907_986));
        let Change::Item(e) = &all[2] else { panic!() }; assert_eq!((e.tool.as_str(), e.detail.as_str()), ("edit", "-x\n+y\n"));
        assert!(matches!(&all[3], Change::Ended(id, _, true) if id == "t1"));
    }
}
