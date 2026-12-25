//! Models that run on the person's own computer or network. Both CLIs can talk to such a server directly, so it is an
//! account like any other: Claude Code or Codex does the work, and only the model behind it is another.
use crate::lang::tr;
use crate::say;
use crate::error::user;
use crate::paths::{HOME, write_atomic};
use crate::proc::{self, Keep};
use crate::types::*;
use anyhow::Result;
use serde::Serialize;
use serde_json::Value;
use std::path::Path;

/// Where the usual servers listen.
const USUAL: [(&str, &str); 4] = [("Ollama", "http://127.0.0.1:11434"), ("LM Studio", "http://127.0.0.1:1234"), ("Docker Model Runner", "http://127.0.0.1:12434"), ("llama.cpp", "http://127.0.0.1:8080")];
/// What both servers' makers advise for coding, at the least.
pub const CONTEXT: u64 = 64_000;
/// The name of the server in Codex's own settings.
const PROVIDER: &str = "interline-local";

#[derive(Debug, Serialize)]
pub struct Server { pub name: String, pub url: String, pub models: Vec<String> }

/// The address without what the CLIs add to it themselves.
pub fn address(url: &str) -> Result<String> {
    let u = url.trim().trim_end_matches('/');
    let u = u.strip_suffix("/v1").unwrap_or(u).trim_end_matches('/');
    let u = if u.contains("://") { u.to_string() } else { format!("http://{u}") };
    let host = u.strip_prefix("http://").or_else(|| u.strip_prefix("https://")).unwrap_or_default();
    // A name or password in it would be kept in a file, and shown.
    if host.is_empty() || host.starts_with([':', '/']) || host.ends_with(':') || u.chars().any(|c| c.is_whitespace() || c.is_control() || "\"'\\@?#".contains(c)) { return Err(user(tr("The address is not right. Write it like http://127.0.0.1:11434", "ที่อยู่ไม่ถูกต้อง ใส่แบบ http://127.0.0.1:11434"))); }
    Ok(u)
}
/// The models that a server has ready, or why it does not say.
pub async fn models(url: &str) -> Result<Vec<String>> {
    let mut c = proc::command("curl", &HOME, &vec![]);
    c.args(["-fsS", "--noproxy", "*", "--connect-timeout", "2", "-m", "6", "--proto", "=http,https", &format!("{url}/v1/models")]);
    let d = proc::run(c, Keep::Head(2_000_000)).await?;
    if d.code != 0 { return Err(user(say!("Could not reach {url}. Start the model server first, such as Ollama or LM Studio", "ต่อ {url} ไม่ได้ เปิด server ของโมเดลก่อน เช่น Ollama หรือ LM Studio"))); }
    let v: Value = serde_json::from_str(&d.out).map_err(|_| user(say!("{url} did not answer with a list of models", "{url} ตอบมาไม่ใช่รายการโมเดล")))?;
    // Those only turn text into numbers.
    Ok(v["data"].as_array().into_iter().flatten().filter_map(|m| m["id"].as_str()).filter(|m| !m.to_lowercase().contains("embed")).map(String::from).collect())
}
/// Servers that answer on this computer now.
pub async fn found() -> Vec<Server> {
    let ask = |(name, url): (&'static str, &'static str)| async move { models(url).await.ok().map(|models| Server { name: name.into(), url: url.into(), models }) };
    let [a, b, c, d] = USUAL.map(ask);
    let (a, b, c, d) = tokio::join!(a, b, c, d);
    [a, b, c, d].into_iter().flatten().collect()
}
/// What stops an account from being used now.
pub async fn trouble(a: &Account) -> Option<String> {
    let l = a.local.as_ref()?;
    match models(&l.url).await {
        Err(e) => Some(format!("{e:#}")),
        Ok(all) if !all.contains(&l.model) => Some(say!("The model {} is no longer at {}. Pick another", "ไม่พบโมเดล {} ที่ {} แล้ว เลือกโมเดลใหม่", l.model, l.url)),
        Ok(_) => None,
    }
}
/// Points Claude Code at the server. It has names for models of three sizes, and asks a small one for things on the side: here all are the same.
pub fn env(l: &Local) -> Vec<(String, Option<String>)> {
    let mut e: Vec<(String, Option<String>)> = ["ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_DEFAULT_FABLE_MODEL", "CLAUDE_CODE_SUBAGENT_MODEL"].iter().map(|k| (k.to_string(), Some(l.model.clone()))).collect();
    // Without the first it takes the window to be far larger than it is, and the second is room it keeps free for an answer.
    let window = l.context.unwrap_or(CONTEXT);
    let (window, answer) = (window.to_string(), (window / 8).min(32_000).to_string());
    // The token is asked for but not looked at. Nothing about the session goes to Anthropic.
    for (k, v) in [("ANTHROPIC_BASE_URL", l.url.as_str()), ("ANTHROPIC_AUTH_TOKEN", "local"), ("CLAUDE_CODE_ATTRIBUTION_HEADER", "0"), ("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1"), ("CLAUDE_CODE_MAX_CONTEXT_TOKENS", &window), ("CLAUDE_CODE_MAX_OUTPUT_TOKENS", &answer)] { e.push((k.into(), Some(v.into()))); }
    e
}
/// Points Codex at the server, in the settings of this account's own folder. What else is in them stays.
pub fn write(dir: &Path, l: &Local) -> Result<()> {
    use toml_edit::{DocumentMut, Item, Table, value};
    let f = dir.join("config.toml");
    let mut d: DocumentMut = std::fs::read_to_string(&f).unwrap_or_default().parse().map_err(|_| user(tr("config.toml of this account is not written correctly", "config.toml ของบัญชีนี้ผิดรูปแบบ")))?;
    d["cli_auth_credentials_store"] = value("file");
    d["model_provider"] = value(PROVIDER);
    d["model"] = value(&l.model);
    d["model_context_window"] = value(i64::try_from(l.context.unwrap_or(CONTEXT)).unwrap_or(64_000));
    d["web_search"] = value("disabled");
    let mut p = Table::new();
    p["name"] = value("Local");
    p["base_url"] = value(format!("{}/v1", l.url));
    p["wire_api"] = value("responses");
    let all = d.entry("model_providers").or_insert_with(|| { let mut t = Table::new(); t.set_implicit(true); Item::Table(t) });
    all.as_table_like_mut().ok_or_else(|| user(tr("model_providers in config.toml is not a table", "model_providers ใน config.toml ไม่ใช่ตาราง")))?.insert(PROVIDER, Item::Table(p));
    write_atomic(&f, &d.to_string())
}
/// The menu of models. How hard they think is not something a server says.
pub async fn list(l: &Local) -> Result<Vec<Model>> {
    Ok(models(&l.url).await?.into_iter().map(|m| Model { about: if m == l.model { tr("This account's main model", "โมเดลหลักของบัญชีนี้").into() } else { String::new() }, full: m.clone(), name: m.clone(), id: m, efforts: vec![], effort: None }).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn takes_an_address_the_way_people_have_it() {
        for u in ["127.0.0.1:11434", "http://127.0.0.1:11434/", "http://127.0.0.1:11434/v1", " http://127.0.0.1:11434/v1/ "] { assert_eq!(address(u).unwrap(), "http://127.0.0.1:11434"); }
        for u in ["", "file:///etc/passwd", "http://", "http://a b", "http://me:pw@host"] { assert!(address(u).is_err(), "{u}"); }
    }
    #[test]
    fn sets_codex_up_and_leaves_the_rest() {
        let dir = std::env::temp_dir().join(format!("interline-local-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("config.toml"), "personality = \"calm\"\n\n[mcp_servers.interline]\ncommand = \"x\"\n").unwrap();
        for m in ["one", "two"] { write(&dir, &Local { url: "http://h:1".into(), model: m.into(), context: Some(32_000) }).unwrap(); }
        let t = std::fs::read_to_string(dir.join("config.toml")).unwrap();
        let v: toml_edit::DocumentMut = t.parse().unwrap();
        assert_eq!((v["model"].as_str(), v["model_context_window"].as_integer(), v["model_providers"][PROVIDER]["base_url"].as_str()), (Some("two"), Some(32_000), Some("http://h:1/v1")));
        assert_eq!((v["personality"].as_str(), v["mcp_servers"]["interline"]["command"].as_str()), (Some("calm"), Some("x")));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
