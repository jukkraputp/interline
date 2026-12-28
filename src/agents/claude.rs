//! Claude Code through its streaming JSON interface.
use super::{REFUSED, Say, Talk, Turn, TurnResult, relative, signed_out, text};
use crate::accounts::{bin, env_for};
use crate::bridge::Host;
use crate::proc::{self, clip};
use crate::types::*;
use anyhow::{Result, bail};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::process::Command;

// These wait for a person at a terminal, or move the session out of the run's worktree.
const NEVER: &str = "AskUserQuestion,EnterPlanMode,ExitPlanMode,EnterWorktree,ExitWorktree,CronCreate,CronDelete,CronList,ScheduleWakeup,mcp__interline__ask,mcp__interline__playbook,mcp__interline__sessions";
// Commands run freely inside the folder and without a way out of it, the same deal Codex gets.
const SANDBOX: &str = r#"{"sandbox":{"enabled":true,"autoAllowBashIfSandboxed":true,"allowUnsandboxedCommands":false}}"#;

struct Claude { host: Arc<Host>, account: Account, cwd: PathBuf, prompt: String, resume: Option<String> }

pub fn start(t: &Turn, host: Arc<Host>) -> Result<(Command, Box<dyn Talk>)> {
    std::fs::write(&t.system_file, &t.system)?;
    let mut c = proc::command(bin(Agent::Claude), &t.cwd, &env_for(&t.account));
    c.env("INTERLINE_HELPER", "1");
    c.args(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--permission-prompt-tool", "stdio"]);
    c.arg("--append-system-prompt-file").arg(&t.system_file);
    match t.access {
        Access::Write => c.args(["--permission-mode", "acceptEdits", "--disallowedTools", NEVER]),
        Access::Read => c.args(["--permission-mode", "dontAsk", "--tools", "Read,Glob,Grep", "--strict-mcp-config"]),
    };
    let mut settings: Value = if t.access == Access::Write { serde_json::from_str(SANDBOX)? } else { serde_json::json!({}) };
    if t.plain { settings["claudeMdExcludes"] = crate::plain::claude(&t.account, &t.cwd)["claudeMdExcludes"].take(); }
    if settings.as_object().is_some_and(|o| !o.is_empty()) { c.arg("--settings").arg(settings.to_string()); }
    for (flag, v) in [("--model", &t.model), ("--effort", &t.effort), ("--resume", &t.resume), ("--json-schema", &t.schema.as_ref().map(Value::to_string))] {
        if let Some(v) = v { c.arg(flag).arg(v); }
    }
    Ok((c, Box::new(Claude { host, account: t.account.clone(), cwd: t.cwd.clone(), prompt: t.prompt.clone(), resume: t.resume.clone() })))
}

fn describe(name: &str, input: &Value, cwd: &Path) -> String {
    if let Some(c) = input["command"].as_str() { return c.into(); }
    if let Some(p) = ["file_path", "path", "notebook_path"].iter().find_map(|k| input[*k].as_str()) { return relative(p, cwd); }
    if let Some(s) = ["pattern", "query", "url", "skill", "description"].iter().find_map(|k| input[*k].as_str()) { return clip(s, 300); }
    if name == "StructuredOutput" { String::new() } else { clip(&input.to_string(), 200) }
}
impl Talk for Claude {
    fn begin(&mut self, say: &Say) {
        say.send(&json!({ "type": "user", "message": { "role": "user", "content": std::mem::take(&mut self.prompt) }, "parent_tool_use_id": null, "session_id": self.resume.clone().unwrap_or_default() }));
    }
    fn line(&mut self, m: Value, say: &Say) -> Result<Option<TurnResult>> {
        match m["type"].as_str().unwrap_or_default() {
            "system" if m["subtype"] == "init" => self.host.session(&text(&m["session_id"])),
            "assistant" => for c in m["message"]["content"].as_array().into_iter().flatten().filter(|c| c["type"] == "tool_use" && c["name"] != "StructuredOutput") {
                let name = text(&c["name"]);
                self.host.activity(&format!("{name} {}", describe(&name, &c["input"], &self.cwd)));
            },
            "control_request" if m["request"]["subtype"] == "can_use_tool" => {
                let r = &m["request"];
                let command = r["input"]["command"].as_str();
                let response = if command.is_some_and(|c| self.host.allows(c)) { json!({ "behavior": "allow", "updatedInput": r["input"] }) } else {
                    self.host.blocked(command.unwrap_or_else(|| r["tool_name"].as_str().unwrap_or("tool")));
                    json!({ "behavior": "deny", "message": REFUSED })
                };
                say.send(&json!({ "type": "control_response", "response": { "subtype": "success", "request_id": m["request_id"], "response": response } }));
            }
            "result" => {
                if m["is_error"] == true || m["subtype"] != "success" {
                    let why = m["result"].as_str().map(String::from).unwrap_or_else(|| {
                        let e: Vec<_> = m["errors"].as_array().into_iter().flatten().map(text).collect();
                        if e.is_empty() { text(&m["subtype"]) } else { e.join("\n") }
                    });
                    let low = why.to_lowercase();
                    if m["api_error"] == "no_credential" || ["not logged in", "authentication error", "invalid api key", "oauth token"].iter().any(|k| low.contains(k)) { return Err(signed_out(&self.account, &why)); }
                    bail!(why);
                }
                let u = |k: &str| m["usage"][k].as_u64().unwrap_or(0);
                let cached = u("cache_read_input_tokens");
                return Ok(Some(TurnResult {
                    text: text(&m["result"]), structured: m["structured_output"].clone(),
                    usage: Some(Usage { input: u("input_tokens") + u("cache_creation_input_tokens") + cached, cached, output: u("output_tokens") }),
                }));
            }
            _ => {}
        }
        Ok(None)
    }
}
