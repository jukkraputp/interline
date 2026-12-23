//! The models an account can use, as its own CLI lists them. Nothing is kept here that could go out of date.
use crate::accounts::{bin, env_for};
use crate::error::user;
use crate::paths::HOME;
use crate::proc;
use crate::types::*;
use anyhow::{Context, Result};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

/// Asking starts the CLI for a second or two, so an answer is used again for a while.
const FRESH: Duration = Duration::from_secs(900);
type Known = HashMap<String, (Instant, Vec<Model>)>;
static KNOWN: LazyLock<Mutex<Known>> = LazyLock::new(Mutex::default);

/// After an account signs in another way it may have other models.
pub fn forget(account: &str) { KNOWN.lock().unwrap().remove(account); }

pub async fn list(a: &Account) -> Result<Vec<Model>> {
    if let Some((at, m)) = KNOWN.lock().unwrap().get(&a.id) && at.elapsed() < FRESH { return Ok(m.clone()); }
    let found = tokio::time::timeout(Duration::from_secs(20), ask(a)).await.map_err(|_| user(format!("{} ไม่ตอบว่ามีโมเดลอะไรบ้าง", a.agent.name())))??;
    if found.is_empty() { return Err(user(format!("{} ไม่ได้บอกว่ามีโมเดลอะไรบ้าง", a.agent.name()))); }
    KNOWN.lock().unwrap().insert(a.id.clone(), (Instant::now(), found.clone()));
    Ok(found)
}
async fn ask(a: &Account) -> Result<Vec<Model>> {
    let mut c = proc::command(bin(a.agent), &HOME, &env_for(a));
    let lines = match a.agent {
        Agent::Claude => {
            // No session comes of this, so the person's hooks and MCP servers are not started for it.
            c.args(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--strict-mcp-config", "--settings", r#"{"disableAllHooks":true}"#]);
            vec![json!({ "type": "control_request", "request_id": "models", "request": { "subtype": "initialize" } })]
        }
        Agent::Codex => {
            c.arg("app-server");
            vec![
                json!({ "id": 1, "method": "initialize", "params": { "clientInfo": { "name": "interline", "title": "Interline", "version": env!("CARGO_PKG_VERSION") } } }),
                json!({ "method": "initialized" }),
                json!({ "id": 2, "method": "model/list", "params": { "limit": 100 } }),
            ]
        }
    };
    let mut child = c.spawn().map_err(|e| if e.kind() == std::io::ErrorKind::NotFound { user(format!("ไม่พบคำสั่ง {} ในเครื่อง", a.agent.id())) } else { e.into() })?;
    let mut input = child.stdin.take().context("stdin")?;
    let mut out = BufReader::new(child.stdout.take().context("stdout")?).lines();
    // Kept open until the answer is in: either CLI leaves when this ends.
    for l in lines { input.write_all(format!("{l}\n").as_bytes()).await?; }
    let mut found = Ok(vec![]);
    while let Some(l) = out.next_line().await? {
        let Ok(m) = serde_json::from_str::<Value>(&l) else { continue };
        if m["type"] == "control_response" { found = Ok(claude(&m["response"]["response"]["models"])); break; }
        if m["id"] == 2 { found = m["error"]["message"].as_str().map_or_else(|| Ok(codex(&m["result"]["data"])), |e| Err(user(e.to_string()))); break; }
    }
    drop(input);
    proc::stop(&mut child).await;
    found
}
fn text(v: &Value) -> String { v.as_str().unwrap_or_default().to_string() }
fn claude(all: &Value) -> Vec<Model> {
    // "default" is Claude Code's advice, not what this person has set, and it is one of the others.
    all.as_array().into_iter().flatten().filter(|m| m["value"] != "default" && m["value"].is_string()).map(|m| {
        let (name, about) = (text(&m["displayName"]), text(&m["description"]));
        // The description begins with the full name: "Opus 5.6 · For complex work · $4/$20 per Mtok".
        let mut parts: Vec<&str> = about.split(" · ").collect();
        let long = if parts.len() > 1 && parts[0].starts_with(&name) { parts.remove(0).to_string() } else { name };
        Model { id: text(&m["value"]), full: text(&m["resolvedModel"]), name: long, about: parts.join(", ") }
    }).collect()
}
fn codex(all: &Value) -> Vec<Model> {
    all.as_array().into_iter().flatten().filter(|m| m["hidden"] != true && m["model"].is_string()).map(|m| Model { id: text(&m["model"]), full: text(&m["model"]), name: text(&m["displayName"]), about: text(&m["description"]).trim_end_matches('.').into() }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_what_claude_code_lists() {
        let m = claude(&json!([{ "value": "default", "displayName": "Default" }, { "value": "opus", "resolvedModel": "claude-opus-5-6", "displayName": "Opus", "description": "Opus 5.6 · For complex work · $4/$20 per Mtok" }, { "value": "my-model", "displayName": "my-model", "description": "Custom model" }]));
        assert_eq!(m.iter().map(|m| (m.id.as_str(), m.name.as_str(), m.about.as_str())).collect::<Vec<_>>(), [("opus", "Opus 5.6", "For complex work, $4/$20 per Mtok"), ("my-model", "my-model", "Custom model")]);
    }
}
