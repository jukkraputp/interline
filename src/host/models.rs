//! The models an account can use, as its own CLI lists them. Nothing is kept here that could go out of date.
use crate::lang::tr;
use crate::say;
use crate::error::user;
use super::line;
use crate::agents::acp::choices;
use crate::types::*;
use anyhow::Result;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

/// Asking starts the CLI for a second or two, so an answer is used again for a while.
const FRESH: Duration = Duration::from_secs(900);
type Known = HashMap<String, (Instant, Vec<Model>)>;
static KNOWN: LazyLock<Mutex<Known>> = LazyLock::new(Mutex::default);

/// After an account signs in another way it may have other models.
pub fn forget(account: &str) { KNOWN.lock().unwrap().remove(account); if account == Agent::Agy.id() { *AGY.lock().unwrap() = Heard::default(); } }

pub async fn list(a: &Account) -> Result<Vec<Model>> {
    if a.agent == Agent::Agy { return agy(a).await; }
    if let Some(p) = &a.api {
        let k = crate::assistant::key(a).await;
        return Ok(crate::assistant::models(&p.url, k.as_deref()).await?.unwrap_or_default().into_iter().map(|m| Model { about: String::new(), full: m.clone(), name: m.clone(), id: m, efforts: vec![], effort: None }).collect());
    }
    if let Some(l) = &a.local { return crate::local::list(l).await; }
    if let Some((at, m)) = KNOWN.lock().unwrap().get(&a.id) && at.elapsed() < FRESH { return Ok(m.clone()); }
    let found = ask(a).await?;
    if found.is_empty() { return Err(user(say!("{} did not say which models it has", "{} ไม่ได้บอกว่ามีโมเดลอะไรบ้าง", a.agent.name()))); }
    KNOWN.lock().unwrap().insert(a.id.clone(), (Instant::now(), found.clone()));
    Ok(found)
}
async fn ask(a: &Account) -> Result<Vec<Model>> {
    line::with(a, false, Duration::from_secs(20), async |l| Ok(match a.agent {
        Agent::Claude => claude(&l.hello["models"]),
        Agent::Codex => codex(&l.ask("model/list", json!({ "limit": 100 })).await?["data"]),
        Agent::Agy | Agent::Assistant => return Err(crate::accounts::not_for_agy()),
    })).await
}
/// AGY tells the levels of a model only once it is on it, so they are remembered as they come by.
#[derive(Default)]
struct Heard { at: Option<Instant>, models: Vec<Model> }
static AGY: LazyLock<Mutex<Heard>> = LazyLock::new(Mutex::default);
/// Takes note of what a session says it can be set to.
pub fn learn(options: &Value) {
    let find = |k: &str| options.as_array().into_iter().flatten().find(|o| o["category"] == k || o["id"] == k);
    let Some(o) = find("model") else { return };
    let mut h = AGY.lock().unwrap();
    let before = std::mem::take(&mut h.models);
    h.models = choices(o).into_iter().filter(|c| c["value"].is_string()).map(|c| {
        let id = text(&c["value"]);
        let known = before.iter().find(|m| m.id == id);
        Model { full: id.clone(), name: c["name"].as_str().map_or_else(|| id.clone(), String::from), about: text(&c["description"]).trim_end_matches('.').into(), effort: known.and_then(|m| m.effort.clone()), efforts: known.map(|m| m.efforts.clone()).unwrap_or_default(), id }
    }).collect();
    if let Some(m) = h.models.iter_mut().find(|m| o["currentValue"] == m.id.as_str()) {
        let t = find("thought_level");
        m.efforts = t.map(choices).unwrap_or_default().into_iter().filter_map(|c| Some(Effort { id: c["value"].as_str()?.into(), about: text(&c["description"]) })).collect();
        if m.effort.is_none() { m.effort = t.and_then(|t| t["currentValue"].as_str()).map(String::from); }
    }
    h.at = Some(Instant::now());
}
async fn agy(a: &Account) -> Result<Vec<Model>> {
    let known = || { let h = AGY.lock().unwrap(); h.at.filter(|at| at.elapsed() < FRESH).map(|_| h.models.clone()) };
    if let Some(m) = known().filter(|m| !m.is_empty()) { return Ok(m); }
    super::acp::look(a, &crate::paths::HOME).await?;
    known().filter(|m| !m.is_empty()).ok_or_else(|| user(tr("AGY did not say which models it has", "AGY ไม่ได้บอกว่ามีโมเดลอะไรบ้าง")))
}
fn text(v: &Value) -> String { v.as_str().unwrap_or_default().to_string() }
fn claude(all: &Value) -> Vec<Model> {
    // "default" is Claude Code's advice, not what this person has set, and it is one of the others.
    all.as_array().into_iter().flatten().filter(|m| m["value"] != "default" && m["value"].is_string()).map(|m| {
        let (name, about) = (text(&m["displayName"]), text(&m["description"]));
        // The description begins with the full name: "Opus 5.6 · For complex work · $4/$20 per Mtok".
        let mut parts: Vec<&str> = about.split(" · ").collect();
        let long = if parts.len() > 1 && parts[0].starts_with(&name) { parts.remove(0).to_string() } else { name };
        Model { id: text(&m["value"]), full: text(&m["resolvedModel"]), name: long, about: parts.join(", "), effort: None, efforts: m["supportedEffortLevels"].as_array().into_iter().flatten().filter_map(Value::as_str).map(|e| Effort { id: e.into(), about: String::new() }).collect() }
    }).collect()
}
fn codex(all: &Value) -> Vec<Model> {
    all.as_array().into_iter().flatten().filter(|m| m["hidden"] != true && m["model"].is_string()).map(|m| Model { id: text(&m["model"]), full: text(&m["model"]), name: text(&m["displayName"]), about: text(&m["description"]).trim_end_matches('.').into(),
        effort: m["defaultReasoningEffort"].as_str().map(String::from),
        efforts: m["supportedReasoningEfforts"].as_array().into_iter().flatten().filter_map(|e| Some(Effort { id: e["reasoningEffort"].as_str()?.into(), about: text(&e["description"]) })).collect() }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_what_claude_code_lists() {
        let m = claude(&json!([{ "value": "default", "displayName": "Default" }, { "value": "opus", "resolvedModel": "claude-opus-5-6", "displayName": "Opus", "description": "Opus 5.6 · For complex work · $4/$20 per Mtok" }, { "value": "my-model", "displayName": "my-model", "description": "Custom model" }]));
        assert_eq!(m.iter().map(|m| (m.id.as_str(), m.name.as_str(), m.about.as_str())).collect::<Vec<_>>(), [("opus", "Opus 5.6", "For complex work, $4/$20 per Mtok"), ("my-model", "my-model", "Custom model")]);
        assert!(m[1].efforts.is_empty());
    }
    #[test]
    fn reads_how_hard_a_model_can_think() {
        let c = claude(&json!([{ "value": "opus", "supportedEffortLevels": ["low", "max"] }]));
        assert_eq!(c[0].efforts.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), ["low", "max"]);
        let x = codex(&json!([{ "model": "m", "defaultReasoningEffort": "low", "supportedReasoningEfforts": [{ "reasoningEffort": "ultra", "description": "All of it" }] }]));
        assert_eq!((x[0].effort.as_deref(), &x[0].efforts[0]), (Some("low"), &Effort { id: "ultra".into(), about: "All of it".into() }));
    }
}
