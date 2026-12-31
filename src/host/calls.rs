//! What can be called by name in a conversation: skills, the person's own commands, agents, and those of the
//! CLI's own commands that make sense here. The CLI itself lists them, for the folder the session works in.
use crate::lang::tr;
use super::line;
use crate::kit::files;
use crate::paths::HOME;
use crate::types::*;
use anyhow::Result;
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CallKind { Skill, Agent, Command }
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Call {
    pub kind: CallKind,
    pub name: String,
    pub about: String,
    /// What may come after the name.
    pub hint: String,
    /// The words that call it, in the CLI's own way.
    pub write: String,
}

/// Asking starts the CLI for a second or two. A skill made a moment ago should still show up soon.
const FRESH: Duration = Duration::from_secs(60);
type Known = HashMap<(String, PathBuf), (Instant, Vec<Call>)>;
static KNOWN: LazyLock<Mutex<Known>> = LazyLock::new(Mutex::default);

pub async fn list(a: &Account, folder: &str) -> Result<Vec<Call>> {
    let place = Path::new(folder);
    let place = if place.is_absolute() && place.is_dir() { place } else { &HOME };
    let key = (a.id.clone(), place.to_path_buf());
    if let Some((at, c)) = KNOWN.lock().unwrap().get(&key) && at.elapsed() < FRESH { return Ok(c.clone()); }
    if a.agent == Agent::Agy { super::acp::look(a, place).await?; return Ok(KNOWN.lock().unwrap().get(&key).map(|(_, c)| c.clone()).unwrap_or_default()); }
    let mut all = line::within(a, place, false, Duration::from_secs(25), async |l| Ok(match a.agent {
        Agent::Claude => claude(&l.hello),
        Agent::Codex => codex(&l.ask("skills/list", json!({ "cwds": [place], "forceReload": true })).await?["data"]),
        Agent::Agy | Agent::Assistant => return Err(crate::accounts::not_for_agy()),
    })).await?;
    if a.agent == Agent::Codex {
        // Codex knows its agents by what their files say, and is asked for one in plain words.
        let theirs = files::codex_agents(a, place).into_iter().map(|(name, about)| Call { kind: CallKind::Agent, write: format!("Use the agent {name}:"), name, about, hint: String::new() });
        all.extend(theirs);
        all.extend([("compact", tr("Shorten the conversation to make room for more work", "ย่อบทสนทนาเพื่อให้มีที่ทำงานต่อ"), ""), ("review", tr("Review the changes that are not committed", "รีวิวสิ่งที่แก้และยังไม่ได้ commit"), tr("what to look at most", "สิ่งที่อยากให้ดูเป็นพิเศษ"))].map(|(n, about, hint)| Call { kind: CallKind::Command, name: n.into(), about: about.into(), hint: hint.into(), write: format!("/{n}") }));
    }
    KNOWN.lock().unwrap().insert(key, (Instant::now(), all.clone()));
    Ok(all)
}
/// AGY tells its commands and skills by itself, whenever a session is opened in a folder.
pub fn learn(a: &Account, folder: &str, commands: &Value) {
    let all = commands.as_array().into_iter().flatten().filter_map(|c| {
        let name = Some(text(&c["name"])).filter(|n| !n.is_empty() && !ELSEWHERE.contains(&n.as_str()))?;
        // It does not say which of them are skills.
        Some(Call { kind: CallKind::Command, write: format!("/{name}"), name, about: text(&c["description"]), hint: text(&c["input"]["hint"]) })
    }).collect();
    KNOWN.lock().unwrap().insert((a.id.clone(), PathBuf::from(folder)), (Instant::now(), all));
}
fn text(v: &Value) -> String { v.as_str().unwrap_or_default().trim().to_string() }

/// Those that change what this page has its own place for, or only how the terminal looks. Typed in full they still work.
const ELSEWHERE: &[&str] = &["clear", "model", "effort", "fast", "config", "output-style", "color", "focus", "rename", "setup-claude", "import", "list-agents", "reload-plugins", "plugin-authoring", "autocompact"];
fn claude(hello: &Value) -> Vec<Call> {
    let commands = hello["commands"].as_array().into_iter().flatten().filter_map(|c| {
        let (name, own) = (text(&c["name"]), c["builtin"] != true);
        if name.is_empty() || !own && ELSEWHERE.contains(&name.as_str()) { return None; }
        let about = c["menuDescription"].as_str().map_or_else(|| text(&c["description"]), |d| d.trim().into());
        // "Ship it (user)": where it comes from, which the group says already.
        let about = about.strip_suffix(text(&c["descriptionEnding"]).as_str()).map(|s| s.trim_end().to_string()).unwrap_or(about);
        Some(Call { kind: if own { CallKind::Skill } else { CallKind::Command }, write: format!("/{name}"), name, about, hint: text(&c["argumentHint"]) })
    });
    let agents = hello["agents"].as_array().into_iter().flatten().filter_map(|a| {
        let name = Some(text(&a["name"])).filter(|n| !n.is_empty() && n != "statusline-setup")?;
        Some(Call { kind: CallKind::Agent, write: format!("@agent-{name}"), name, about: text(&a["description"]), hint: String::new() })
    });
    commands.chain(agents).collect()
}
fn codex(data: &Value) -> Vec<Call> {
    data.as_array().into_iter().flatten().flat_map(|d| d["skills"].as_array().into_iter().flatten()).filter(|s| s["enabled"] != false).map(|s| {
        let name = text(&s["name"]);
        let about = s["interface"]["shortDescription"].as_str().or(s["shortDescription"].as_str()).map_or_else(|| text(&s["description"]), String::from);
        Call { kind: CallKind::Skill, write: format!("${name}"), name, about, hint: String::new() }
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_what_each_cli_lists() {
        let c = claude(&json!({
            "commands": [{ "name": "ship", "description": "Ship it (user)", "descriptionEnding": " (user)", "argumentHint": "[env]" }, { "name": "compact", "description": "Free up context", "builtin": true }, { "name": "color", "builtin": true }],
            "agents": [{ "name": "tester", "description": "Tests things" }, { "name": "statusline-setup" }],
        }));
        assert_eq!(c.iter().map(|c| (c.kind, c.write.as_str(), c.about.as_str(), c.hint.as_str())).collect::<Vec<_>>(),
            [(CallKind::Skill, "/ship", "Ship it", "[env]"), (CallKind::Command, "/compact", "Free up context", ""), (CallKind::Agent, "@agent-tester", "Tests things", "")]);
        let x = codex(&json!([{ "skills": [{ "name": "greet", "description": "Say hi", "enabled": true }, { "name": "off", "enabled": false }] }]));
        assert_eq!(x.iter().map(|c| c.write.as_str()).collect::<Vec<_>>(), ["$greet"]);
    }
}
