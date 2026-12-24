//! Asks a CLI something over its own protocol, without a session coming of it.
use crate::accounts::{bin, env_for};
use crate::error::user;
use crate::paths::HOME;
use crate::proc;
use crate::types::*;
use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStdin, ChildStdout};

pub struct Line { agent: Agent, child: Child, input: ChildStdin, out: Lines<BufReader<ChildStdout>>, asked: u64,
    /// What the CLI said about itself at the start.
    pub hello: Value,
}
impl Line {
    async fn send(&mut self, v: Value) -> Result<()> { Ok(self.input.write_all(format!("{v}\n").as_bytes()).await?) }
    pub async fn ask(&mut self, what: &str, with: Value) -> Result<Value> {
        self.asked += 1;
        let (id, name) = (self.asked, self.asked.to_string());
        self.send(match self.agent {
            Agent::Claude => { let mut r = with; r["subtype"] = what.into(); json!({ "type": "control_request", "request_id": name, "request": r }) }
            Agent::Codex => json!({ "id": id, "method": what, "params": with }),
            Agent::Agy => return Err(crate::accounts::helps_only()),
        }).await?;
        while let Some(l) = self.out.next_line().await? {
            let Ok(mut m) = serde_json::from_str::<Value>(&l) else { continue };
            let (answer, error) = match self.agent {
                Agent::Claude if m["type"] == "control_response" && m["response"]["request_id"] == name.as_str() => (m["response"]["response"].take(), m["response"]["error"].take()),
                Agent::Codex if m["id"] == id && m.get("method").is_none() => (m["result"].take(), m["error"]["message"].take()),
                _ => continue,
            };
            return error.as_str().map_or(Ok(answer), |e| Err(user(format!("{}: {}", self.agent.name(), proc::headline(e, 300)))));
        }
        bail!("{} left without an answer to {what}", self.agent.id())
    }
}

/// Starts the CLI, lets `work` ask it things, and stops it again whatever comes of that.
/// The person's hooks are not run for it, and Claude starts their MCP servers only when `servers` is set.
pub async fn with<T>(a: &Account, servers: bool, limit: Duration, work: impl AsyncFnOnce(&mut Line) -> Result<T>) -> Result<T> { within(a, &HOME, servers, limit, work).await }
/// The same from a certain folder, for what a project has of its own.
pub async fn within<T>(a: &Account, place: &Path, servers: bool, limit: Duration, work: impl AsyncFnOnce(&mut Line) -> Result<T>) -> Result<T> {
    let mut c = proc::command(bin(a.agent), place, &env_for(a));
    match a.agent {
        Agent::Claude => { c.args(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--settings", r#"{"disableAllHooks":true}"#]); if !servers { c.arg("--strict-mcp-config"); } }
        Agent::Codex => { c.arg("app-server"); }
        Agent::Agy => return Err(crate::accounts::helps_only()),
    }
    let mut child = c.stderr(Stdio::null()).spawn().map_err(|e| if e.kind() == std::io::ErrorKind::NotFound { user(format!("ไม่พบคำสั่ง {} ในเครื่อง", a.agent.id())) } else { e.into() })?;
    let (input, out) = (child.stdin.take().context("stdin")?, BufReader::new(child.stdout.take().context("stdout")?).lines());
    let mut line = Line { agent: a.agent, child, input, out, asked: 0, hello: Value::Null };
    let got = tokio::time::timeout(limit, async {
        line.hello = match a.agent {
            Agent::Claude => line.ask("initialize", json!({})).await?,
            Agent::Codex => line.ask("initialize", json!({ "clientInfo": { "name": "interline", "title": "Interline", "version": env!("CARGO_PKG_VERSION") } })).await?,
            Agent::Agy => Value::Null,
        };
        if a.agent == Agent::Codex { line.send(json!({ "method": "initialized" })).await?; }
        work(&mut line).await
    }).await;
    proc::stop(&mut line.child).await;
    got.unwrap_or_else(|_| Err(user(format!("{} ไม่ตอบภายใน {} วินาที", a.agent.name(), limit.as_secs()))))
}
