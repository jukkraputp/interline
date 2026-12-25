//! Antigravity (AGY) through the Agent Client Protocol, version 1, which `agy acp` speaks. Nothing
//! but `start` and `COMMAND_KEYS` knows which CLI is at the other end.
//!
//! Its automatic mode also reads and writes outside the folder and runs what it finds safe with the
//! network on, so a helper never gets it. In the mode used here the CLI asks before every command,
//! and only the project's own test command is let through.
use crate::lang::tr;
use crate::say;
use super::{REFUSED, Say, Talk, Turn, TurnResult, relative, signed_out, text};
use crate::accounts::{bin, env_for};
use crate::bridge::Host;
use crate::error::user;
use crate::proc::{self, clip};
use crate::types::*;
use anyhow::{Result, anyhow, bail};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use tokio::process::Command;

#[derive(Clone, Copy, PartialEq)]
enum Sent { Hello, Open, Mode, Model, Effort, Prompt }
/// What is known of a tool call, which arrives in pieces.
#[derive(Default)]
struct Call { kind: String, title: String, paths: Vec<String>, allowed: bool }

struct Acp {
    host: Arc<Host>, account: Account, cwd: PathBuf, access: Access,
    model: Option<String>, effort: Option<String>, prompt: String, schema: Option<Value>, resume: Option<String>,
    sent: HashMap<u64, Sent>, next: u64,
    session: String, modes: Value, options: Value, set: Vec<Sent>,
    working: bool, again: bool, refused: bool,
    /// The message being written, which one it is, and the last whole one before it.
    text: String, message: Value, before: String,
    calls: HashMap<String, Call>, usage: Option<Usage>,
}

pub(super) fn start(t: &Turn, host: Arc<Host>) -> (Command, Box<dyn Talk>) {
    let mut c = proc::command(bin(t.account.agent), &t.cwd, &env_for(&t.account));
    c.env("INTERLINE_HELPER", "1").args(["acp", "--sandbox"]);
    // The protocol has no place for instructions that this CLI says it reads, so they lead the request.
    let mut prompt = format!("<instructions>\n{}\n</instructions>\n\n{}", t.system, t.prompt);
    if let Some(s) = &t.schema { prompt += &format!("\n\nEnd with a message that holds nothing but one JSON object of this form:\n{s}"); }
    (c, Box::new(Acp {
        host, account: t.account.clone(), cwd: t.cwd.clone(), access: t.access, model: t.model.clone(), effort: t.effort.clone(), prompt, schema: t.schema.clone(), resume: t.resume.clone(),
        sent: HashMap::new(), next: 0, session: String::new(), modes: Value::Null, options: Value::Null, set: vec![], working: false, again: false, refused: false,
        text: String::new(), message: Value::Null, before: String::new(), calls: HashMap::new(), usage: None,
    }))
}

/// Names of the argument that holds a command, in the words of different agents.
const COMMAND_KEYS: [&str; 4] = ["command", "CommandLine", "commandLine", "cmd"];
pub fn command_of(input: &Value) -> Option<&str> { COMMAND_KEYS.iter().find_map(|k| input[*k].as_str()) }
fn inside(path: &str, cwd: &Path) -> bool { let p = Path::new(path); p.starts_with(cwd) && !p.components().any(|c| c == Component::ParentDir) }
pub fn paths_of(call: &Value) -> Vec<String> {
    ["locations", "content"].iter().flat_map(|k| call[*k].as_array().into_iter().flatten()).filter_map(|x| x["path"].as_str()).map(String::from).collect()
}
/// The choices of one setting. They may come in groups.
pub fn choices(option: &Value) -> Vec<&Value> {
    option["options"].as_array().into_iter().flatten().flat_map(|o| match o["options"].as_array() { Some(g) => g.iter().collect::<Vec<_>>(), None => vec![o] }).collect()
}
/// The choice a person or another agent means by a word. Each CLI has its own name for the levels above high.
pub fn pick<'a>(option: &'a Value, want: &str) -> Option<&'a str> {
    let low = |s: &str| s.trim().to_lowercase().replace([' ', '_'], "-");
    let want = low(want);
    let same: &[&str] = match want.as_str() { "xhigh" | "extra" | "extra-high" => &["xhigh", "extra", "extra-high"], w => &[w] };
    choices(option).into_iter().find(|c| [&c["value"], &c["name"]].iter().filter_map(|v| v.as_str()).any(|v| same.contains(&low(v).as_str())))?["value"].as_str()
}
/// Whether a value has the shape a schema asks for. Knows as much of JSON Schema as our own schemas use.
fn fits(s: &Value, v: &Value) -> bool {
    let is = |t: &str| match t { "object" => v.is_object(), "array" => v.is_array(), "string" => v.is_string(), "boolean" => v.is_boolean(), "integer" => v.is_i64() || v.is_u64(), "number" => v.is_number(), "null" => v.is_null(), _ => true };
    (match &s["type"] { Value::String(t) => is(t), Value::Array(all) => all.iter().filter_map(Value::as_str).any(is), _ => true })
        && s["required"].as_array().into_iter().flatten().filter_map(Value::as_str).all(|k| v.get(k).is_some())
        && s["enum"].as_array().is_none_or(|e| e.contains(v))
        && s["properties"].as_object().into_iter().flatten().all(|(k, p)| v.get(k).is_none_or(|x| fits(p, x)))
        && (s["items"].is_null() || v.as_array().into_iter().flatten().all(|x| fits(&s["items"], x)))
}
/// The JSON object a message ends with, with or without a code fence or words around it.
fn object_in(t: &str, schema: &Value) -> Option<Value> {
    let end = t.rfind('}')? + 1;
    t[..end].match_indices('{').filter_map(|(i, _)| serde_json::from_str::<Value>(&t[i..end]).ok()).find(|v| fits(schema, v))
}

impl Acp {
    fn call(&mut self, what: Sent, method: &str, params: Value, say: &Say) {
        self.next += 1;
        self.sent.insert(self.next, what);
        say.send(&json!({ "jsonrpc": "2.0", "id": self.next, "method": method, "params": params }));
    }
    fn failure(&self, what: Sent, e: &Value) -> anyhow::Error {
        let why = [text(&e["message"]), e["data"].as_str().map(String::from).unwrap_or_else(|| text(&e["data"]["details"]))].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(": ");
        if e["code"] == -32000 || why.to_lowercase().contains("authentication required") { return signed_out(&self.account, &why); }
        match what {
            Sent::Open if self.resume.is_some() => user(format!("The earlier helper cannot go on ({why}). Leave `session` out to start a new one.")),
            _ => anyhow!(if why.is_empty() { e.to_string() } else { why }),
        }
    }
    fn mode(&self) -> &'static str { if self.access == Access::Write { "accept-edits" } else { "default" } }
    fn option(&self, category: &str) -> Option<&Value> { self.options.as_array().into_iter().flatten().find(|o| o["category"] == category || o["id"] == category) }

    /// Sets one thing after the other, each on top of what the CLI said to the one before, and then asks.
    fn go_on(&mut self, say: &Say) -> Result<()> {
        let first = |me: &mut Self, s: Sent| !me.set.contains(&s) && { me.set.push(s); true };
        if first(self, Sent::Mode) {
            let want = self.mode();
            // A person may have made another mode their usual one. Without the right one nothing is asked at all.
            if self.modes["availableModes"].is_array() {
                if self.modes["currentModeId"] != want {
                    if !self.modes["availableModes"].as_array().into_iter().flatten().any(|m| m["id"] == want) { bail!("{}", say!("{} has no {want} mode for helpers, so it was not started", "{} ไม่มีโหมด {want} ให้ผู้ช่วยใช้ จึงไม่ได้เริ่ม", self.account.agent.name())); }
                    self.call(Sent::Mode, "session/set_mode", json!({ "sessionId": self.session, "modeId": want }), say);
                    return Ok(());
                }
            } else if let Some(o) = self.option("mode") {
                let Some(v) = pick(o, want).map(String::from) else { bail!("{}", say!("{} has no {want} mode for helpers, so it was not started", "{} ไม่มีโหมด {want} ให้ผู้ช่วยใช้ จึงไม่ได้เริ่ม", self.account.agent.name())) };
                if o["currentValue"] != v.as_str() { let id = o["id"].clone(); self.choose(Sent::Mode, &id, &v, say); return Ok(()); }
            } else { bail!("{}", say!("{} does not say which modes it has, so it was not started. Update the CLI and try again", "{} ไม่บอกว่ามีโหมดอะไรบ้าง จึงไม่ได้เริ่ม อัปเดต CLI แล้วลองใหม่", self.account.agent.name())); }
        }
        for (what, category, want) in [(Sent::Model, "model", self.model.clone()), (Sent::Effort, "thought_level", self.effort.clone())] {
            let Some(want) = want.filter(|_| first(self, what)) else { continue };
            let o = self.option(category).cloned().unwrap_or_default();
            let Some(v) = pick(&o, &want) else {
                let known: Vec<_> = choices(&o).iter().filter_map(|c| c["value"].as_str()).collect();
                let name = if what == Sent::Model { "model" } else { "effort" };
                return Err(user(format!("{} has no {name} \"{want}\" here. {}", self.account.agent.name(), if known.is_empty() { format!("Leave `{name}` out.") } else { format!("It has: {}.", known.join(", ")) })));
            };
            if o["currentValue"] != v { self.choose(what, &o["id"], v, say); return Ok(()); }
        }
        let prompt = std::mem::take(&mut self.prompt);
        self.ask(&prompt, say);
        Ok(())
    }
    fn choose(&mut self, what: Sent, id: &Value, value: &str, say: &Say) { let p = json!({ "sessionId": self.session, "configId": id, "value": value }); self.call(what, "session/set_config_option", p, say); }
    fn ask(&mut self, prompt: &str, say: &Say) {
        self.working = true;
        let p = json!({ "sessionId": self.session, "prompt": [{ "type": "text", "text": prompt }] });
        self.call(Sent::Prompt, "session/prompt", p, say);
    }

    fn answered(&mut self, what: Sent, m: &mut Value, say: &Say) -> Result<Option<TurnResult>> {
        if !m["error"].is_null() { return Err(self.failure(what, &m["error"])); }
        let r = &mut m["result"];
        match what {
            Sent::Hello => {
                if r["protocolVersion"] != 1 { bail!("{}", say!("{} uses ACP version {}, which Interline does not know yet", "{} ใช้ ACP รุ่น {} ซึ่ง Interline ยังไม่รู้จัก", self.account.agent.name(), r["protocolVersion"])); }
                let mut p = json!({ "cwd": self.cwd, "mcpServers": [] });
                let method = match &self.resume {
                    None => "session/new",
                    Some(id) => {
                        p["sessionId"] = json!(id);
                        let can = &r["agentCapabilities"];
                        if !can["sessionCapabilities"]["resume"].is_null() { "session/resume" } else if can["loadSession"] == true { "session/load" } else { return Err(user("This helper cannot go on with an earlier session. Leave `session` out to start a new one.")); }
                    }
                };
                self.call(Sent::Open, method, p, say);
            }
            Sent::Open => {
                self.session = r["sessionId"].as_str().map(String::from).or(self.resume.clone()).unwrap_or_default();
                self.host.session(&self.session);
                (self.modes, self.options) = (r["modes"].take(), r["configOptions"].take());
                self.go_on(say)?;
            }
            Sent::Mode | Sent::Model | Sent::Effort => {
                if r["configOptions"].is_array() { self.options = r["configOptions"].take(); }
                self.go_on(say)?;
            }
            Sent::Prompt => return self.ended(r, say),
        }
        Ok(None)
    }
    fn ended(&mut self, r: &Value, say: &Say) -> Result<Option<TurnResult>> {
        if let Some(u) = r["usage"].as_object() {
            let n = |k: &str| u.get(k).and_then(Value::as_u64).unwrap_or(0);
            let (was, cached) = (self.usage.unwrap_or_default(), n("cachedReadTokens"));
            self.usage = Some(Usage { input: was.input + n("inputTokens") + n("cachedWriteTokens") + cached, cached: was.cached + cached, output: was.output + n("outputTokens") + n("thoughtTokens") });
        }
        self.whole();
        let said = std::mem::take(&mut self.before);
        match r["stopReason"].as_str().unwrap_or_default() {
            "end_turn" => {}
            // Some agents stop when they are told no. What they had found by then still counts.
            "cancelled" if self.refused && !said.trim().is_empty() => {}
            "cancelled" if self.refused => bail!("{}", say!("{} stopped after it was refused a command that a helper may not run", "{} หยุดหลังถูกปฏิเสธคำสั่งที่ผู้ช่วยรันเองไม่ได้", self.account.agent.name())),
            "refusal" => bail!("{}", say!("{} did not take this job\n{}", "{} ไม่รับงานนี้\n{}", self.account.agent.name(), clip(&said, 500))),
            why => bail!("{}", say!("{} stopped before it was done ({why})\n{}", "{} หยุดก่อนทำเสร็จ ({why})\n{}", self.account.agent.name(), clip(&said, 500))),
        }
        let structured = match &self.schema {
            None => Value::Null,
            Some(s) => match object_in(&said, s) {
                Some(v) => v,
                None if !self.again => {
                    self.again = true;
                    self.ask("Your last message did not end with the JSON object asked for. Send only that object now, with every required field.", say);
                    return Ok(None);
                }
                None => bail!("{}", say!("{} did not answer in the form it was asked for:\n{}", "{} ตอบไม่ตรงรูปแบบที่ขอ:\n{}", self.account.agent.name(), clip(&said, 500))),
            }
        };
        if said.trim().is_empty() { bail!("{}", say!("{} ended without an answer", "{} จบโดยไม่ได้ตอบอะไร", self.account.agent.name())); }
        Ok(Some(TurnResult { text: said, structured, usage: self.usage }))
    }
    /// The message being written is over. The last one with something in it is the answer.
    fn whole(&mut self) { let t = std::mem::take(&mut self.text); if !t.trim().is_empty() { self.before = t; } }

    fn update(&mut self, u: &Value) -> Result<()> {
        if !self.working { return Ok(()); } // an earlier conversation may be told again first
        match u["sessionUpdate"].as_str().unwrap_or_default() {
            "agent_message_chunk" => {
                if u["messageId"] != self.message { self.whole(); self.message = u["messageId"].clone(); }
                if let Some(t) = u["content"]["text"].as_str() { self.text += t; }
            }
            "tool_call" | "tool_call_update" => { self.whole(); self.tool(u)?; }
            "current_mode_update" if u["currentModeId"] != self.mode() => bail!("{}", say!("{} changed its own mode to {}, so the helper was stopped", "{} เปลี่ยนโหมดเองเป็น {} จึงหยุดผู้ช่วย", self.account.agent.name(), text(&u["currentModeId"]))),
            _ => {}
        }
        Ok(())
    }
    fn tool(&mut self, u: &Value) -> Result<()> {
        let id = text(&u["toolCallId"]);
        let new = !self.calls.contains_key(&id);
        let c = self.calls.entry(id).or_default();
        if let Some(k) = u["kind"].as_str() { c.kind = k.into(); }
        c.paths.extend(paths_of(u));
        if let Some(t) = command_of(&u["rawInput"]).or(u["title"].as_str()).filter(|t| *t != c.title) { c.title = t.into(); if new || u["status"] != "completed" { self.host.activity(&c.title); } }
        // The person's own rules in the CLI can let an edit through without a word to us. One that looks must not write.
        if self.access == Access::Read && u["status"] == "completed" && !c.allowed && matches!(c.kind.as_str(), "edit" | "delete" | "move") && let Some(p) = c.paths.iter().find(|p| inside(p, &self.cwd)) {
            bail!("{}", say!("{} edited a file although it was to read only, so the helper was stopped. Check {} and the allow rules in its settings.json", "{} แก้ไฟล์ทั้งที่ให้อ่านอย่างเดียว จึงหยุดผู้ช่วย ตรวจ {} และกฎ allow ใน settings.json ของมัน", self.account.agent.name(), relative(p, &self.cwd)));
        }
        Ok(())
    }
    fn asked(&mut self, m: &Value, say: &Say) {
        let (id, p) = (&m["id"], &m["params"]);
        if m["method"] != "session/request_permission" { say.send(&json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": REFUSED } })); return; }
        let t = &p["toolCall"];
        let c = self.calls.entry(text(&t["toolCallId"])).or_default();
        if let Some(k) = t["kind"].as_str() { c.kind = k.into(); }
        c.paths.extend(paths_of(t));
        let command = command_of(&t["rawInput"]);
        let ok = match c.kind.as_str() {
            "execute" => command.is_some_and(|c| self.host.allows(c)) && ["cwd", "Cwd"].iter().filter_map(|k| t["rawInput"][*k].as_str()).all(|d| inside(d, &self.cwd)),
            "read" | "search" => !c.paths.is_empty() && c.paths.iter().all(|p| inside(p, &self.cwd)),
            _ => false,
        };
        let option = |kind: &str| p["options"].as_array().into_iter().flatten().find(|o| o["kind"] == kind).map(|o| o["optionId"].clone());
        // Never one that is remembered: that would change the person's own settings.
        let (ok, chosen) = match ok.then(|| option("allow_once")).flatten() { Some(o) => (true, Some(o)), None => (false, option("reject_once")) };
        c.allowed = ok;
        if !ok {
            self.refused = true;
            let what = command.or(t["title"].as_str()).filter(|s| !s.is_empty()).or(Some(c.title.as_str()).filter(|s| !s.is_empty())).unwrap_or("tool").to_string();
            self.host.blocked(&what);
        }
        say.send(&json!({ "jsonrpc": "2.0", "id": id, "result": { "outcome": match chosen { Some(o) => json!({ "outcome": "selected", "optionId": o }), None => json!({ "outcome": "cancelled" }) } } }));
    }
}
impl Talk for Acp {
    fn begin(&mut self, say: &Say) {
        // No file or terminal service is offered, so the CLI's own rules and sandbox stay in charge.
        self.call(Sent::Hello, "initialize", json!({ "protocolVersion": 1, "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false }, "clientInfo": { "name": "interline", "title": "Interline", "version": env!("CARGO_PKG_VERSION") } }), say);
    }
    fn line(&mut self, mut m: Value, say: &Say) -> Result<Option<TurnResult>> {
        match (m["method"].as_str(), m["id"].is_null()) {
            (Some(_), false) => self.asked(&m, say),
            (Some("session/update"), true) if m["params"]["sessionId"] == self.session.as_str() => self.update(&m["params"]["update"])?,
            (None, false) => if let Some(what) = m["id"].as_u64().and_then(|id| self.sent.remove(&id)) { return self.answered(what, &mut m, say); },
            _ => {}
        }
        Ok(None)
    }
    fn unheard(&self) -> Option<&'static str> { (self.sent.values().any(|s| *s == Sent::Hello)).then_some(tr("AGY has to be 1.5.0 or later. Update it with agy update", "ต้องใช้ AGY รุ่น 1.5.0 ขึ้นไป อัปเดตด้วย agy update")) }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn finds_the_object_at_the_end() {
        let s = crate::bridge::verdict_schema();
        let v = r#"{"pass":true,"summary":"a {b} c","findings":[]}"#;
        for t in [v.to_string(), format!("Looks fine {{really}}.\n```json\n{v}\n```"), format!("{{\"pass\":1}} then {v}")] { assert_eq!(object_in(&t, &s).unwrap()["summary"], "a {b} c", "{t}"); }
        for t in ["", "no", r#"{"pass":true,"summary":"x"}"#, r#"{"pass":"yes","summary":"x","findings":[]}"#, r#"{"pass":true,"summary":"x","findings":[{"file":"a"}]}"#] { assert!(object_in(t, &s).is_none(), "{t}"); }
    }
    #[test]
    fn picks_by_value_name_or_the_usual_word() {
        let o = json!({ "options": [{ "group": "g", "name": "G", "options": [{ "value": "gemini-3.5-pro", "name": "Gemini 3.5 Pro" }] }, { "value": "extra", "name": "Extra" }] });
        assert_eq!(pick(&o, "Gemini 3.5 pro"), Some("gemini-3.5-pro"));
        assert_eq!(pick(&o, "xhigh"), Some("extra"));
        assert_eq!(pick(&o, "gemini"), None);
    }
    #[test]
    fn knows_what_is_in_the_folder() { let c = Path::new("/a/b"); assert!(inside("/a/b/c", c) && !inside("/a/bc", c) && !inside("/a/b/../x", c) && !inside("c", c)); }
}
