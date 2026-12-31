//! A session held through the Agent Client Protocol, version 1, which is how Antigravity (AGY) is run by
//! programs that are not its own. It keeps its own login, rules and settings: this only talks to it.
use crate::lang::tr;
use crate::say;
use super::history::arguments;
use super::{Answer, Change, Driver, line, models};
use crate::accounts::{bin, bridge_command, env_for};
use crate::agents::Say;
use crate::agents::acp::{choices, command_of, paths_of, pick};
use crate::bridge::{new_id, now};
use crate::proc::{self, clip};
use crate::types::*;
use anyhow::Result;
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
use std::path::Path;
use std::time::Duration;
use tokio::process::Command;

fn word(m: Mode) -> &'static str { match m { Mode::Ask => "default", Mode::Edit => "accept-edits", Mode::Auto => "auto", Mode::Plan => "plan", Mode::Free => "accept-edits" } }
fn mode_of(w: &Value) -> Option<Mode> { [Mode::Ask, Mode::Edit, Mode::Auto, Mode::Plan].into_iter().find(|m| w == word(*m)) }
fn text(v: &Value) -> String { v.as_str().unwrap_or_default().to_string() }

/// What is known of a tool call, which arrives in pieces.
#[derive(Default, Clone)]
struct Call { kind: String, title: String, name: String, input: Value, paths: Vec<String>, change: String, out: String, over: bool }
/// Turns what the CLI tells into what the page shows. The same for a turn as it happens and for a conversation told again.
struct Told { folder: String, again: bool, text: String, person: String, message: Value, calls: HashMap<String, Call> }
impl Told {
    fn new(folder: &str, again: bool) -> Told { Told { folder: folder.into(), again, text: String::new(), person: String::new(), message: Value::Null, calls: HashMap::new() } }
    /// The message being written is over.
    fn whole(&mut self) -> Vec<Change> {
        let (p, t) = (std::mem::take(&mut self.person), std::mem::take(&mut self.text));
        let mut c = vec![];
        if !p.trim().is_empty() { c.push(Change::Item(Item::user(p.trim()))); }
        if !t.trim().is_empty() { c.push(Change::Item(Item::text(&new_id(), &t))); }
        c
    }
    fn update(&mut self, u: &Value) -> Vec<Change> {
        let kind = u["sessionUpdate"].as_str().unwrap_or_default();
        match kind {
            "agent_message_chunk" | "user_message_chunk" => {
                let person = kind == "user_message_chunk";
                if person && !self.again { return vec![]; } // the page shows it since it was sent
                // What a person said comes in one piece each, with or without a name of its own.
                let new = u["messageId"] != self.message || if person { !self.text.is_empty() || u["messageId"].is_null() } else { !self.person.is_empty() };
                let mut c = if new { self.whole() } else { vec![] };
                self.message = u["messageId"].clone();
                let Some(t) = u["content"]["text"].as_str() else { return c };
                if person { self.person += t; } else { self.text += t; if !self.again { c.push(Change::Words(t.into())); } }
                c
            }
            "tool_call" | "tool_call_update" => { let mut c = self.whole(); c.extend(self.tool(u)); c }
            _ => vec![],
        }
    }
    fn learn(&mut self, u: &Value) -> Call {
        let folder = &self.folder;
        let c = self.calls.entry(text(&u["toolCallId"])).or_default();
        for (k, to) in [("kind", &mut c.kind), ("title", &mut c.title), ("name", &mut c.name)] { if let Some(v) = u[k].as_str().filter(|v| !v.is_empty()) { *to = v.into(); } }
        if u["rawInput"].as_object().is_some_and(|o| !o.is_empty()) { c.input = u["rawInput"].clone(); }
        for p in paths_of(u) { let p = short(&p, folder); if !c.paths.contains(&p) { c.paths.push(p); } }
        let parts = || u["content"].as_array().into_iter().flatten();
        let change: Vec<String> = parts().filter(|x| x["type"] == "diff").map(|x| lines_of(x["oldText"].as_str().unwrap_or(""), x["newText"].as_str().unwrap_or(""))).collect();
        if !change.is_empty() { c.change = clip(&change.join("\n"), 12_000); }
        let out: Vec<&str> = parts().filter_map(|x| x["content"]["text"].as_str()).collect();
        if !out.is_empty() { c.out = out.join("\n"); } else if let Some(o) = u["rawOutput"].as_str().or_else(|| ["output", "stdout", "error"].iter().find_map(|k| u["rawOutput"][*k].as_str())) { c.out = o.into(); }
        c.clone()
    }
    fn tool(&mut self, u: &Value) -> Vec<Change> {
        let id = text(&u["toolCallId"]);
        if self.calls.get(&id).is_some_and(|c| c.over) { return vec![]; }
        let c = self.learn(u);
        let mut out = vec![Change::Item(c.step(&id))];
        if let Some(s @ ("completed" | "failed")) = u["status"].as_str() {
            if let Some(c) = self.calls.get_mut(&id) { c.over = true; }
            // What was read, or written, is not worth telling a second time.
            let said = if matches!(c.kind.as_str(), "read" | "edit") && s == "completed" { String::new() } else { c.out };
            let media = crate::files::pictures(&u["content"]);
            if !media.is_empty() { out.push(Change::Shown(id.clone(), media)); }
            out.push(Change::Ended(id, said, s == "completed"));
        }
        out
    }
}
fn short(p: &str, folder: &str) -> String { Path::new(p).strip_prefix(folder).map_or_else(|_| p.to_string(), |r| r.to_string_lossy().into_owned()) }
/// A change as removed and added lines, without the ones around it that stay the same.
fn lines_of(old: &str, new: &str) -> String {
    let (a, b): (Vec<&str>, Vec<&str>) = (old.lines().collect(), new.lines().collect());
    let first = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let last = a[first..].iter().rev().zip(b[first..].iter().rev()).take_while(|(x, y)| x == y).count();
    let part = |mark: char, l: &[&str]| l[first..l.len() - last].iter().map(|l| format!("{mark}{l}\n")).collect::<String>();
    part('-', &a) + &part('+', &b)
}
impl Call {
    /// What it would run. Some agents say it only in the title.
    fn command(&self) -> Option<&str> { command_of(&self.input).or(Some(self.title.as_str()).filter(|t| self.input.is_null() && !t.is_empty())) }
    /// A call for a helper, which came through our own tool: which agent, and the job.
    fn helper(&self) -> Option<(String, String)> {
        let ours = self.input["ServerName"].as_str().is_some_and(|s| s == "interline") && self.input["ToolName"] == "ask" || [&self.name, &self.title].iter().any(|s| s.contains("mcp_interline_ask") || s.contains("mcp__interline__ask"));
        let given = self.given();
        ours.then(|| (text(&given["agent"]), text(&given["task"])))
    }
    /// The arguments of a tool of an MCP server, which may be wrapped, or be text.
    fn given(&self) -> Value {
        let given = ["Arguments", "arguments", "args"].iter().map(|k| &self.input[*k]).find(|v| !v.is_null()).unwrap_or(&self.input);
        given.as_str().and_then(|t| serde_json::from_str(t).ok()).unwrap_or_else(|| given.clone())
    }
    fn place(&self) -> String { if self.paths.is_empty() { self.title.clone() } else { self.paths.join(", ") } }
    fn step(&self, id: &str) -> Item {
        if let Some((agent, task)) = self.helper() { return Item { detail: agent, ..Item::step(id, "ask", &task) }; }
        match (self.kind.as_str(), self.command()) {
            ("execute", Some(c)) => Item::step(id, "command", c),
            ("edit" | "delete" | "move", _) => Item { detail: self.change.clone(), ..Item::step(id, "edit", &self.place()) },
            ("read", _) => Item::step(id, "read", &self.place()),
            ("search", _) => Item::step(id, "search", &self.title),
            _ => Item { detail: arguments(&self.input), ..Item::step(id, "tool", if self.title.is_empty() { "tool" } else { &self.title }) },
        }
    }
    fn pending(&self, id: &str, options: &Value) -> Pending {
        let mut p = Pending { id: id.into(), kind: PendingKind::Tool, title: self.title.clone(), detail: arguments(&self.input), ..Pending::default() };
        let ways: Vec<&Value> = options.as_array().into_iter().flatten().filter(|o| o["kind"] == "allow_once").collect();
        if let Some((agent, task)) = self.helper() { p.kind = PendingKind::Helper; (p.title, p.detail, p.why) = (agent, task, text(&self.given()["session"])); }
        else if self.kind == "switch_mode" { p.kind = PendingKind::Plan; p.title = tr("Plan", "แผน").into(); p.detail = self.out.clone(); }
        // More than one way to say yes is a question.
        else if ways.len() > 1 {
            p.kind = PendingKind::Question; p.detail = String::new();
            p.questions = vec![Question { id: "way".into(), head: String::new(), text: if self.out.is_empty() { self.title.clone() } else { self.out.clone() }, many: false, secret: false, options: ways.iter().map(|o| Choice { label: text(&o["name"]), about: String::new(), preview: String::new() }).collect() }];
        }
        else if let ("execute", Some(c)) = (self.kind.as_str(), self.command()) { p.kind = PendingKind::Command; p.title = c.into(); p.detail = String::new(); p.why = text(&self.input["toolSummary"]); }
        else if matches!(self.kind.as_str(), "edit" | "delete" | "move") { p.kind = PendingKind::Edit; p.title = self.place(); p.detail = self.change.clone(); }
        p
    }
}

enum Sent { Hello, Open, Mode(Mode), Model, Effort, Prompt }
struct Acp {
    account: Account, talk: String, folder: String, native: Option<String>,
    next: u64, sent: HashMap<u64, Sent>, session: Option<String>,
    /// What it says it can be set to, and what it still has to be set to before the next message goes out.
    modes: Value, options: Value, mode: Option<Mode>, wants: (Option<Mode>, Option<String>, Option<String>), setting: bool, /** It takes pictures. */ sees: bool,
    queue: VecDeque<String>, turns: usize, stopped: bool, why: Option<String>, full: Option<u64>,
    asked: HashMap<String, (Value, Value)>, told: Told,
    /// What came of something the person did, and that it cannot go on.
    late: Vec<Change>, gone: bool,
}

pub fn open(a: &Account, t: &Talk) -> (Command, Box<dyn Driver>) {
    let mut c = proc::command(bin(a.agent), Path::new(&t.folder), &env_for(a));
    c.arg("acp");
    (c, Box::new(Acp { account: a.clone(), talk: t.id.clone(), folder: t.folder.clone(), native: t.native.clone(), next: 0, sent: HashMap::new(), session: None, modes: Value::Null, options: Value::Null, mode: None,
        wants: (Some(t.mode), t.model.clone(), t.effort.clone()), setting: false, sees: false, queue: VecDeque::new(), turns: 0, stopped: false, why: None, full: None, asked: HashMap::new(), told: Told::new(&t.folder, false), late: vec![], gone: false }))
}
pub fn hello() -> Value { json!({ "protocolVersion": 1, "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false }, "clientInfo": { "name": "interline", "title": "Interline", "version": env!("CARGO_PKG_VERSION") } }) }
/// An error in the CLI's words, or in ours where the person has to do something about it.
pub fn failure(e: &Value) -> String {
    let more = e["data"].as_str().map(String::from).unwrap_or_else(|| text(&e["data"]["details"]));
    let why = [text(&e["message"]), more].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(": ");
    if e["code"] == -32000 || why.to_lowercase().contains("authentication required") { tr("AGY is not signed in. Sign in on the accounts page first", "AGY ยังไม่ได้ล็อกอิน ไปล็อกอินที่หน้าบัญชีก่อน").into() } else if why.is_empty() { e.to_string() } else { why }
}
/// Whether the plan is used up, and when it is back, in ms. Zero when it does not say.
fn used_up(why: &str) -> Option<u64> {
    let w = why.to_lowercase();
    if !["exhausted your quota", "quota reached", "hit your weekly limit", "hit your five"].iter().any(|k| w.contains(k)) { return None; }
    let Some((_, rest)) = w.split_once("resets in ") else { return Some(0) };
    // "1h18m40s"
    let (mut secs, mut n) = (0u64, 0u64);
    for c in rest.chars() { match c { '0'..='9' => n = n * 10 + u64::from(c as u8 - b'0'), 'd' => { secs += n * 86_400; n = 0; } 'h' => { secs += n * 3600; n = 0; } 'm' => { secs += n * 60; n = 0; } 's' => { secs += n; n = 0; } ' ' => {} _ => break } }
    Some(if secs == 0 { 0 } else { now() + secs * 1000 })
}

impl Acp {
    fn call(&mut self, what: Sent, method: &str, params: &Value, say: &Say) {
        self.next += 1;
        self.sent.insert(self.next, what);
        say.send(&json!({ "jsonrpc": "2.0", "id": self.next, "method": method, "params": params }));
    }
    fn reply(id: &Value, outcome: &Value, say: &Say) { say.send(&json!({ "jsonrpc": "2.0", "id": id, "result": { "outcome": outcome } })); }
    fn option(&self, category: &str) -> Option<&Value> { self.options.as_array().into_iter().flatten().find(|o| o["category"] == category || o["id"] == category) }
    fn now(&self, category: &str) -> Option<String> { self.option(category)?["currentValue"].as_str().map(String::from) }
    /// Nothing more can come of this program. The next message starts another.
    fn lost(&mut self, why: String) -> Vec<Change> { self.gone = true; self.queue.clear(); vec![Change::Done(Some(why))] }
    fn standing(&mut self) -> Vec<Change> {
        models::learn(&self.options);
        let mut c: Vec<Change> = self.now("model").map(Change::Using).into_iter().collect();
        c.push(Change::Effort(self.now("thought_level")));
        c
    }
    /// Sets one thing after the other, each on top of what the CLI said to the one before, and then lets the messages go.
    fn settle(&mut self, say: &Say) -> Vec<Change> {
        let Some(session) = self.session.clone().filter(|_| !self.setting) else { return vec![] };
        let mut c = vec![];
        if let Some(m) = self.wants.0.take() {
            let has = |m: Mode| self.modes["availableModes"].as_array().into_iter().flatten().any(|x| x["id"] == word(m)) || self.option("mode").is_some_and(|o| choices(o).iter().any(|x| x["value"] == word(m)));
            // Never freer than what was picked: where the picked one is missing, it asks.
            let to = if has(m) { m } else { c.push(Change::Refused(Mode::Ask, say!("AGY has no {} mode for this account or version", "AGY ไม่มีโหมด {} ให้บัญชีหรือรุ่นนี้", word(m)))); Mode::Ask };
            if !has(to) { return self.lost(tr("AGY does not say that it has a mode that asks first, so it was not started. Update AGY and try again", "AGY ไม่บอกว่ามีโหมดถามก่อนให้ใช้ จึงไม่ได้เริ่ม อัปเดต AGY แล้วลองใหม่").into()); }
            let current = if self.modes["currentModeId"].is_string() { mode_of(&self.modes["currentModeId"]) } else { self.now("mode").and_then(|w| mode_of(&json!(w))) };
            if self.mode.or(current) == Some(to) { self.mode = Some(to); } else {
                self.setting = true;
                if self.modes["availableModes"].is_array() { self.call(Sent::Mode(to), "session/set_mode", &json!({ "sessionId": session, "modeId": word(to) }), say); }
                else { let id = self.option("mode").map(|o| o["id"].clone()); self.call(Sent::Mode(to), "session/set_config_option", &json!({ "sessionId": session, "configId": id, "value": word(to) }), say); }
                return c;
            }
        }
        for (what, category) in [(Sent::Model, "model"), (Sent::Effort, "thought_level")] {
            let Some(want) = (if category == "model" { self.wants.1.take() } else { self.wants.2.take() }) else { continue };
            let o = self.option(category).cloned().unwrap_or_default();
            match pick(&o, &want) {
                Some(v) if o["currentValue"] != v => { self.setting = true; self.call(what, "session/set_config_option", &json!({ "sessionId": session, "configId": o["id"], "value": v }), say); return c; }
                None if category == "model" => c.push(Change::Kept(self.now("model"), say!("AGY has no {want} for this account", "AGY ไม่มี {want} ให้บัญชีนี้"))),
                // Another model has other levels. The page is told below which one it is at.
                _ => {}
            }
        }
        c.extend(self.standing());
        self.go(say);
        c
    }
    fn go(&mut self, say: &Say) {
        let Some(session) = self.session.clone().filter(|_| !self.setting && !self.queue.is_empty()) else { return };
        let t = self.queue.drain(..).collect::<Vec<_>>().join("\n\n");
        let mut prompt = vec![json!({ "type": "text", "text": t })];
        if self.sees { prompt.extend(crate::files::pictures_in(&t).iter().map(|(_, kind, b)| json!({ "type": "image", "mimeType": kind, "data": crate::files::encode(b) }))); }
        self.turns += 1;
        self.call(Sent::Prompt, "session/prompt", &json!({ "sessionId": session, "prompt": prompt }), say);
    }
    fn answered(&mut self, what: Sent, m: &mut Value, say: &Say) -> Vec<Change> {
        let failed = (!m["error"].is_null()).then(|| failure(&m["error"]));
        let r = &mut m["result"];
        match what {
            Sent::Hello => {
                if let Some(e) = failed { return self.lost(e); }
                if r["protocolVersion"] != 1 { return self.lost(say!("AGY uses ACP version {}, which Interline does not know yet", "AGY ใช้ ACP รุ่น {} ซึ่ง Interline ยังไม่รู้จัก", r["protocolVersion"])); }
                self.sees = r["agentCapabilities"]["promptCapabilities"]["image"] == true;
                let mut env = vec![json!({ "name": "INTERLINE_TALK", "value": self.talk })];
                if let Ok(h) = std::env::var("INTERLINE_HOME") { env.push(json!({ "name": "INTERLINE_HOME", "value": h })); }
                let ours = bridge_command(&self.account);
                let mut p = json!({ "cwd": self.folder, "mcpServers": [{ "name": "interline", "command": ours[0], "args": ours[1..], "env": env }] });
                let method = match &self.native { None => "session/new", Some(id) => {
                    p["sessionId"] = json!(id);
                    let can = &r["agentCapabilities"];
                    if !can["sessionCapabilities"]["resume"].is_null() { "session/resume" } else if can["loadSession"] == true { "session/load" } else { return self.lost(tr("This version of AGY cannot open an earlier session. Update AGY and try again", "AGY รุ่นนี้เปิด session เดิมต่อไม่ได้ อัปเดต AGY แล้วลองใหม่").into()); }
                } };
                self.call(Sent::Open, method, &p, say);
                vec![]
            }
            Sent::Open => {
                if let Some(e) = failed { return self.lost(if m["error"]["code"] == -32002 { tr("AGY no longer has this session. Start a new one instead", "AGY ไม่มี session นี้แล้ว เริ่ม session ใหม่แทน").into() } else { e }); }
                let Some(id) = r["sessionId"].as_str().map(String::from).or(self.native.clone()) else { return self.lost(tr("AGY did not name the session", "AGY ไม่บอกชื่อ session").into()) };
                (self.modes, self.options) = (r["modes"].take(), r["configOptions"].take());
                (self.session, self.native) = (Some(id.clone()), Some(id.clone()));
                let mut c = vec![Change::Native(id)];
                c.extend(self.settle(say));
                c
            }
            Sent::Mode(to) => {
                self.setting = false;
                if r["configOptions"].is_array() { self.options = r["configOptions"].take(); }
                let mut c = match (failed, self.mode) {
                    (None, _) => { self.mode = Some(to); vec![] }
                    (Some(e), Some(was)) => vec![Change::Refused(was, e)],
                    // It has never said yes to one, so nobody knows how freely it would work.
                    (Some(e), None) => return self.lost(say!("AGY could not set the mode, so it was not started: {e}", "AGY ตั้งโหมดไม่ได้ จึงไม่ได้เริ่ม: {e}")),
                };
                c.extend(self.settle(say));
                c
            }
            Sent::Model | Sent::Effort => {
                self.setting = false;
                if r["configOptions"].is_array() { self.options = r["configOptions"].take(); }
                let mut c = match failed { Some(e) if matches!(what, Sent::Model) => vec![Change::Kept(self.now("model"), e)], _ => vec![] };
                c.extend(self.settle(say));
                c
            }
            Sent::Prompt => {
                self.turns = self.turns.saturating_sub(1);
                let said = text(&r["stopReason"]);
                self.why = match (failed, said.as_str()) {
                    _ if self.stopped => None,
                    (Some(e), _) => { self.full = used_up(&e); Some(e) }
                    (None, "refusal") => Some(tr("AGY did not take this job", "AGY ไม่รับงานนี้").into()),
                    (None, "max_tokens" | "max_turn_requests") => Some(tr("AGY stopped before it was done, because it was too long for one turn. You can tell it to go on", "AGY หยุดก่อนทำเสร็จ เพราะยาวเกินที่ทำได้ในรอบเดียว สั่งให้ทำต่อได้").into()),
                    _ => None,
                };
                // One that was said while it worked has an answer of its own, and may still be on its way.
                if self.turns > 0 || !self.queue.is_empty() { return vec![]; }
                self.stopped = false;
                self.asked.clear();
                let mut c = self.told.whole();
                c.extend(self.full.take().filter(|_| self.why.is_some()).map(Change::Full));
                c.push(Change::Done(self.why.take()));
                c
            }
        }
    }
    fn wanted(&mut self, m: &Value, say: &Say) -> Vec<Change> {
        let p = &m["params"];
        if m["method"] != "session/request_permission" { say.send(&json!({ "jsonrpc": "2.0", "id": m["id"], "error": { "code": -32601, "message": "Interline cannot answer this kind of request." } })); return vec![]; }
        let id = m["id"].to_string();
        let mut c = self.told.whole();
        c.push(Change::Ask(self.told.learn(&p["toolCall"]).pending(&id, &p["options"])));
        self.asked.insert(id, (m["id"].clone(), p["options"].clone()));
        c
    }
}
impl Driver for Acp {
    fn begin(&mut self, say: &Say) { self.call(Sent::Hello, "initialize", &hello(), say); }
    fn send(&mut self, t: &str, say: &Say) { self.queue.push_back(t.into()); self.go(say); }
    fn stop(&mut self, say: &Say) {
        self.queue.clear();
        self.stopped = self.turns > 0;
        for (_, (id, _)) in self.asked.drain() { Self::reply(&id, &json!({ "outcome": "cancelled" }), say); }
        if let Some(s) = &self.session { say.send(&json!({ "jsonrpc": "2.0", "method": "session/cancel", "params": { "sessionId": s } })); }
    }
    fn mode(&mut self, m: Mode, say: &Say) { self.wants.0 = Some(m); let c = self.settle(say); self.late.extend(c); }
    fn model(&mut self, m: &str, say: &Say) { self.wants.1 = Some(m.into()); let c = self.settle(say); self.late.extend(c); }
    fn effort(&mut self, e: Option<&str>, say: &Say) { self.wants.2 = e.map(String::from); let c = self.settle(say); self.late.extend(c); }
    fn stop_job(&mut self, _: &str, _: &Say) {}
    fn late(&mut self) -> Vec<Change> { std::mem::take(&mut self.late) }
    fn gone(&self) -> bool { self.gone }
    fn answer(&mut self, a: &Answer, say: &Say) {
        let Some((id, options)) = self.asked.remove(&a.id) else { return };
        let all = || options.as_array().into_iter().flatten();
        // Never one that is remembered: that would change the person's own rules in the CLI.
        let chosen = if a.yes { a.answers.values().flatten().find_map(|w| all().find(|o| o["name"] == w.as_str())).or_else(|| all().find(|o| o["kind"] == "allow_once")) } else { all().find(|o| o["kind"] == "reject_once") };
        Self::reply(&id, &chosen.map_or_else(|| json!({ "outcome": "cancelled" }), |o| json!({ "outcome": "selected", "optionId": o["optionId"] })), say);
        if let Some(m) = a.mode.filter(|_| a.yes) { self.mode(m, say); }
        if !a.yes && !a.note.trim().is_empty() { self.send(a.note.trim(), say); }
    }
    fn line(&mut self, mut m: Value, say: &Say) -> Vec<Change> {
        match (m["method"].as_str(), m["id"].is_null()) {
            (Some(_), false) => self.wanted(&m, say),
            (Some("session/update"), _) => {
                let (p, ours) = (&m["params"], self.session.is_some() && m["params"]["sessionId"].as_str() == self.session.as_deref());
                let u = &p["update"];
                match u["sessionUpdate"].as_str().unwrap_or_default() {
                    "available_commands_update" => { super::calls::learn(&self.account, &self.folder, &u["availableCommands"]); vec![] }
                    "config_option_update" if ours => { self.options = u["configOptions"].clone(); self.standing() }
                    "session_info_update" if ours => u["title"].as_str().map(|t| Change::Title(t.into())).into_iter().collect(),
                    "current_mode_update" if ours && !self.setting => { let m = mode_of(&u["currentModeId"]).map(|m| if m == Mode::Edit && self.mode == Some(Mode::Free) { Mode::Free } else { m }); if m.is_some() && m != self.mode { self.mode = m; m.map(Change::Mode).into_iter().collect() } else { vec![] } }
                    // Before that, a session that is opened again may be told from its start.
                    _ if ours => self.told.update(u),
                    _ => vec![],
                }
            }
            // It no longer needs an answer, such as when the turn is stopped.
            (Some("$/cancel_request"), _) => { let id = m["params"]["requestId"].to_string(); if self.asked.remove(&id).is_some() { vec![Change::Unask(id)] } else { vec![] } }
            (None, false) => m["id"].as_u64().and_then(|id| self.sent.remove(&id)).map(|what| self.answered(what, &mut m, say)).unwrap_or_default(),
            _ => vec![],
        }
    }
}

/// A conversation told again by the CLI, which keeps it in a form of its own.
pub async fn recall(a: &Account, native: &str, folder: &str) -> Result<Vec<Item>> {
    let place = Path::new(folder);
    line::within(a, if place.is_dir() { place } else { &crate::paths::HOME }, false, Duration::from_secs(60), async |l| {
        l.ask("session/load", json!({ "sessionId": native, "cwd": folder, "mcpServers": [] })).await?;
        let (mut told, mut items) = (Told::new(folder, true), Vec::<Item>::new());
        let mut all: Vec<Change> = l.heard.iter().filter(|p| p["sessionId"] == native).flat_map(|p| told.update(&p["update"])).collect();
        all.extend(told.whole());
        for c in all { match c {
            Change::Item(i) => match items.iter_mut().find(|x| x.id == i.id) { Some(x) => *x = i, None => items.push(i) },
            Change::Ended(id, out, ok) => if let Some(x) = items.iter_mut().find(|x| x.id == id) { x.output = clip(out.trim_end(), 12_000); x.state = if ok { StepState::Done } else { StepState::Failed }; },
            Change::Shown(id, m) => if let Some(x) = items.iter_mut().find(|x| x.id == id) { x.media = m; },
            _ => {}
        } }
        for i in items.iter_mut().filter(|i| i.state == StepState::Running) { i.state = StepState::Failed; }
        let skip = items.len().saturating_sub(400);
        Ok(items.split_off(skip))
    }).await
}
/// Opens a session only to learn what can be picked in this folder, and lets go of it again. Nothing is said in it.
pub async fn look(a: &Account, place: &Path) -> Result<()> {
    line::within(a, place, false, Duration::from_secs(40), async |l| {
        let r = l.ask("session/new", json!({ "cwd": place, "mcpServers": [] })).await?;
        models::learn(&r["configOptions"]);
        // The commands come a moment later, by themselves.
        let commands = |l: &line::Line| l.heard.iter().rev().find(|p| p["update"]["sessionUpdate"] == "available_commands_update").map(|p| p["update"]["availableCommands"].clone());
        for _ in 0..20 { if commands(l).is_some() { break; } l.listen(Duration::from_millis(100)).await?; }
        super::calls::learn(a, &place.to_string_lossy(), &commands(l).unwrap_or(json!([])));
        if !l.hello["agentCapabilities"]["sessionCapabilities"]["close"].is_null() { let _ = l.ask("session/close", json!({ "sessionId": r["sessionId"] })).await; }
        Ok(())
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn call(u: Value) -> (Told, Call) { let mut t = Told::new("/p", false); let c = t.learn(&u); (t, c) }
    #[test]
    fn a_step_says_what_it_does() {
        let (_, c) = call(json!({ "toolCallId": "1", "kind": "execute", "title": "Run ls", "rawInput": { "CommandLine": "ls -la", "toolSummary": "List files" } }));
        assert_eq!((c.step("1").tool.as_str(), c.step("1").text.as_str()), ("command", "ls -la"));
        let p = c.pending("1", &json!([{ "kind": "allow_once" }])); assert_eq!((p.kind, p.title.as_str(), p.why.as_str()), (PendingKind::Command, "ls -la", "List files"));
        let (_, e) = call(json!({ "toolCallId": "2", "kind": "edit", "title": "Edit", "locations": [{ "path": "/p/a.ts" }], "content": [{ "type": "diff", "path": "/p/a.ts", "oldText": "a\nb\nc", "newText": "a\nx\nc" }] }));
        assert_eq!((e.step("2").text.as_str(), e.step("2").detail.as_str()), ("a.ts", "-b\n+x\n"));
    }
    #[test]
    fn knows_a_call_for_a_helper_in_either_form() {
        for u in [json!({ "toolCallId": "1", "title": "MCP Tool ask (interline)", "kind": "execute", "rawInput": { "ServerName": "interline", "ToolName": "ask", "Arguments": { "task": "look", "agent": "codex" } } }),
            json!({ "toolCallId": "1", "title": "x", "rawInput": { "ServerName": "interline", "ToolName": "ask", "Arguments": "{\"task\":\"look\",\"agent\":\"codex\"}" } }),
            json!({ "toolCallId": "1", "title": "Run mcp_interline_ask", "rawInput": { "task": "look", "agent": "codex" } })] {
            let (_, c) = call(u); assert_eq!(c.helper(), Some(("codex".into(), "look".into()))); assert_eq!(c.pending("1", &Value::Null).kind, PendingKind::Helper);
        }
        assert_eq!(call(json!({ "toolCallId": "1", "title": "MCP Tool ask (other)", "rawInput": { "ServerName": "other", "ToolName": "ask" } })).1.helper(), None);
    }
    #[test]
    fn hears_that_the_plan_is_used_up() {
        assert_eq!(used_up("You have exhausted your quota on this model"), Some(0));
        let at = used_up("Individual quota reached. Please upgrade your subscription. Resets in 1h18m40s.").unwrap() - now(); assert!((4_719_000..=4_720_000).contains(&at), "{at}");
        assert_eq!(used_up("Resource has been exhausted (e.g. check quota)."), None);
    }
    #[test]
    fn only_what_changed_is_shown() { assert_eq!(lines_of("", "a\nb"), "+a\n+b\n"); assert_eq!(lines_of("a\nb\n", "a\n"), "-b\n"); assert_eq!(lines_of("a", "a"), ""); assert_eq!(lines_of("x\nx", "x\nx\nx"), "+x\n"); }
}
