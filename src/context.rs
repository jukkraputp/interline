//! How long a conversation may get before a CLI sums up the earlier part of it. Both CLIs do that themselves: this only says when.
use crate::lang::tr;
use crate::say;
use crate::error::user;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::RwLock;

/// In tokens.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Room { /** Sum up without being told to. */ pub auto: bool, pub compact: u64, pub max: u64 }
const USUAL: Room = Room { auto: true, compact: 400_000, max: 500_000 };
impl Default for Room { fn default() -> Self { USUAL } }

static NOW: RwLock<Room> = RwLock::new(USUAL);
pub fn now() -> Room { *NOW.read().unwrap() }
pub fn set(r: Room) { *NOW.write().unwrap() = r; }

/// Claude Code takes nothing below this.
const LEAST: u64 = 100_000;
const MOST: u64 = 2_000_000;
impl Room {
    pub fn check(&self) -> Result<()> {
        if !(LEAST..=MOST).contains(&self.compact) || !(LEAST..=MOST).contains(&self.max) { return Err(user(tr("Both numbers have to be from 100,000 to 2,000,000 tokens", "ทั้งสองค่าต้องอยู่ระหว่าง 100,000 ถึง 2,000,000 token"))); }
        if self.compact > self.max { return Err(user(say!("It cannot compact at {}, because the context holds at most {}", "ย่อที่ {} ไม่ได้ เพราะตั้งให้ context มีได้ไม่เกิน {}", self.compact, self.max))); }
        Ok(())
    }
    /// For Claude Code. It has no limit of its own to set for its models, only where it sums up. What the shell says about the same goes.
    pub fn env(&self) -> [(String, Option<String>); 3] {
        [("CLAUDE_CODE_AUTO_COMPACT_WINDOW".into(), self.auto.then(|| self.compact.to_string())),
            ("DISABLE_AUTO_COMPACT".into(), (!self.auto).then(|| "1".into())),
            ("CLAUDE_AUTOCOMPACT_PCT_OVERRIDE".into(), None)]
    }
    /// For Codex, which keeps both within what the model takes. It cannot be told not to sum up, so without it that comes as late as it can.
    pub fn config(&self) -> Value { json!({ "model_context_window": self.max, "model_auto_compact_token_limit": if self.auto { self.compact } else { self.max } }) }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn numbers_that_make_sense() {
        assert!(Room::default().check().is_ok());
        assert_eq!(serde_json::from_str::<Room>(r#"{"compact":200000}"#).unwrap(), Room { compact: 200_000, ..USUAL });
        for (compact, max) in [(99_999, 500_000), (400_000, 300_000), (400_000, 2_000_001), (0, 0)] { assert!(Room { auto: true, compact, max }.check().is_err(), "{compact} {max}"); }
        let off = Room { auto: false, ..USUAL };
        assert_eq!(off.env().map(|(_, v)| v), [None, Some("1".into()), None]);
        assert_eq!(off.config()["model_auto_compact_token_limit"], 500_000);
    }
}
