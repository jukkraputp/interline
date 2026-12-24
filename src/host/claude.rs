//! A Claude Code session held through its streaming JSON interface.
use super::history::claude_message;
use super::{Answer, Change, Driver};
use crate::accounts::{bin, env_for};
use crate::agents::Say;
use crate::bridge::new_id;
use crate::proc;
use crate::types::*;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use tokio::process::Command;

struct Claude {
    asked: HashMap<String, Value>, stopped: bool,
    /// The model it was last known to take, and those asked for since, by request.
    model: Option<String>, wanted: HashMap<String, String>,
    /// How it works now, as far as it has said, and what it was asked to change to, by request.
    mode: Mode, asked_mode: Option<(String, Mode)>,
}

fn word(m: Mode) -> &'static str { match m { Mode::Ask => "default", Mode::Edit => "acceptEdits", Mode::Auto => "auto", Mode::Plan => "plan" } }

fn mode_of(w: &Value) -> Option<Mode> { [Mode::Ask, Mode::Edit, Mode::Auto, Mode::Plan].into_iter().find(|m| w == word(*m)) }

pub fn open(a: &Account, t: &Talk) -> (Command, Box<dyn Driver>) {
    let mut c = proc::command(bin(Agent::Claude), Path::new(&t.folder), &env_for(a));
    c.args(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--permission-prompt-tool", "stdio", "--permission-mode", word(t.mode)]);
    match (&t.fork_from, &t.native) {
        (Some(n), _) => { c.args(["--resume", n, "--fork-session"]); }
        (None, Some(n)) => { c.args(["--resume", n]); }
        _ => {}
    }
    if let Some(m) = &t.model { c.args(["--model", m]); }
    (c, Box::new(Claude { asked: HashMap::new(), stopped: false, model: t.model.clone(), wanted: HashMap::new(), mode: t.mode, asked_mode: None }))
}
impl Claude {
    /// Takes note of the mode it says it is in. Auto is not for every account, model and setting, and then
    /// Claude Code asks instead without a word about it.
    fn works_in(&mut self, w: &Value) -> Vec<Change> {
        let Some(m) = mode_of(w) else { return vec![] };
        // An answer to a change that is still on its way says more than this does.
        if m == self.mode || self.asked_mode.is_some() { return if self.asked_mode.is_some() { vec![] } else { vec![Change::Mode(m)] }; }
        let from = std::mem::replace(&mut self.mode, m);
        if from == Mode::Auto && m == Mode::Ask { vec![Change::Refused(m, "Claude Code ไม่เปิด auto ให้บัญชี โมเดล หรือการตั้งค่านี้".into())] } else { vec![Change::Mode(m)] }
    }
}
fn control(say: &Say, request: &Value) -> String {
    let id = new_id();
    say.send(&json!({ "type": "control_request", "request_id": id, "request": request }));
    id
}

impl Driver for Claude {
    fn begin(&mut self, _: &Say) {}
    fn send(&mut self, text: &str, say: &Say) { say.send(&json!({ "type": "user", "message": { "role": "user", "content": text }, "parent_tool_use_id": null, "session_id": "" })); }
    fn stop(&mut self, say: &Say) { self.stopped = true; control(say, &json!({ "subtype": "interrupt" })); }
    fn mode(&mut self, m: Mode, say: &Say) { self.asked_mode = Some((control(say, &json!({ "subtype": "set_permission_mode", "mode": word(m) })), m)); }
    fn model(&mut self, m: &str, say: &Say) { let id = control(say, &json!({ "subtype": "set_model", "model": m })); self.wanted.insert(id, m.into()); }
    fn answer(&mut self, a: &Answer, say: &Say) {
        let Some(r) = self.asked.remove(&a.id) else { return };
        let mut input = r["input"].clone();
        let response = if !a.yes {
            json!({ "behavior": "deny", "message": if a.note.trim().is_empty() { "The person said no to this. Stop and ask them what to do instead." } else { a.note.trim() } })
        } else {
            if r["tool_name"] == "AskUserQuestion" { input["answers"] = a.answers.iter().map(|(q, v)| (q.clone(), json!(v.join(", ")))).collect::<serde_json::Map<_, _>>().into(); }
            let mut more: Vec<Value> = vec![];
            // Only for as long as this session lasts. Claude Code would also offer to write it to the project's settings.
            if a.always { more.extend(r["permission_suggestions"].as_array().into_iter().flatten().filter(|s| s["type"] == "addRules").cloned().map(|mut s| { s["destination"] = json!("session"); s })); }
            if let Some(m) = a.mode { self.mode = m; more.push(json!({ "type": "setMode", "mode": word(m), "destination": "session" })); }
            let mut ok = json!({ "behavior": "allow", "updatedInput": input });
            if !more.is_empty() { ok["updatedPermissions"] = json!(more); }
            ok
        };
        say.send(&json!({ "type": "control_response", "response": { "subtype": "success", "request_id": a.id, "response": response } }));
    }
    fn line(&mut self, m: Value, _: &Say) -> Vec<Change> {
        let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
        // What a subagent says to itself is its own affair. Its task shows as one step.
        let inner = !m["parent_tool_use_id"].is_null();
        match m["type"].as_str().unwrap_or_default() {
            "system" => match m["subtype"].as_str().unwrap_or_default() {
                "init" => { let mut c = vec![Change::Native(text(&m["session_id"])), Change::Using(text(&m["model"]))]; c.extend(self.works_in(&m["permissionMode"])); c }
                "compact_boundary" => vec![Change::Item(Item::note(&new_id(), "ย่อบทสนทนาก่อนหน้าแล้ว เพื่อให้มีที่ทำงานต่อ"))],
                "status" => self.works_in(&m["permissionMode"]),
                // Such as that nothing can check what it does here, so it will be told no instead.
                "informational" if self.mode == Mode::Auto => vec![Change::Item(Item::note(&new_id(), &text(&m["content"])))],
                _ => vec![],
            },
            "stream_event" if !inner && m["event"]["delta"]["type"] == "text_delta" => vec![Change::Words(text(&m["event"]["delta"]["text"]))],
            "assistant" | "user" if !inner => claude_message(&m, false),
            "control_request" if m["request"]["subtype"] == "can_use_tool" => {
                let (id, r) = (text(&m["request_id"]), m["request"].clone());
                let p = pending(&id, &r);
                self.asked.insert(id, r);
                vec![Change::Ask(p)]
            }
            "control_response" => {
                let r = &m["response"];
                if let Some((_, to)) = self.asked_mode.take_if(|(id, _)| r["request_id"] == id.as_str()) {
                    if r["subtype"] == "error" { return vec![Change::Refused(self.mode, text(&r["error"]))]; }
                    self.mode = to;
                    return vec![];
                }
                let Some(wanted) = r["request_id"].as_str().and_then(|i| self.wanted.remove(i)) else { return vec![] };
                if r["subtype"] == "error" { return vec![Change::Kept(self.model.clone(), text(&r["error"]))]; }
                self.model = Some(wanted);
                vec![]
            }
            "control_cancel_request" => { let id = text(&m["request_id"]); self.asked.remove(&id); vec![Change::Unask(id)] }
            "result" => {
                self.asked.clear();
                let stopped = std::mem::take(&mut self.stopped);
                let bad = (m["is_error"] == true || m["subtype"] != "success") && !stopped;
                vec![Change::Done(bad.then(|| m["result"].as_str().filter(|s| !s.is_empty()).map(String::from).unwrap_or_else(|| {
                    let e: Vec<_> = m["errors"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
                    if e.is_empty() { format!("Claude Code หยุดด้วยสถานะ {}", text(&m["subtype"])) } else { e.join("\n") }
                })))]
            }
            _ => vec![],
        }
    }
}
fn pending(id: &str, r: &Value) -> Pending {
    let (name, i) = (r["tool_name"].as_str().unwrap_or("tool"), &r["input"]);
    let s = |k: &str| i[k].as_str().unwrap_or_default().to_string();
    let rules: Vec<String> = r["permission_suggestions"].as_array().into_iter().flatten().filter(|s| s["type"] == "addRules").flat_map(|s| s["rules"].as_array().cloned().unwrap_or_default()).map(|x| x["ruleContent"].as_str().or(x["toolName"].as_str()).unwrap_or_default().to_string()).collect();
    let mut p = Pending { id: id.into(), kind: PendingKind::Tool, title: name.into(), detail: String::new(), why: r["decision_reason"].as_str().or(r["description"].as_str()).unwrap_or_default().into(), always: (!rules.is_empty()).then(|| rules.join(", ")), questions: vec![] };
    match name {
        "Bash" | "PowerShell" => { p.kind = PendingKind::Command; p.title = s("command"); if !s("description").is_empty() { p.why = s("description"); } }
        "Edit" | "Write" | "MultiEdit" | "NotebookEdit" => {
            p.kind = PendingKind::Edit; p.title = if s("file_path").is_empty() { s("notebook_path") } else { s("file_path") };
            p.detail = super::history::change_of(name, i);
        }
        "ExitPlanMode" => { p.kind = PendingKind::Plan; p.title = "แผน".into(); p.detail = s("plan"); p.always = None; }
        "AskUserQuestion" => { p.kind = PendingKind::Question; p.always = None; p.questions = i["questions"].as_array().into_iter().flatten().map(question).collect(); }
        n if n.starts_with("mcp__interline__ask") => { p.kind = PendingKind::Helper; p.title = s("agent"); p.detail = s("task"); }
        n => { p.title = n.strip_prefix("mcp__").map_or_else(|| n.to_string(), |x| x.replace("__", " ")); p.detail = super::history::arguments(i); }
    }
    p
}
fn question(q: &Value) -> Question {
    let t = |v: &Value| v.as_str().unwrap_or_default().to_string();
    Question { id: t(&q["question"]), text: t(&q["question"]), many: q["multiSelect"] == true, secret: false, options: q["options"].as_array().into_iter().flatten().map(|o| Choice { label: t(&o["label"]), about: t(&o["description"]) }).collect() }
}
