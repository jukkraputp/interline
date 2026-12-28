//! Codex through `codex app-server`, the protocol its own editor extension uses.
use crate::say;
use super::{Say, Talk, Turn, TurnResult, relative, signed_out, text, unwrap_shell};
use crate::accounts::{bin, env_for};
use crate::bridge::Host;
use crate::proc::{self, clip};
use crate::types::*;
use anyhow::{Result, anyhow};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::Arc;
use tokio::process::Command;

struct Codex { host: Arc<Host>, account: Account, cwd: PathBuf, open: Value, resume: bool, turn: Value, structured: bool, text: String, last_error: String, usage: Option<Usage> }
// One request of each kind is ever sent, so its id says what an answer is for.
const INIT: u64 = 1;
const THREAD: u64 = 2;
const TURN: u64 = 3;

pub fn start(t: &Turn, host: Arc<Host>) -> Result<(Command, Box<dyn Talk>)> {
    let mut c = proc::command(bin(Agent::Codex), &t.cwd, &env_for(&t.account));
    c.env("INTERLINE_HELPER", "1");
    if t.plain { crate::plain::codex(&t.account, &mut c)?; }
    c.arg("app-server");
    let mut open = json!({
        "cwd": t.cwd, "sandbox": "read-only",
        "approvalPolicy": "never", "developerInstructions": t.system,
    });
    let mut config = if t.account.local.is_none() { crate::context::now().config() } else { json!({}) };
    if t.has_bridge { config["mcp_servers.interline.enabled"] = json!(false); }
    open["config"] = config;
    if let Some(m) = &t.model { open["model"] = json!(m); }
    if let Some(id) = &t.resume { open["threadId"] = json!(id); }
    let mut turn = json!({ "input": [{ "type": "text", "text": t.prompt, "text_elements": [] }] });
    if t.access == Access::Write {
        // Asked for when the thread starts, this would also mark the folder as trusted in the person's own settings.
        turn["sandboxPolicy"] = json!({ "type": "workspaceWrite", "writableRoots": [], "networkAccess": false, "excludeTmpdirEnvVar": false, "excludeSlashTmp": false });
    }
    if let Some(e) = &t.effort { turn["effort"] = json!(e); }
    if let Some(s) = &t.schema { turn["outputSchema"] = s.clone(); }
    Ok((c, Box::new(Codex { host, account: t.account.clone(), cwd: t.cwd.clone(), open, resume: t.resume.is_some(), turn, structured: t.schema.is_some(), text: String::new(), last_error: String::new(), usage: None })))
}

impl Codex {
    fn failure(&self, why: String) -> anyhow::Error {
        let low = why.to_lowercase();
        if ["not logged in", "401", "unauthorized", "refresh token", "sign in again", "signed in again"].iter().any(|k| low.contains(k)) { signed_out(&self.account, &why) } else { anyhow!(why) }
    }
    fn answered(&mut self, id: u64, m: &Value, say: &Say) -> Result<()> {
        if !m["error"].is_null() { return Err(self.failure(m["error"]["message"].as_str().map_or_else(|| m["error"].to_string(), Into::into))); }
        match id {
            INIT => {
                say.send(&json!({ "method": "initialized" }));
                say.send(&json!({ "id": THREAD, "method": if self.resume { "thread/resume" } else { "thread/start" }, "params": self.open.take() }));
            }
            THREAD => {
                let thread = &m["result"]["thread"]["id"];
                self.host.session(&text(thread));
                let mut p = self.turn.take();
                p["threadId"] = thread.clone();
                say.send(&json!({ "id": TURN, "method": "turn/start", "params": p }));
            }
            _ => {}
        }
        Ok(())
    }
    fn item(&mut self, i: &Value, ended: bool) {
        match i["type"].as_str().unwrap_or_default() {
            "agentMessage" if ended && !text(&i["text"]).trim().is_empty() => self.text = text(&i["text"]),
            _ if ended => {}
            "commandExecution" => self.host.activity(&unwrap_shell(&text(&i["command"]))),
            "fileChange" => self.host.activity(&format!("Edit {}", i["changes"].as_array().into_iter().flatten().map(|c| relative(&text(&c["path"]), &self.cwd)).collect::<Vec<_>>().join(", "))),
            "mcpToolCall" => self.host.activity(&format!("{}/{}", text(&i["server"]), text(&i["tool"]))),
            "webSearch" => self.host.activity(&format!("Web search {}", text(&i["query"]))),
            _ => {}
        }
    }
    /// The policy is never to ask, so this only answers a CLI that asks all the same.
    fn asked(&self, m: &Value, say: &Say) {
        let (id, p) = (&m["id"], &m["params"]);
        say.send(&match m["method"].as_str().unwrap_or_default() {
            "item/commandExecution/requestApproval" => {
                let c = unwrap_shell(&text(&p["command"]));
                let ok = self.host.allows(&c);
                if !ok { self.host.blocked(&c); }
                json!({ "id": id, "result": { "decision": if ok { "accept" } else { "decline" } } })
            }
            "item/fileChange/requestApproval" => { self.host.blocked("change files outside the folder"); json!({ "id": id, "result": { "decision": "decline" } }) }
            "item/permissions/requestApproval" => json!({ "id": id, "result": { "permissions": {}, "scope": "turn" } }),
            _ => json!({ "id": id, "error": { "code": -32601, "message": "A helper cannot ask the person anything." } }),
        });
    }
}
impl Talk for Codex {
    fn begin(&mut self, say: &Say) {
        say.send(&json!({ "id": INIT, "method": "initialize", "params": { "clientInfo": { "name": "interline", "title": "Interline", "version": env!("CARGO_PKG_VERSION") }, "capabilities": { "experimentalApi": false, "requestAttestation": false } } }));
    }
    fn line(&mut self, m: Value, say: &Say) -> Result<Option<TurnResult>> {
        let p = &m["params"];
        match (m["method"].as_str(), m["id"].as_u64()) {
            (Some(_), _) if !m["id"].is_null() => self.asked(&m, say),
            (None, Some(id)) => self.answered(id, &m, say)?,
            (Some("item/started"), _) => self.item(&p["item"], false),
            (Some("item/completed"), _) => self.item(&p["item"], true),
            (Some("thread/tokenUsage/updated"), _) => {
                // `total` covers the whole thread, so this turn is the sum of each model call's `last`.
                let (last, u) = (&p["tokenUsage"]["last"], self.usage.get_or_insert_default());
                let n = |k: &str| last[k].as_u64().unwrap_or(0);
                *u = Usage { input: u.input + n("inputTokens"), cached: u.cached + n("cachedInputTokens"), output: u.output + n("outputTokens") };
            }
            (Some("error"), _) => {
                self.last_error = text(&p["error"]["message"]);
                if p["willRetry"] == true { self.host.activity(&self.last_error); }
            }
            (Some("turn/completed"), _) => {
                let t = &p["turn"];
                if t["status"] != "completed" {
                    let why = [text(&t["error"]["message"]), self.last_error.clone(), say!("Codex ended with the status {}", "Codex จบด้วยสถานะ {}", text(&t["status"]))].into_iter().find(|s| !s.is_empty()).unwrap_or_default();
                    return Err(self.failure(why));
                }
                let structured = if self.structured { serde_json::from_str(&self.text).map_err(|_| anyhow!("{}", say!("Codex did not answer in the form it was asked for:\n{}", "Codex ตอบไม่ตรงรูปแบบที่ขอ:\n{}", clip(&self.text, 500))))? } else { Value::Null };
                return Ok(Some(TurnResult { text: std::mem::take(&mut self.text), structured, usage: self.usage }));
            }
            _ => {}
        }
        Ok(None)
    }
}
