//! Connectors: the MCP servers an account's sessions can use. Values that may be secret stay in the CLI's own
//! files. Only their names are ever read out of here, and only names of shell variables are ever written.
use crate::lang::tr;
use crate::say;
use super::{From, change_claude, change_codex, claude_settings, cli, codex_config, codex_table, in_list, plain, plugins};
use crate::accounts;
use crate::error::user;
use crate::host::line;
use crate::proc;
use crate::types::*;
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::fs;
use std::time::Duration;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connector {
    pub name: String,
    pub from: From,
    pub plugin: Option<String>,
    /// The address or the command, without anything that looks like a secret.
    pub at: String,
    /// Names of the variables and headers it is given.
    pub given: Vec<String>,
    pub on: bool,
    pub can_switch: bool,
    /// `ok`, `auth`, `failed` or `waiting`, once it has been checked.
    pub state: Option<&'static str>,
    pub detail: String,
    pub tools: Option<usize>,
    /// Whether it is reached over the network, and so can be signed in to.
    pub remote: bool,
}
fn text(v: &Value) -> String { v.as_str().unwrap_or_default().into() }
fn keys(v: &Value) -> Vec<String> { v.as_object().into_iter().flat_map(|o| o.keys().cloned()).collect() }

fn secret_name(s: &str) -> bool { let s = s.to_lowercase(); ["key", "token", "secret", "password", "passwd", "auth", "credential", "bearer", "header"].iter().any(|w| s.contains(w)) }
/// Long, and with letters and digits run together the way keys are.
fn secret_looking(s: &str) -> bool {
    s.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-')).any(|w| w.len() >= 20 && w.chars().filter(char::is_ascii_digit).count() >= 3 && w.chars().any(|c| c.is_ascii_alphabetic()))
}
fn hide_url(u: &str) -> String {
    let u = u.split(['?', '#']).next().unwrap_or(u);
    let (scheme, rest) = u.split_once("://").unwrap_or(("", u));
    let (host, path) = rest.split_once('/').map_or((rest, None), |(h, p)| (h, Some(p)));
    let host = host.rsplit('@').next().unwrap_or(host);
    let path = path.map(|p| p.split('/').map(|s| if secret_looking(s) { "•••" } else { s }).collect::<Vec<_>>().join("/")).filter(|p| !p.is_empty());
    format!("{}{}{host}{}", scheme, if scheme.is_empty() { "" } else { "://" }, path.map(|p| format!("/{p}")).unwrap_or_default())
}
fn hide_command(command: &str, args: &[String]) -> String {
    let mut out = vec![command.to_string()];
    let mut hide = false;
    for a in args {
        let flag = a.starts_with('-');
        out.push(if hide && !flag { "•••".into() }
            else if let Some((k, _)) = a.split_once('=').filter(|(k, v)| !a.contains("://") && (secret_name(k) || secret_looking(v)) || !k.contains("://") && secret_name(k)) { format!("{k}=•••") }
            else if a.contains("://") { hide_url(a) }
            else if secret_looking(a) && !a.contains('/') || a.contains(' ') && secret_name(a) { "•••".into() } else { a.clone() });
        hide = flag && !a.contains('=') && secret_name(a);
    }
    out.join(" ")
}
/// One entry of a CLI's own list.
fn from_config(name: &str, c: &Value, from: From) -> Connector {
    let url = text(&c["url"]);
    let args: Vec<String> = c["args"].as_array().into_iter().flatten().map(text).collect();
    let mut given = keys(&c["env"]);
    given.extend(keys(&c["headers"])); given.extend(keys(&c["http_headers"])); given.extend(keys(&c["env_http_headers"]));
    // Codex lists these as a name, or as an object with one.
    given.extend(c["env_vars"].as_array().into_iter().flatten().map(|v| if v.is_string() { text(v) } else { text(&v["name"]) }));
    given.extend(c["bearer_token_env_var"].as_str().map(String::from));
    Connector { name: name.into(), from, plugin: None, at: if url.is_empty() { hide_command(&text(&c["command"]), &args) } else { hide_url(&url) }, given, on: true, can_switch: false, state: None, detail: String::new(), tools: None, remote: !url.is_empty() }
}

fn claude_file(a: &Account) -> Value { fs::read_to_string(accounts::claude_config(a)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default() }
fn is_name(n: &str) -> bool { !n.is_empty() && n.len() <= 64 && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') }
fn origin(name: &str) -> From { if name == "interline" { From::Bridge } else { From::Own } }

pub async fn list(a: &Account) -> Result<Vec<Connector>> {
    let mut all: Vec<Connector> = vec![];
    match a.agent {
        Agent::Claude => {
            let set = claude_settings(a)?;
            let off = |n: &str| set["deniedMcpServers"].as_array().into_iter().flatten().any(|d| d["serverName"] == n);
            for (n, c) in claude_file(a)["mcpServers"].as_object().into_iter().flatten() {
                let mut c = from_config(n, c, origin(n));
                (c.on, c.can_switch) = (!off(n), c.from == From::Own && is_name(n));
                all.push(c);
            }
            for p in plugins::installed(a).await.unwrap_or_default() {
                for n in p.path.iter().flat_map(|r| plugins::servers(r)) { all.push(Connector { plugin: Some(p.id.clone()), on: p.on, ..from_config(&n, &Value::Null, From::Plugin) }); }
            }
        }
        Agent::Codex => {
            let own = codex_config(a)?;
            let v: Value = serde_json::from_str(&cli(a, &["mcp", "list", "--json"]).await?).context("codex mcp list")?;
            for s in v.as_array().into_iter().flatten() {
                let n = text(&s["name"]);
                let mine = own.get("mcp_servers").and_then(|m| m.get(&n)).is_some();
                let mut c = from_config(&n, &s["transport"], if mine { origin(&n) } else { From::Plugin });
                (c.on, c.can_switch) = (s["enabled"] != false, mine && n != "interline");
                if s["auth_status"] == "not_logged_in" && c.on { c.state = Some("auth"); }
                all.push(c);
            }
        }
        Agent::Agy | Agent::Assistant => return Err(accounts::not_for_agy()),
    }
    sort(&mut all);
    Ok(all)
}
fn sort(all: &mut [Connector]) {
    let rank = |f: From| match f { From::Bridge => 0, From::Own => 1, From::Plugin => 2, _ => 3 };
    all.sort_by_key(|c| (rank(c.from), c.name.to_lowercase()));
}

/// Starts every connector the way a session would, and says how that went.
pub async fn check(a: &Account) -> Result<Vec<Connector>> {
    let mut all = list(a).await?;
    let found = line::with(a, true, Duration::from_secs(60), async |l| match a.agent {
        Agent::Claude => loop {
            let v = l.ask("mcp_status", json!({})).await?;
            let v = v["mcpServers"].as_array().cloned().unwrap_or_default();
            if !v.iter().any(|s| s["status"] == "pending") { break Ok(v); }
            tokio::time::sleep(Duration::from_millis(400)).await;
        },
        Agent::Codex => {
            let mut v = l.ask("mcpServerStatus/list", json!({ "detail": "toolsAndAuthOnly", "limit": 100 })).await?["data"].as_array().cloned().unwrap_or_default();
            // Connectors turned on in ChatGPT. An account without them, or signed in with a key, answers with an error.
            if let Ok(apps) = l.ask("app/list", json!({ "limit": 200 })).await { v.extend(apps["data"].as_array().into_iter().flatten().filter(|x| x["isAccessible"] == true).map(|x| json!({ "app": x }))); }
            Ok(v)
        }
        Agent::Agy | Agent::Assistant => Err(accounts::not_for_agy()),
    }).await?;
    for s in &found {
        if !s["app"].is_null() {
            let x = &s["app"];
            all.push(Connector { on: x["isEnabled"] != false, state: Some("ok"), at: proc::headline(&text(&x["description"]), 160), remote: false, ..from_config(&text(&x["name"]), &Value::Null, From::Vendor) });
            continue;
        }
        let full = text(&s["name"]);
        let (state, detail, tools) = match a.agent { Agent::Claude => claude_state(s), _ => codex_state(s) };
        // Claude writes a plugin's server as plugin:<plugin>:<server>.
        let short = full.strip_prefix("plugin:").and_then(|r| r.split_once(':'));
        let known = all.iter_mut().find(|c| match short { Some((p, n)) => c.from == From::Plugin && c.name == n && c.plugin.as_deref().is_some_and(|i| i.split('@').next() == Some(p)), None => c.name == full });
        let c = match known {
            Some(c) => c,
            None => {
                let from = if short.is_some() || s["pluginId"].is_string() { From::Plugin } else { From::Vendor };
                all.push(from_config(&full, &if s["config"].is_object() { s["config"].clone() } else { json!({ "url": s["httpUrl"] }) }, from));
                all.last_mut().context("just added")?
            }
        };
        if let Some(p) = s["pluginId"].as_str() { c.plugin = Some(p.into()); }
        if c.at.is_empty() { c.at = from_config("", &s["config"], c.from).at; }
        c.remote = c.remote || s["config"]["url"].is_string();
        (c.state, c.detail, c.tools) = (Some(state), detail, tools);
    }
    sort(&mut all);
    Ok(all)
}
/// What a server complains about may repeat the address it was given.
fn why(v: &Value) -> String { proc::headline(&text(v).split(' ').map(|w| if w.contains("://") { hide_url(w) } else if secret_looking(w) && !w.contains('/') { "•••".into() } else { w.into() }).collect::<Vec<_>>().join(" "), 200) }
fn claude_state(s: &Value) -> (&'static str, String, Option<usize>) {
    match s["status"].as_str() {
        Some("connected") => ("ok", String::new(), s["tools"].as_array().map(Vec::len)),
        Some("needs-auth") => ("auth", String::new(), None),
        Some("failed") => ("failed", why(&s["error"]), None),
        _ => ("waiting", why(&s["error"]), None),
    }
}
fn codex_state(s: &Value) -> (&'static str, String, Option<usize>) {
    if s["authStatus"] == "notLoggedIn" { return ("auth", String::new(), None); }
    if s["toolsError"].is_string() { return ("failed", why(&s["toolsError"]), None); }
    ("ok", String::new(), s["tools"].as_object().map(serde_json::Map::len))
}

#[derive(Debug, Deserialize)]
pub struct New { pub name: String, /** An address, or a command line. */ pub target: String, /** Names of shell variables, never their values. */ #[serde(default)] pub vars: Vec<String> }
/// What Claude keeps for a connector. Its values are filled in from the shell each time it starts.
fn claude_entry(url: bool, words: &[String], vars: &[&str]) -> Value {
    let mut v = if url { json!({ "type": "http", "url": words[0] }) } else { json!({ "type": "stdio", "command": words[0], "args": words[1..] }) };
    if url { if let Some(n) = vars.first() { v["headers"] = json!({ "Authorization": format!("Bearer ${{{n}}}") }); } }
    else if !vars.is_empty() { v["env"] = vars.iter().map(|n| (n.to_string(), Value::from(format!("${{{n}}}")))).collect(); }
    v
}
pub async fn add(a: &Account, n: &New) -> Result<()> {
    let name = n.name.trim();
    if !is_name(name) || name.starts_with('-') { return Err(user(tr("A name can have only a-z A-Z 0-9 _ and -, and up to 64 characters", "ชื่อใช้ได้เฉพาะ a-z A-Z 0-9 _ และ - ยาวไม่เกิน 64 ตัว"))); }
    if name == "interline" { return Err(user(tr("The name interline belongs to the bridge. Pick another", "ชื่อ interline ใช้กับสะพานอยู่ ตั้งชื่ออื่น"))); }
    let target = plain(&n.target, tr("address or command", "ที่อยู่หรือคำสั่ง"))?;
    let vars: Vec<&str> = n.vars.iter().map(|v| v.trim()).filter(|v| !v.is_empty()).collect();
    if let Some(v) = vars.iter().find(|v| !accounts::is_name(v)) { return Err(user(if v.contains('=') || secret_looking(v) { tr("Enter only the name of the variable, not its value", "ใส่แค่ชื่อตัวแปร ไม่ต้องใส่ค่า").to_string() } else { say!("\"{v}\" is not the name of a variable", "\"{v}\" ไม่ใช่ชื่อตัวแปร") })); }
    let url = target.starts_with("https://") || target.starts_with("http://");
    if url && vars.len() > 1 { return Err(user(tr("With a URL there can be only one variable for the token", "แบบ URL ใส่ตัวแปรที่เก็บ token ได้ตัวเดียว"))); }
    let words = if url { vec![target.to_string()] } else { shell_words::split(target).map_err(|_| user(tr("The quotes in the command do not pair up", "เครื่องหมายคำพูดในคำสั่งไม่ครบคู่")))? };
    if list(a).await?.iter().any(|c| c.name == name && c.from == From::Own) { return Err(user(say!("{} already has a connector named {name}", "{} มี connector ชื่อ {name} อยู่แล้ว", a.label))); }
    match a.agent {
        Agent::Claude => cli(a, &["mcp", "add-json", "--scope", "user", name, &claude_entry(url, &words, &vars).to_string()]).await.map(|_| ()),
        Agent::Codex => change_codex(a, |d| {
            let list = |l: &[&str]| toml_edit::value(l.iter().copied().collect::<toml_edit::Array>());
            let t = codex_table(d, "mcp_servers", name)?;
            if url { t.insert("url", toml_edit::value(target)); if let Some(v) = vars.first() { t.insert("bearer_token_env_var", toml_edit::value(*v)); } }
            else {
                t.insert("command", toml_edit::value(words[0].as_str()));
                t.insert("args", list(&words[1..].iter().map(String::as_str).collect::<Vec<_>>()));
                if !vars.is_empty() { t.insert("env_vars", list(&vars)); }
            }
            Ok(())
        }),
        Agent::Agy | Agent::Assistant => Err(accounts::not_for_agy()),
    }
}
async fn own(a: &Account, name: &str) -> Result<Connector> {
    list(a).await?.into_iter().find(|c| c.name == name && c.from == From::Own).ok_or_else(|| user(say!("There is no connector \"{name}\" that can be changed here", "ไม่พบ connector \"{name}\" ที่เปลี่ยนจากที่นี่ได้")))
}
pub async fn switch(a: &Account, name: &str, on: bool) -> Result<()> {
    if !own(a, name).await?.can_switch { return Err(user(tr("This name has characters that cannot be switched off here", "ชื่อนี้มีตัวอักษรที่ปิดจากที่นี่ไม่ได้"))); }
    match a.agent {
        Agent::Claude => change_claude(a, |v| in_list(v, &["deniedMcpServers"], json!({ "serverName": name }), !on, |x| x["serverName"] == name)),
        Agent::Codex => change_codex(a, |d| { let t = codex_table(d, "mcp_servers", name)?; if on { t.remove("enabled"); } else { t.insert("enabled", toml_edit::value(false)); } Ok(()) }),
        Agent::Agy | Agent::Assistant => Err(accounts::not_for_agy()),
    }
}
pub async fn remove(a: &Account, name: &str) -> Result<()> {
    own(a, name).await?;
    let name = plain(name, tr("name", "ชื่อ"))?;
    match a.agent {
        Agent::Claude => { cli(a, &["mcp", "remove", "--scope", "user", name]).await?; change_claude(a, |v| in_list(v, &["deniedMcpServers"], Value::Null, false, |x| x["serverName"] == name)) }
        Agent::Codex => cli(a, &["mcp", "remove", name]).await.map(|_| ()),
        Agent::Agy | Agent::Assistant => Err(accounts::not_for_agy()),
    }
}

/// Shell variables that this account's connectors take their values from.
pub fn variables(a: &Account) -> BTreeSet<String> {
    let mut found = BTreeSet::new();
    match a.agent {
        Agent::Agy | Agent::Assistant => {}
        Agent::Claude => in_text(&claude_file(a)["mcpServers"].to_string(), &mut found),
        Agent::Codex => if let Ok(d) = codex_config(a) {
            for (_, s) in d.get("mcp_servers").and_then(|m| m.as_table_like()).into_iter().flat_map(|t| t.iter()) {
                let texts = |k: &str| s.get(k).into_iter().flat_map(|v| v.as_array().into_iter().flatten().filter_map(|v| v.as_str()).chain(v.as_str())).map(String::from).collect::<Vec<_>>();
                found.extend(texts("env_vars")); found.extend(texts("bearer_token_env_var"));
                found.extend(s.get("env_http_headers").and_then(|t| t.as_table_like()).into_iter().flat_map(|t| t.iter()).filter_map(|(_, v)| v.as_str().map(String::from)));
            }
        },
    }
    found.retain(|n| accounts::is_name(n));
    found
}
/// Every `${NAME}` and `${NAME:-default}`.
fn in_text(s: &str, found: &mut BTreeSet<String>) {
    for p in s.split("${").skip(1) { if let Some((n, _)) = p.split_once('}') { found.insert(n.split(":-").next().unwrap_or(n).into()); } }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keeps_secrets_to_itself() {
        let hide = |l: &str| { let w = shell_words::split(l).unwrap(); hide_command(&w[0], &w[1..]) };
        assert_eq!(hide("npx -y @modelcontextprotocol/server-filesystem /Users/me/code"), "npx -y @modelcontextprotocol/server-filesystem /Users/me/code");
        assert_eq!(hide("npx -y srv --api-key abc --port 3"), "npx -y srv --api-key ••• --port 3");
        assert_eq!(hide("srv --token=abc API_KEY=abc postgres://me:pw@db.local/app?x=1"), "srv --token=••• API_KEY=••• postgres://db.local/app");
        assert_eq!(hide("srv sk1234567890abcdefghij --header 'Authorization: Bearer abc'"), "srv ••• --header •••");
        assert_eq!(hide_url("https://mcp.zapier.com/api/mcp/s/NzYyMDk0YTItMzM5OC00/mcp?key=1"), "https://mcp.zapier.com/api/mcp/s/•••/mcp");
        assert_eq!(hide_url("https://mcp.sentry.dev/mcp"), "https://mcp.sentry.dev/mcp");
        let c = serde_json::to_string(&from_config("x", &json!({ "command": "srv", "env": { "A_KEY": "hush" } }), From::Own)).unwrap();
        assert!(c.contains("A_KEY") && !c.contains("hush"));
        assert!(!why(&"failed https://a.b/c?token=hush: no".into()).contains("hush"));
    }
    #[test]
    fn writes_only_names_of_variables() {
        assert_eq!(claude_entry(true, &["https://a.b".into()], &["T"]), json!({ "type": "http", "url": "https://a.b", "headers": { "Authorization": "Bearer ${T}" } }));
        let v = claude_entry(false, &["npx".into(), "x".into()], &["A", "B"]);
        assert_eq!(v["env"], json!({ "A": "${A}", "B": "${B}" }));
        let mut f = BTreeSet::new();
        in_text(&format!("{v} ${{C:-x}} $D"), &mut f);
        assert_eq!(f.into_iter().collect::<Vec<_>>(), ["A", "B", "C"]);
    }
}
