//! Accounts are folders. Each CLI keeps its own login inside the folder we point it at,
//! so this module never reads, copies or stores a token.
use crate::error::user;
use crate::library::check_id;
use crate::paths::{HOME, at, user_home, write_atomic};
use crate::proc::{self, Env, Keep};
use crate::types::*;
use anyhow::Result;
use serde::Serialize;
use serde_json::Value;
use std::path::PathBuf;
use std::time::Duration;
use std::{env, fs};

pub fn load() -> Result<Vec<Account>> {
    let Ok(text) = fs::read_to_string(at("accounts.yaml")) else { return Ok(vec![]) };
    let mut all: Vec<Account> = serde_yaml_ng::from_str::<Option<Vec<Account>>>(&text).map_err(|e| user(format!("accounts.yaml ผิดรูปแบบ: {e}")))?.unwrap_or_default();
    for a in &mut all { if a.label.is_empty() { a.label = a.id.clone(); } }
    Ok(all)
}
fn save(list: &[Account]) -> Result<()> { write_atomic(&at("accounts.yaml"), &serde_yaml_ng::to_string(list)?) }

pub fn get(id: &str) -> Result<Account> { load()?.into_iter().find(|a| a.id == id).ok_or_else(|| user(format!("ไม่พบบัญชี \"{id}\""))) }
pub fn get_for(id: &str, agent: Agent) -> Result<Account> {
    let a = get(id)?;
    if a.agent == agent { Ok(a) } else { Err(user(format!("บัญชี \"{}\" เป็นของ {} ใช้กับ {} ไม่ได้", a.label, a.agent.name(), agent.name()))) }
}

pub fn add(agent: Agent, label: &str, billing: Billing) -> Result<Account> {
    let label = label.trim();
    if label.is_empty() { return Err(user("ตั้งชื่อบัญชีก่อน")); }
    let mut list = load()?;
    let mut slug: String = label.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    slug = slug.split('-').filter(|s| !s.is_empty()).collect::<Vec<_>>().join("-").chars().take(24).collect();
    let base = if slug.is_empty() { agent.id().to_string() } else { format!("{}-{}", agent.id(), slug.trim_end_matches('-')) };
    let id = (1..).map(|n| if n == 1 { base.clone() } else { format!("{base}-{n}") })
        .find(|id| !list.iter().any(|a| a.id == *id) && !at("accounts").join(id).exists()).expect("some number is free");
    let dir = at("accounts").join(check_id(&id)?);
    fs::create_dir_all(&dir)?;
    // Keeps two Codex logins from sharing one entry in the system keyring.
    if agent == Agent::Codex { fs::write(dir.join("config.toml"), "cli_auth_credentials_store = \"file\"\n")?; }
    #[cfg(unix)]
    { use std::os::unix::fs::PermissionsExt; fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))?; }
    let account = Account { id, agent, label: label.into(), billing, dir: Some(dir) };
    list.push(account.clone());
    save(&list)?;
    Ok(account)
}
/// Takes the account off the list. Its folder, and the login in it, stays on disk.
pub fn remove(id: &str) -> Result<()> { save(&load()?.into_iter().filter(|a| a.id != id).collect::<Vec<_>>()) }

/// What to change in the environment so the CLI uses this account and no other.
pub fn env_for(a: &Account) -> Env {
    // Set when Interline was started from inside a Claude Code session.
    let mut e: Env = vec![("INTERLINE_HELPER".into(), None)];
    e.extend(["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SSE_PORT", "CLAUDE_CODE_SESSION_ID"].iter().map(|k| (k.to_string(), None)));
    if let Some(dir) = &a.dir {
        let (home, keys): (&str, &[&str]) = match a.agent {
            Agent::Claude => ("CLAUDE_CONFIG_DIR", &["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"]),
            Agent::Codex => ("CODEX_HOME", &["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN"]),
        };
        // A key left in the shell would win over this account's own login.
        e.extend(keys.iter().map(|k| (k.to_string(), None)));
        e.push((home.into(), Some(dir.to_string_lossy().into_owned())));
    }
    e
}
pub fn bin(agent: Agent) -> String {
    let (var, name) = match agent { Agent::Claude => ("INTERLINE_CLAUDE_BIN", "claude"), Agent::Codex => ("INTERLINE_CODEX_BIN", "codex") };
    env::var(var).unwrap_or_else(|_| name.into())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status { pub id: String, pub installed: bool, pub logged_in: bool, pub detail: String, pub bridge: bool }

pub async fn status(a: &Account) -> Status {
    let mut s = Status { id: a.id.clone(), installed: true, logged_in: false, detail: String::new(), bridge: bridge_installed(a) };
    let mut cmd = proc::command(bin(a.agent), &HOME, &env_for(a));
    cmd.args(match a.agent { Agent::Claude => ["auth", "status"], Agent::Codex => ["login", "status"] });
    match tokio::time::timeout(Duration::from_secs(20), proc::run(cmd, Keep::Head(8000))).await {
        Err(_) => s.detail = "CLI ไม่ตอบภายใน 20 วินาที".into(),
        Ok(Err(e)) => {
            s.installed = e.downcast_ref::<std::io::Error>().is_none_or(|e| e.kind() != std::io::ErrorKind::NotFound);
            s.detail = if s.installed { e.to_string() } else { format!("ไม่พบคำสั่ง {}", bin(a.agent)) };
        }
        Ok(Ok(d)) if a.agent == Agent::Codex => {
            s.logged_in = d.code == 0;
            if s.logged_in { s.detail = format!("{}\n{}", d.out, d.err).lines().map(str::trim).find(|l| l.to_lowercase().contains("logged in")).unwrap_or("").into(); }
        }
        Ok(Ok(d)) => {
            let v: Value = d.out.find('{').zip(d.out.rfind('}')).and_then(|(i, j)| serde_json::from_str(&d.out[i..=j]).ok()).unwrap_or_default();
            s.logged_in = v["loggedIn"] == true;
            s.detail = ["email", "subscriptionType", "authMethod"].iter().filter_map(|k| v[*k].as_str()).filter(|x| !x.is_empty() && *x != "none").collect::<Vec<_>>().join(", ");
        }
    }
    s
}

pub fn login_args(a: &Account) -> &'static [&'static str] {
    match (a.agent, a.billing) {
        (Agent::Claude, Billing::Subscription) => &["auth", "login", "--claudeai"],
        (Agent::Claude, Billing::Api) => &["auth", "login", "--console"],
        (Agent::Codex, Billing::Subscription) => &["login"],
        (Agent::Codex, Billing::Api) => &["login", "--with-api-key"],
    }
}
fn quote(s: &str) -> String { if cfg!(windows) { format!("\"{s}\"") } else { format!("'{}'", s.replace('\'', "'\\''")) } }
/// A line that runs this program again in a terminal.
pub fn own_command(args: &[&str]) -> String {
    let exe = env::current_exe().map_or_else(|_| "interline".into(), |p| p.to_string_lossy().into_owned());
    let mut all = vec![quote(&exe)];
    if let Ok(h) = env::var("INTERLINE_HOME") { all.extend(["--home".into(), quote(&h)]); }
    all.extend(args.iter().map(|a| quote(a)));
    all.join(" ")
}
/// Opens a terminal window on this computer and runs a line in it.
pub fn open_terminal(line: &str) -> Result<bool> {
    let script = |name: &str, body: String| -> Result<String> {
        let f = at(name);
        fs::write(&f, body)?;
        #[cfg(unix)]
        { use std::os::unix::fs::PermissionsExt; fs::set_permissions(&f, fs::Permissions::from_mode(0o700))?; }
        Ok(f.to_string_lossy().into_owned())
    };
    let tries: Vec<(&str, Vec<String>)> = if cfg!(target_os = "macos") { vec![("open", vec![script("open.command", format!("#!/bin/sh\n{line}\n"))?])] }
    else if cfg!(windows) { vec![("cmd", vec!["/c".into(), "start".into(), String::new(), script("open.cmd", format!("@echo off\r\nchcp 65001 >nul\r\n{line}\r\npause\r\n"))?])] }
    else {
        let sh = |pre: &str| vec![pre.to_string(), "sh".into(), "-c".into(), line.to_string()];
        vec![("x-terminal-emulator", sh("-e")), ("gnome-terminal", sh("--")), ("konsole", sh("-e")), ("xterm", sh("-e"))]
    };
    use std::process::{Command, Stdio};
    for (bin, args) in tries {
        if let Ok(mut c) = Command::new(bin).args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn() {
            std::thread::spawn(move || c.wait());
            return Ok(true);
        }
    }
    Ok(false)
}

/// Where the CLI keeps its files for this account.
pub fn home(a: &Account) -> PathBuf {
    let (var, name) = match a.agent { Agent::Claude => ("CLAUDE_CONFIG_DIR", ".claude"), Agent::Codex => ("CODEX_HOME", ".codex") };
    a.dir.clone().or_else(|| env::var_os(var).map(PathBuf::from)).unwrap_or_else(|| user_home().join(name))
}
/// Claude keeps its server list inside a folder it was pointed at, and next to its usual one otherwise.
fn claude_config(a: &Account) -> PathBuf {
    if a.dir.is_some() || env::var_os("CLAUDE_CONFIG_DIR").is_some() { home(a).join(".claude.json") } else { user_home().join(".claude.json") }
}
fn codex_config(a: &Account) -> PathBuf { home(a).join("config.toml") }

/// The command each CLI starts to reach the bridge.
fn bridge_command(a: &Account) -> Vec<String> {
    let mut c = vec![env::current_exe().map_or_else(|_| "interline".into(), |p| p.to_string_lossy().into_owned())];
    if let Ok(h) = env::var("INTERLINE_HOME") { c.extend(["--home".into(), h]); }
    c.extend(["mcp".into(), "--from".into(), a.id.clone()]);
    c
}
/// True when the account's CLI has this very program as its bridge.
pub fn bridge_installed(a: &Account) -> bool {
    let want = bridge_command(a);
    match a.agent {
        Agent::Claude => fs::read_to_string(claude_config(a)).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).is_some_and(|v| {
            let s = &v["mcpServers"]["interline"];
            std::iter::once(&s["command"]).chain(s["args"].as_array().into_iter().flatten()).filter_map(Value::as_str).eq(want.iter().map(String::as_str))
        }),
        Agent::Codex => fs::read_to_string(codex_config(a)).ok().and_then(|t| t.parse::<toml_edit::DocumentMut>().ok()).is_some_and(|d| {
            let Some(s) = d.get("mcp_servers").and_then(|m| m.get("interline")) else { return false };
            let args = s.get("args").and_then(|a| a.as_array()).into_iter().flatten().filter_map(|v| v.as_str());
            s.get("command").and_then(|c| c.as_str()).into_iter().chain(args).eq(want.iter().map(String::as_str))
        }),
    }
}
/// Adds the bridge to the CLI's own settings for this account, or takes it out. Nothing else in them changes.
pub async fn set_bridge(a: &Account, on: bool) -> Result<()> {
    let line = bridge_command(a);
    match a.agent {
        Agent::Claude => {
            let run = async |args: &[&str]| { let mut c = proc::command(bin(a.agent), &HOME, &env_for(a)); c.args(args); proc::run(c, Keep::Tail(4000)).await };
            let _ = run(&["mcp", "remove", "--scope", "user", "interline"]).await?;
            if on {
                let mut args = vec!["mcp", "add", "--scope", "user", "interline", "--"];
                args.extend(line.iter().map(String::as_str));
                let d = run(&args).await?;
                if d.code != 0 { return Err(user(format!("ติดสะพานให้ Claude ไม่ได้\n{}{}", d.out, d.err))); }
            }
        }
        Agent::Codex => {
            let file = codex_config(a);
            let before = fs::read_to_string(&file).unwrap_or_default();
            let mut doc: toml_edit::DocumentMut = before.parse().map_err(|e| user(format!("{} ผิดรูปแบบ เลยไม่ได้แก้อะไร\n{e}", file.display())))?;
            if on {
                let mut t = toml_edit::Table::new();
                t["command"] = toml_edit::value(line[0].clone());
                t["args"] = toml_edit::value(line[1..].iter().map(String::as_str).collect::<toml_edit::Array>());
                t["tool_timeout_sec"] = toml_edit::value(86_400); // a helper may work for hours, and Codex gives up after a minute by default
                let servers = doc.entry("mcp_servers").or_insert_with(|| { let mut t = toml_edit::Table::new(); t.set_implicit(true); toml_edit::Item::Table(t) });
                servers.as_table_like_mut().ok_or_else(|| user("mcp_servers ใน config.toml ไม่ใช่ตาราง เลยไม่ได้แก้อะไร"))?.insert("interline", toml_edit::Item::Table(t));
            } else if let Some(s) = doc.get_mut("mcp_servers").and_then(|m| m.as_table_like_mut()) { s.remove("interline"); }
            let after = doc.to_string();
            if after == before { return Ok(()); }
            fs::create_dir_all(home(a))?;
            // Follow a link, so a settings file kept in a dotfiles repository stays there.
            let real = file.canonicalize().unwrap_or(file);
            if !before.is_empty() { fs::copy(&real, real.with_extension("toml.before-interline"))?; }
            write_atomic(&real, &after)?;
        }
    }
    if bridge_installed(a) == on { Ok(()) } else { Err(user("CLI บันทึกแล้ว แต่ยังอ่านไม่เจอสะพานในการตั้งค่า")) }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn own_accounts_never_see_keys_from_the_shell() {
        let a = Account { id: "claude-work".into(), agent: Agent::Claude, label: "Work".into(), billing: Billing::Subscription, dir: Some("/x/claude-work".into()) };
        let e = env_for(&a);
        assert!(e.contains(&("ANTHROPIC_API_KEY".into(), None)));
        assert!(e.contains(&("CLAUDE_CONFIG_DIR".into(), Some("/x/claude-work".into()))));
        assert!(!env_for(&Account { dir: None, ..a }).iter().any(|(k, _)| k == "ANTHROPIC_API_KEY"));
    }
}
