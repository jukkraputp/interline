//! A Codex session held through `codex app-server`.
use super::{Answer, Change, Driver};
use crate::accounts::{bin, env_for};
use crate::agents::{Say, unwrap_shell};
use crate::bridge::new_id;
use crate::proc;
use crate::types::*;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::Path;
use tokio::process::Command;

struct Codex {
    folder: String, mode: Mode, model: Option<String>, open: (&'static str, Value),
    thread: Option<String>, turn: Option<String>,
    /// Messages that wait for the thread, or for a turn that would not take them.
    queue: VecDeque<String>,
    next: u64, sent: HashMap<u64, Sent>, asked: HashMap<String, (Value, String, Value)>,
    /// Shown already when the person sent them, so Codex's echo is left out.
    said: HashSet<String>, last_error: String,
}
enum Sent { Init, Thread, Turn, Steer(String), Other }

pub fn open(a: &Account, t: &Talk) -> (Command, Box<dyn Driver>) {
    let mut c = proc::command(bin(Agent::Codex), Path::new(&t.folder), &env_for(a));
    c.arg("app-server");
    // What it may touch goes with each turn. Asked for here, it would mark the folder as trusted in the person's settings.
    let mut p = json!({ "cwd": t.folder, "sandbox": "read-only", "approvalPolicy": "on-request", "approvalsReviewer": "user" });
    if let Some(m) = &t.model { p["model"] = json!(m); }
    let method = match (&t.fork_from, &t.native) {
        (Some(n), _) => { p["threadId"] = json!(n); "thread/fork" }
        (None, Some(n)) => { p["threadId"] = json!(n); "thread/resume" }
        _ => "thread/start",
    };
    (c, Box::new(Codex { folder: t.folder.clone(), mode: t.mode, model: t.model.clone(), open: (method, p), thread: None, turn: None, queue: VecDeque::new(), next: 0, sent: HashMap::new(), asked: HashMap::new(), said: HashSet::new(), last_error: String::new() }))
}
fn text(v: &Value) -> String { v.as_str().unwrap_or_default().to_string() }
fn input(t: &str) -> Value { json!([{ "type": "text", "text": t, "text_elements": [] }]) }

impl Codex {
    fn ask(&mut self, say: &Say, what: Sent, method: &str, params: &Value) {
        self.next += 1;
        self.sent.insert(self.next, what);
        say.send(&json!({ "id": self.next, "method": method, "params": params }));
    }
    fn go(&mut self, say: &Say) {
        let Some(thread) = self.thread.clone() else { return };
        if self.turn.is_some() || self.queue.is_empty() { return; }
        let t = self.queue.drain(..).collect::<Vec<_>>().join("\n\n");
        self.said.insert(t.clone());
        self.turn = Some(String::new()); // its id comes with the answer
        let policy = match self.mode { Mode::Edit | Mode::Auto => json!({ "type": "workspaceWrite", "writableRoots": [], "networkAccess": false, "excludeTmpdirEnvVar": false, "excludeSlashTmp": false }), _ => json!({ "type": "readOnly", "networkAccess": false }) };
        let approval = if self.mode == Mode::Plan { "never" } else { "on-request" };
        // Said every time: left out, Codex may choose the reviewer itself, and "ask first" has to mean the person.
        let reviewer = if self.mode == Mode::Auto { "auto_review" } else { "user" };
        let t = if self.mode == Mode::Plan { format!("{t}\n\n(Plan only: look around and answer with a plan. Do not change anything yet.)") } else { t };
        self.said.insert(t.clone());
        let mut p = json!({ "threadId": thread, "input": input(&t), "sandboxPolicy": policy, "approvalPolicy": approval, "approvalsReviewer": reviewer });
        if let Some(m) = &self.model { p["model"] = json!(m); }
        self.ask(say, Sent::Turn, "turn/start", &p);
    }
    fn answered(&mut self, id: u64, m: &Value, say: &Say) -> Vec<Change> {
        let failed = m["error"]["message"].as_str().map(String::from);
        match self.sent.remove(&id) {
            Some(Sent::Init) => {
                say.send(&json!({ "method": "initialized" }));
                let (method, p) = (self.open.0, self.open.1.take());
                self.ask(say, Sent::Thread, method, &p);
                vec![]
            }
            Some(Sent::Thread) => {
                if let Some(e) = failed { return vec![Change::Done(Some(e))]; }
                let t = text(&m["result"]["thread"]["id"]);
                self.thread = Some(t.clone());
                self.go(say);
                vec![Change::Native(t), Change::Using(text(&m["result"]["model"]))]
            }
            Some(Sent::Turn) => match failed {
                Some(e) => { self.turn = None; vec![Change::Done(Some(e))] }
                None => { if self.turn.is_some() { self.turn = Some(text(&m["result"]["turn"]["id"])); } vec![] }
            },
            // The turn was over before the message reached it.
            Some(Sent::Steer(t)) => { if failed.is_some() { self.queue.push_back(t); self.go(say); } vec![] }
            _ => vec![],
        }
    }
    fn item(&mut self, i: &Value, ended: bool) -> Vec<Change> {
        let id = text(&i["id"]);
        let step = |tool: &str, title: String, detail: String| Item { detail, ..Item::step(&id, tool, &title) };
        let begun = match i["type"].as_str().unwrap_or_default() {
            "userMessage" => {
                let t = i["content"].as_array().into_iter().flatten().filter_map(|c| c["text"].as_str()).collect::<Vec<_>>().join("\n");
                return if !ended || self.said.contains(&t) || t.trim().is_empty() { vec![] } else { vec![Change::Item(Item { id, ..Item::user(&t) })] };
            }
            "agentMessage" => { let t = text(&i["text"]); return if ended && !t.trim().is_empty() { vec![Change::Item(Item::text(&id, &t))] } else { vec![] }; }
            "commandExecution" => step("command", unwrap_shell(&text(&i["command"])), String::new()),
            "fileChange" => step("edit", paths(i, &self.folder), diffs(i)),
            "mcpToolCall" if i["server"] == "interline" && i["tool"] == "ask" => step("ask", text(&i["arguments"]["task"]), String::new()),
            "mcpToolCall" => step("tool", format!("{} {}", text(&i["server"]), text(&i["tool"])), super::history::arguments(&i["arguments"])),
            "webSearch" => step("tool", format!("ค้นเว็บ {}", text(&i["query"])), String::new()),
            "contextCompaction" if ended => return vec![Change::Item(Item::note(&id, "ย่อบทสนทนาก่อนหน้าแล้ว เพื่อให้มีที่ทำงานต่อ"))],
            _ => return vec![],
        };
        if !ended { return vec![Change::Item(begun)]; }
        let out = i["aggregatedOutput"].as_str().map(String::from).or_else(|| i["error"]["message"].as_str().map(String::from))
            .unwrap_or_else(|| i["result"]["content"].as_array().into_iter().flatten().filter_map(|c| c["text"].as_str()).collect::<Vec<_>>().join("\n"));
        let ok = !matches!(i["status"].as_str(), Some("failed" | "declined")) && i["exitCode"].as_i64().unwrap_or(0) == 0;
        // Its first line may have been missed, when it was over at once.
        vec![Change::Item(begun), Change::Ended(id, out, ok)]
    }
    fn asked(&mut self, m: &Value, say: &Say) -> Vec<Change> {
        let (method, p) = (text(&m["method"]), &m["params"]);
        let id = m["id"].to_string();
        let mut q = Pending { id: id.clone(), kind: PendingKind::Tool, title: String::new(), detail: String::new(), why: text(&p["reason"]), always: None, questions: vec![] };
        match method.as_str() {
            "item/commandExecution/requestApproval" => { q.kind = PendingKind::Command; q.title = unwrap_shell(&text(&p["command"])); q.always = Some("คำสั่งแบบเดียวกัน".into()); }
            "item/fileChange/requestApproval" => { q.kind = PendingKind::Edit; q.title = "แก้ไฟล์".into(); q.detail = p["itemId"].as_str().and_then(|i| self.asked.get(i)).map(|(_, _, d)| text(d)).unwrap_or_default(); q.always = Some("ไฟล์ชุดนี้".into()); }
            "item/permissions/requestApproval" => { q.title = "ขอสิทธิ์เพิ่ม".into(); q.detail = super::history::arguments(&p["permissions"]); }
            "item/tool/requestUserInput" => {
                q.kind = PendingKind::Question;
                q.questions = p["questions"].as_array().into_iter().flatten().map(|x| Question { id: text(&x["id"]), text: text(&x["question"]), many: false, secret: x["isSecret"] == true, options: x["options"].as_array().into_iter().flatten().map(|o| Choice { label: text(&o["label"]), about: text(&o["description"]) }).collect() }).collect();
            }
            "mcpServer/elicitation/request" if p["mode"] != "url" && p["requestedSchema"]["properties"].as_object().is_none_or(serde_json::Map::is_empty) => { q.title = text(&p["serverName"]); q.why = text(&p["message"]); }
            _ => { say.send(&json!({ "id": m["id"], "error": { "code": -32601, "message": "Interline cannot answer this kind of request." } })); return vec![]; }
        }
        self.asked.insert(id, (m["id"].clone(), method, p.clone()));
        vec![Change::Ask(q)]
    }
}
impl Driver for Codex {
    fn begin(&mut self, say: &Say) {
        self.ask(say, Sent::Init, "initialize", &json!({ "clientInfo": { "name": "interline", "title": "Interline", "version": env!("CARGO_PKG_VERSION") }, "capabilities": { "experimentalApi": false, "requestAttestation": false } }));
    }
    fn send(&mut self, t: &str, say: &Say) {
        match (&self.thread, &self.turn) {
            (Some(th), Some(tu)) if !tu.is_empty() => { let p = json!({ "threadId": th, "expectedTurnId": tu, "input": input(t) }); self.said.insert(t.into()); self.ask(say, Sent::Steer(t.into()), "turn/steer", &p); }
            _ => { self.queue.push_back(t.into()); self.go(say); }
        }
    }
    fn stop(&mut self, say: &Say) {
        if let (Some(th), Some(tu)) = (&self.thread, &self.turn) { let p = json!({ "threadId": th, "turnId": tu }); self.ask(say, Sent::Other, "turn/interrupt", &p); }
    }
    // Both go with the next turn.
    fn mode(&mut self, m: Mode, _: &Say) { self.mode = m; }
    fn model(&mut self, m: &str, _: &Say) { self.model = Some(m.into()); }
    fn answer(&mut self, a: &Answer, say: &Say) {
        let Some((id, method, p)) = self.asked.remove(&a.id) else { return };
        let r = match method.as_str() {
            "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => json!({ "decision": if !a.yes { "decline" } else if a.always { "acceptForSession" } else { "accept" } }),
            "item/permissions/requestApproval" => json!({ "permissions": if a.yes { p["permissions"].clone() } else { json!({}) }, "scope": "turn" }),
            "item/tool/requestUserInput" => json!({ "answers": a.answers.iter().map(|(k, v)| (k.clone(), json!({ "answers": v }))).collect::<serde_json::Map<_, _>>() }),
            _ => if a.yes { json!({ "action": "accept", "content": {} }) } else { json!({ "action": "decline" }) },
        };
        say.send(&json!({ "id": id, "result": r }));
        if !a.yes && !a.note.trim().is_empty() { self.send(a.note.trim(), say); }
    }
    fn line(&mut self, m: Value, say: &Say) -> Vec<Change> {
        let p = &m["params"];
        match (m["method"].as_str(), m["id"].as_u64()) {
            (Some(_), _) if !m["id"].is_null() => self.asked(&m, say),
            (None, Some(id)) => self.answered(id, &m, say),
            (Some("item/started"), _) => {
                // Kept so that a request to change files can show the change.
                if p["item"]["type"] == "fileChange" { self.asked.insert(text(&p["item"]["id"]), (Value::Null, String::new(), json!(diffs(&p["item"])))); }
                self.item(&p["item"], false)
            }
            (Some("item/completed"), _) => { self.asked.remove(p["item"]["id"].as_str().unwrap_or("")); self.item(&p["item"], true) }
            (Some("item/agentMessage/delta"), _) => vec![Change::Words(text(&p["delta"]))],
            (Some("serverRequest/resolved"), _) => { let id = p["requestId"].to_string(); self.asked.remove(&id); vec![Change::Unask(id)] }
            (Some("item/autoApprovalReview/completed"), _) if p["review"]["status"] != "approved" => vec![Change::Item(Item::note(&new_id(), &if p["review"]["status"] == "denied" { format!("ตัวตรวจของ Codex ไม่ให้ทำ {}", text(&p["review"]["rationale"])) } else { "ตัวตรวจของ Codex ไม่ตอบ จึงไม่ได้ทำ".into() }))],
            (Some("guardianWarning"), _) => vec![Change::Item(Item::note(&new_id(), &text(&p["message"])))],
            (Some("error"), _) => { self.last_error = text(&p["error"]["message"]); vec![] }
            (Some("turn/completed"), _) => {
                self.turn = None;
                let t = &p["turn"];
                let why = (t["status"] == "failed").then(|| [text(&t["error"]["message"]), std::mem::take(&mut self.last_error), "Codex หยุดกลางทาง".into()].into_iter().find(|s| !s.is_empty()).unwrap_or_default());
                let more = !self.queue.is_empty();
                self.go(say);
                if more { vec![] } else { vec![Change::Done(why)] }
            }
            _ => vec![],
        }
    }
}
fn paths(i: &Value, folder: &str) -> String {
    i["changes"].as_array().into_iter().flatten().filter_map(|c| c["path"].as_str()).map(|p| Path::new(p).strip_prefix(folder).map_or_else(|_| p.to_string(), |r| r.to_string_lossy().into_owned())).collect::<Vec<_>>().join(", ")
}
fn diffs(i: &Value) -> String { i["changes"].as_array().into_iter().flatten().filter_map(|c| c["diff"].as_str()).collect::<Vec<_>>().join("\n") }
