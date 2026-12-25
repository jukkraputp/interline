//! Whose quota work in a folder used last, so that a session there starts on the same accounts.
use crate::say;
use crate::paths::{at, write_atomic};
use crate::types::Agent;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::{LazyLock, Mutex};

const KEPT: usize = 200;
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Habit {
    pub accounts: BTreeMap<Agent, String>,
    /// The accounts it may call helpers on. None leaves that to the settings.
    #[serde(default)] pub helpers: Option<Vec<String>>,
    #[serde(default)] pub at: u64,
}
type All = BTreeMap<String, Habit>;
static ALL: LazyLock<Mutex<All>> = LazyLock::new(|| Mutex::new(std::fs::read_to_string(at("folders.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()));

pub fn all() -> All { ALL.lock().unwrap().clone() }
pub fn note(folder: &str, agent: Agent, account: &str, helpers: &Option<Vec<String>>) {
    let mut all = ALL.lock().unwrap();
    learn(&mut all, folder, agent, account, helpers, crate::bridge::now());
    if let Err(e) = serde_json::to_string(&*all).map_err(Into::into).and_then(|t| write_atomic(&at("folders.json"), &t)) { eprintln!("{}", say!("Could not remember the accounts of a folder: {e}", "จำบัญชีของโฟลเดอร์ไม่ได้: {e}")); }
}
fn learn(all: &mut All, folder: &str, agent: Agent, account: &str, helpers: &Option<Vec<String>>, now: u64) {
    let h = all.entry(folder.into()).or_default();
    h.accounts.insert(agent, account.into());
    (h.helpers, h.at) = (helpers.clone(), now);
    while all.len() > KEPT { let Some(old) = all.iter().min_by_key(|(_, h)| h.at).map(|(k, _)| k.clone()) else { break }; all.remove(&old); }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keeps_one_account_for_each_cli_and_the_latest_folders() {
        let mut all = All::new();
        learn(&mut all, "/a", Agent::Claude, "work", &None, 1);
        learn(&mut all, "/a", Agent::Codex, "codex-work", &Some(vec!["work".into()]), 2);
        assert_eq!(all["/a"].accounts.values().collect::<Vec<_>>(), ["work", "codex-work"]);
        assert_eq!(all["/a"].helpers, Some(vec!["work".into()]));
        for i in 0..KEPT { learn(&mut all, &format!("/f{i}"), Agent::Claude, "x", &None, 10 + i as u64); }
        assert!(all.len() == KEPT && !all.contains_key("/a"));
    }
}
