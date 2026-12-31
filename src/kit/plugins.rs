//! Plugins and the marketplaces they come from, through each CLI's own commands.
use crate::lang::tr;
use crate::say;
use super::{change_codex, cli, codex_config, codex_table, plain};
use crate::accounts::home;
use crate::error::user;
use crate::host::line;
use crate::types::*;
use anyhow::{Context, Result};
use serde::Serialize;
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// What a plugin brings, so that it can be seen before anyone relies on it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Parts { pub skills: usize, pub agents: usize, pub commands: usize, pub hooks: bool, pub connectors: usize }

#[derive(Debug, Clone, Serialize)]
pub struct Plugin {
    /// `name@marketplace`.
    pub id: String,
    pub name: String,
    pub about: String,
    pub version: String,
    /// Where its files come from.
    pub source: String,
    pub installed: bool,
    pub on: bool,
    /// Installed for one project only, so it is not this account's to change.
    pub project: bool,
    pub path: Option<PathBuf>,
    pub parts: Option<Parts>,
}
#[derive(Debug, Serialize)]
pub struct Market { pub name: String, pub source: String, /** False for one that comes with the CLI. */ pub own: bool }
#[derive(Debug, Serialize)]
pub struct Shop { pub plugins: Vec<Plugin>, pub markets: Vec<Market>, /** Marketplaces that could not be read. */ pub problems: Vec<String> }

fn text(v: &Value) -> String { v.as_str().unwrap_or_default().trim().to_string() }
fn first(all: &[&Value]) -> String { all.iter().map(|v| text(v)).find(|s| !s.is_empty()).unwrap_or_default() }
fn json_in(p: &Path) -> Option<Value> { serde_json::from_str(&fs::read_to_string(p).ok()?).ok() }
fn manifest(root: &Path) -> Value { [".claude-plugin", ".codex-plugin"].iter().find_map(|d| json_in(&root.join(d).join("plugin.json"))).unwrap_or_default() }
/// The servers a plugin brings, by name.
pub fn servers(root: &Path) -> Vec<String> {
    let in_file = |v: &Value| v["mcpServers"].as_object().or(v.as_object()).map(|o| o.keys().cloned().collect::<Vec<_>>()).unwrap_or_default();
    match &manifest(root)["mcpServers"] {
        Value::Object(o) => o.keys().cloned().collect(),
        Value::String(f) => json_in(&root.join(f)).map(|v| in_file(&v)).unwrap_or_default(),
        _ => json_in(&root.join(".mcp.json")).map(|v| in_file(&v)).unwrap_or_default(),
    }
}
fn parts(root: &Path) -> Parts {
    let count = |dir: &str, f: &dyn Fn(&Path) -> bool| fs::read_dir(root.join(dir)).into_iter().flatten().flatten().filter(|d| f(&d.path())).count();
    let md = |p: &Path| p.extension().is_some_and(|e| e == "md");
    Parts { skills: count("skills", &|p| p.join("SKILL.md").is_file()), agents: count("agents", &md), commands: count("commands", &md), hooks: root.join("hooks/hooks.json").is_file() || !manifest(root)["hooks"].is_null(), connectors: servers(root).len() }
}
/// Either CLI says where a plugin comes from in several shapes.
fn origin(s: &Value) -> String {
    let at = first(&[s, &s["url"], &s["repo"], &s["package"], &s["path"]]);
    let short = at.trim_start_matches("https://").trim_end_matches(".git").to_string();
    match s["path"].as_str() { Some(p) if p != at => format!("{short}/{}", p.trim_start_matches("./")), _ => short }
}

pub async fn installed(a: &Account) -> Result<Vec<Plugin>> {
    match a.agent {
        Agent::Claude => Ok(claude(&serde_json::from_str(&cli(a, &["plugin", "list", "--json"]).await?).context("claude plugin list")?)),
        Agent::Codex => Ok(shop(a).await?.plugins.into_iter().filter(|p| p.installed).collect()),
        Agent::Agy | Agent::Assistant => Err(crate::accounts::not_for_agy()),
    }
}
fn claude(v: &Value) -> Vec<Plugin> {
    let list = v["installed"].as_array().or(v.as_array());
    let mut all: Vec<Plugin> = vec![];
    for p in list.into_iter().flatten() {
        let id = text(&p["id"]);
        // Parts of Claude Code itself, which it lists among the plugins.
        if id.ends_with("@builtin") { continue; }
        let path = Some(first(&[&p["readFromFolder"], &p["installPath"]])).filter(|s| !s.is_empty()).map(PathBuf::from);
        let m = path.as_deref().map(manifest).unwrap_or_default();
        all.push(Plugin {
            name: first(&[&m["displayName"], &m["name"], &id.split('@').next().unwrap_or(&id).into()]), about: text(&m["description"]), version: text(&p["version"]).replace("unknown", ""), source: first(&[&m["repository"], &m["homepage"], &m["repository"]["url"]]),
            installed: true, on: p["enabled"] != false, project: !["user", ""].contains(&text(&p["scope"]).as_str()), parts: path.as_deref().map(parts), path, id,
        });
    }
    for p in v["available"].as_array().into_iter().flatten() {
        let id = text(&p["pluginId"]);
        if all.iter().any(|x| x.id == id) { continue; }
        all.push(Plugin { name: text(&p["name"]), about: text(&p["description"]), version: text(&p["version"]), source: origin(&p["source"]), installed: false, on: false, project: false, path: None, parts: None, id });
    }
    all
}
fn codex(v: &Value, home: &Path) -> Vec<Plugin> {
    let mut all = vec![];
    for m in v["marketplaces"].as_array().into_iter().flatten() {
        for p in m["plugins"].as_array().into_iter().flatten() {
            if p["installPolicy"] == "NOT_AVAILABLE" || p["availability"] == "DISABLED_BY_ADMIN" { continue; }
            let (id, installed) = (text(&p["id"]), p["installed"] == true);
            let cache = home.join("plugins/cache").join(text(&m["name"])).join(text(&p["name"]));
            // One folder for each version. The one in use is named, or is the newest.
            let path = installed.then(|| Some(cache.join(first(&[&p["localVersion"], &p["version"]]))).filter(|d| *d != cache && d.is_dir())
                .or_else(|| fs::read_dir(&cache).ok()?.flatten().filter(|d| d.path().is_dir()).max_by_key(|d| d.metadata().and_then(|m| m.modified()).ok()).map(|d| d.path()))).flatten();
            let man = path.as_deref().map(manifest).unwrap_or_default();
            all.push(Plugin {
                name: first(&[&p["interface"]["displayName"], &p["name"]]), about: first(&[&p["interface"]["shortDescription"], &p["interface"]["longDescription"], &man["description"]]), version: first(&[&p["localVersion"], &p["version"]]),
                source: if p["source"]["type"] == "remote" { first(&[&m["interface"]["displayName"], &m["name"]]) } else { origin(&p["source"]) }, installed, on: installed && p["enabled"] == true, project: false, parts: path.as_deref().map(parts), path, id,
            });
        }
    }
    all
}

pub async fn shop(a: &Account) -> Result<Shop> {
    let (mut plugins, markets, problems) = match a.agent {
        Agent::Agy | Agent::Assistant => return Err(crate::accounts::not_for_agy()),
        Agent::Claude => {
            let (p, m) = tokio::join!(cli(a, &["plugin", "list", "--available", "--json"]), cli(a, &["plugin", "marketplace", "list", "--json"]));
            let m: Value = serde_json::from_str(&m?).context("claude plugin marketplace list")?;
            let own = super::claude_settings(a)?;
            let markets = m.as_array().into_iter().flatten().map(|m| { let name = text(&m["name"]); Market { source: first(&[&m["repo"], &m["url"], &m["path"], &m["source"]]), own: own["extraKnownMarketplaces"].get(&name).is_some(), name } }).collect();
            (claude(&serde_json::from_str(&p?).context("claude plugin list")?), markets, vec![])
        }
        Agent::Codex => {
            let v = line::with(a, false, Duration::from_secs(40), async |l| l.ask("plugin/list", json!({})).await).await?;
            let d = codex_config(a)?;
            let mine = |n: &str| d.get("marketplaces").and_then(|m| m.get(n)).map(|m| m.get("source").and_then(|s| s.as_str()).unwrap_or_default().to_string());
            let mut markets: Vec<Market> = v["marketplaces"].as_array().into_iter().flatten().map(|m| { let name = text(&m["name"]); let own = mine(&name); Market { own: own.is_some(), source: own.unwrap_or_else(|| first(&[&m["interface"]["displayName"], &m["name"]])), name } }).collect();
            // One that could not be read is not in the answer, and still has to be removable.
            for (n, _) in d.get("marketplaces").and_then(|m| m.as_table_like()).into_iter().flat_map(|t| t.iter()) { if !markets.iter().any(|m| m.name == n) { markets.push(Market { name: n.into(), source: mine(n).unwrap_or_default(), own: true }); } }
            let problems = v["marketplaceLoadErrors"].as_array().into_iter().flatten().map(|e| format!("{}: {}", text(&e["marketplacePath"]), text(&e["message"]))).collect();
            (codex(&v, &home(a)), markets, problems)
        }
    };
    plugins.sort_by_key(|p| (!p.installed, p.name.to_lowercase()));
    Ok(Shop { plugins, markets, problems })
}

#[derive(Debug, Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Do { Install, On, Off, Update, Remove }
pub async fn act(a: &Account, id: &str, what: Do) -> Result<()> {
    let id = plain(id, tr("plugin name", "ชื่อปลั๊กอิน"))?;
    let args: &[&str] = match (a.agent, what) {
        (Agent::Agy | Agent::Assistant, _) => return Err(crate::accounts::not_for_agy()),
        // Without -y: a plugin whose marketplace has a command run first is turned down here, and left to the person.
        (Agent::Claude, Do::Install) => &["plugin", "install", id, "--scope", "user", "--json"],
        (Agent::Claude, Do::On) => &["plugin", "enable", id, "--scope", "user"],
        (Agent::Claude, Do::Off) => &["plugin", "disable", id, "--scope", "user"],
        (Agent::Claude, Do::Update) => &["plugin", "update", id, "--scope", "user"],
        (Agent::Claude, Do::Remove) => &["plugin", "uninstall", id, "--scope", "user", "--json"],
        (Agent::Codex, Do::Install | Do::Update) => &["plugin", "add", id],
        (Agent::Codex, Do::Remove) => &["plugin", "remove", id],
        (Agent::Codex, Do::On | Do::Off) => return change_codex(a, |d| {
            if d.get("plugins").and_then(|p| p.get(id)).is_none() { return Err(user(say!("{id} is not installed", "{id} ยังไม่ได้ติดตั้ง"))); }
            codex_table(d, "plugins", id)?.insert("enabled", toml_edit::value(matches!(what, Do::On)));
            Ok(())
        }),
    };
    cli(a, args).await.map(|_| ())
}

#[derive(Debug, Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DoMarket { Add, Update, Remove }
/// `name` is a source when adding, and otherwise a marketplace's name.
pub async fn market(a: &Account, name: &str, what: DoMarket) -> Result<()> {
    let name = plain(name, tr("plugin source", "แหล่งปลั๊กอิน"))?;
    let home = crate::paths::user_home();
    let full = name.strip_prefix("~/").map(|r| home.join(r).to_string_lossy().into_owned());
    let args: [&str; 4] = match (a.agent, what) {
        (Agent::Agy | Agent::Assistant, _) => return Err(crate::accounts::not_for_agy()),
        (_, DoMarket::Add) => ["plugin", "marketplace", "add", full.as_deref().unwrap_or(name)],
        (Agent::Claude, DoMarket::Update) => ["plugin", "marketplace", "update", name],
        (Agent::Codex, DoMarket::Update) => ["plugin", "marketplace", "upgrade", name],
        (_, DoMarket::Remove) => ["plugin", "marketplace", "remove", name],
    };
    cli(a, &args).await.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn says_where_a_plugin_comes_from() {
        assert_eq!(origin(&"./hello".into()), "./hello");
        assert_eq!(origin(&json!({ "source": "url", "url": "https://github.com/obra/superpowers.git", "sha": "5" })), "github.com/obra/superpowers");
        assert_eq!(origin(&json!({ "source": "git-subdir", "url": "https://github.com/a/b", "path": "plugins/c" })), "github.com/a/b/plugins/c");
        assert_eq!(origin(&json!({ "type": "local", "path": "/x/y" })), "/x/y");
        assert_eq!(origin(&json!({ "type": "npm", "package": "@a/b" })), "@a/b");
    }
}
