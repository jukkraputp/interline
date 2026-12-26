//! What a session went through, as a few stops with their times. The first page draws its line from this,
//! without having to read the whole conversation.
use crate::lang::tr;
use crate::types::{Agent, Item, ItemKind, StepState};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

/// More would not fit on the line, and this is sent with every change of the session.
const STOPS: usize = 40;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StopKind { Ask, Edit, Run, Helper, End }
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Stop {
    pub at: u64, pub kind: StopKind,
    /// The files that were changed, the latest command, or what was asked for.
    #[serde(default)] pub names: Vec<String>,
    /// Who helped, and when that was over.
    #[serde(default)] pub agent: Option<Agent>,
    #[serde(default)] pub end: Option<u64>,
    /// Which other session asked, when that was not the person.
    #[serde(default, skip_serializing_if = "String::is_empty")] pub from: String,
    #[serde(skip)] id: String,
}
impl Stop { fn new(at: u64, kind: StopKind, name: &str) -> Stop { Stop { at, kind, names: if name.is_empty() { vec![] } else { vec![crate::proc::headline(name, 60)] }, agent: None, end: None, from: String::new(), id: String::new() } } }
/// `files`, `add` and `del` are what its own edits came to. What a command changed is not known here.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Trail { pub stops: Vec<Stop>, pub files: usize, pub add: usize, pub del: usize }

impl Trail {
    fn push(&mut self, s: Stop) {
        self.stops.push(s);
        // What was asked and who helped says more than one edit among many.
        while self.stops.len() > STOPS { let i = self.stops.iter().position(|s| matches!(s.kind, StopKind::Edit | StopKind::Run)).unwrap_or(0); self.stops.remove(i); }
    }
    /// Takes note of something new in the conversation, or of what became of a step. `was` is how the step stood before.
    pub fn hear<'a>(&mut self, i: &'a Item, was: Option<StepState>, all: impl Iterator<Item = &'a Item>) -> bool {
        let last = self.stops.last_mut();
        match (i.kind, i.tool.as_str()) {
            (ItemKind::User, _) => self.push(Stop { from: i.detail.clone(), ..Stop::new(i.at, StopKind::Ask, if i.text.is_empty() { tr("Attachments", "ไฟล์แนบ") } else { &i.text }) }),
            (ItemKind::Step, "ask") if was.is_none() => self.push(Stop { agent: Agent::parse(&i.detail), id: i.id.clone(), end: (i.state != StepState::Running).then_some(i.at), ..Stop::new(i.at, StopKind::Helper, &i.text) }),
            (ItemKind::Step, "ask") => match self.stops.iter_mut().find(|s| s.id == i.id && s.end.is_none()) { Some(s) if i.state != StepState::Running => s.end = Some(crate::bridge::now()), _ => return false },
            (ItemKind::Step, "command") if was.is_none() => match last { Some(s) if s.kind == StopKind::Run => s.names = Stop::new(0, StopKind::Run, &i.text).names, _ => self.push(Stop::new(i.at, StopKind::Run, &i.text)) },
            (ItemKind::Step, "edit") if i.state == StepState::Done && was != Some(StepState::Done) => {
                if !last.is_some_and(|s| s.kind == StopKind::Edit) { self.push(Stop::new(i.at, StopKind::Edit, "")); }
                let s = self.stops.last_mut().expect("there is one now");
                for f in i.text.split(", ") { let f = f.rsplit(['/', '\\']).next().unwrap_or(f).to_string(); if !s.names.contains(&f) && s.names.len() < 20 { s.names.push(f); } }
                let (mut files, mut add, mut del) = (BTreeSet::new(), 0, 0);
                for e in all.filter(|e| e.tool == "edit" && e.id != i.id && e.state == StepState::Done).chain([i]) {
                    files.extend(e.text.split(", "));
                    for l in e.detail.lines() { if l.starts_with('+') { add += 1; } else if l.starts_with('-') { del += 1; } }
                }
                (self.files, self.add, self.del) = (files.len(), add, del);
            }
            _ => return false,
        }
        true
    }
    /// The turn is over. A helper that was still at it is not waited for any more.
    pub fn end(&mut self, at: u64) {
        for s in &mut self.stops { if s.kind == StopKind::Helper && s.end.is_none() { s.end = Some(at); } }
        if self.stops.last().is_some_and(|s| s.kind != StopKind::End) { self.push(Stop::new(at, StopKind::End, "")); }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn edit(id: &str, files: &str, diff: &str, state: StepState) -> Item { Item { detail: diff.into(), state, ..Item::step(id, "edit", files) } }
    #[test]
    fn a_turn_becomes_a_few_stops() {
        let mut t = Trail::default();
        assert!(t.hear(&Item::user("fix the rounding"), None, [].iter()));
        assert!(!t.hear(&Item::step("r", "read", "/a/x.ts"), None, [].iter()), "reading is not a stop");
        assert!(!t.hear(&edit("1", "/a/x.ts", "", StepState::Running), None, [].iter()), "an edit counts once it is made");
        let one = edit("1", "/a/x.ts", "-old\n+new\n+more", StepState::Done);
        assert!(t.hear(&one, Some(StepState::Running), [].iter()));
        assert!(t.hear(&edit("2", "/a/y.ts, /a/x.ts", "+z", StepState::Done), None, [one].iter()));
        assert_eq!((t.files, t.add, t.del), (2, 3, 1));
        for c in ["cargo test", "cargo clippy"] { t.hear(&Item::step(c, "command", c), None, [].iter()); }
        let ask = Item { detail: "codex".into(), ..Item::step("h", "ask", "review") };
        t.hear(&ask, None, [].iter());
        assert_eq!(t.stops.last().unwrap().end, None);
        assert!(t.hear(&Item { state: StepState::Done, ..ask }, Some(StepState::Running), [].iter()) && t.stops.last().unwrap().end.is_some());
        t.end(9); t.end(10);
        assert_eq!(t.stops.iter().map(|s| (s.kind, s.names.join(" "))).collect::<Vec<_>>(), [(StopKind::Ask, "fix the rounding".into()), (StopKind::Edit, "x.ts y.ts".into()), (StopKind::Run, "cargo clippy".into()), (StopKind::Helper, "review".into()), (StopKind::End, String::new())]);
        assert_eq!(t.stops[3].agent, Some(Agent::Codex));
    }
    #[test]
    fn a_long_one_keeps_what_was_asked() {
        let mut t = Trail::default();
        t.hear(&Item::user("go"), None, [].iter());
        for n in 0..200 { t.hear(&edit(&n.to_string(), &format!("/f{n}"), "+a", StepState::Done), None, [].iter()); t.hear(&Item::step(&format!("c{n}"), "command", "ls"), None, [].iter()); }
        assert!(t.stops.len() == STOPS && t.stops[0].kind == StopKind::Ask);
    }
}
