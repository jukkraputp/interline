//! What sessions can know about each other: which ones are open on the page, and what each is about.
use crate::lang::tr;
use super::Hosts;
use crate::accounts;
use crate::error::user;
use crate::proc::headline;
use crate::types::*;
use anyhow::Result;
use serde::Serialize;

/// One session as the others see it.
#[derive(Debug, Serialize)]
pub struct Entry {
    pub id: String, pub title: String, pub description: String,
    /// The session it is a part of, and those that are a part of it.
    #[serde(skip_serializing_if = "Option::is_none")] pub parent: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")] pub children: Vec<String>,
    pub agent: Agent, pub folder: String, pub state: &'static str,
    /// The app it is open in, for one that is not on Interline's page.
    #[serde(skip_serializing_if = "Option::is_none")] pub open_in: Option<String>,
    /// Whether a message can get to it.
    pub takes_messages: bool,
    /// The session that asked for the list.
    #[serde(skip_serializing_if = "std::ops::Not::not")] pub you: bool,
}

/// What a conversation has come to: the last thing the person asked for, and how the last answer began.
pub fn gist<'a>(title: &str, items: impl DoubleEndedIterator<Item = &'a Item> + Clone) -> String {
    let last = |kind, own: bool| items.clone().rev().find(|i| i.kind == kind && (!own || i.detail.is_empty())).map(|i| headline(&i.text, 200)).filter(|t| !t.is_empty());
    // The title is the first request, so one that was never followed by another says nothing new.
    let asked = last(ItemKind::User, true).filter(|t| headline(t, 100) != title).map(|t| format!("Last request: {t}"));
    [asked, last(ItemKind::Text, false).map(|t| format!("Last answer: {t}"))].into_iter().flatten().collect::<Vec<_>>().join("\n")
}

impl Hosts {
    /// What the person wrote about a session. Empty leaves it to the conversation.
    pub fn about(&self, id: &str, text: &str) -> Result<()> {
        self.get(id)?;
        let text: String = text.trim().chars().take(500).collect();
        self.change(id, |t| t.about = text);
        self.save();
        Ok(())
    }
    /// The sessions that are open on the page, the latest first. `me` is the one that asks.
    pub fn directory(&self, me: Option<&str>) -> Vec<Entry> {
        let all = self.list();
        let under: Vec<(String, String)> = all.iter().filter_map(|t| Some((t.parent.clone()?, t.id.clone()))).filter(|(p, _)| all.iter().any(|t| t.id == *p)).collect();
        all.into_iter().map(|t| {
            let description = if t.about.is_empty() { self.recent(&t) } else { t.about.clone() };
            Entry { parent: under.iter().find(|(_, c)| *c == t.id).map(|(p, _)| p.clone()), children: under.iter().filter(|(p, _)| *p == t.id).map(|(_, c)| c.clone()).collect(), you: me == Some(t.id.as_str()), description, open_in: t.cloud.as_ref().map(|_| "the cloud".into()), takes_messages: true, agent: t.agent, state: match t.state { TalkState::Idle => "free", TalkState::Working => "working", TalkState::Waiting => "waiting for the person" }, id: t.id, title: t.title, folder: t.folder }
        }).collect()
    }
    /// Makes a session a part of another one, or of none. It changes nothing in what either may do.
    pub fn put_under(&self, id: &str, parent: Option<String>) -> Result<()> {
        self.get(id)?;
        let mut up = parent.clone();
        while let Some(p) = up {
            if p == id { return Err(user(tr("A session cannot be under itself or under its own sub-session", "session อยู่ใต้ตัวเองหรือใต้ session ย่อยของตัวเองไม่ได้"))); }
            up = self.get(&p)?.parent;
        }
        self.change(id, |t| t.parent = parent);
        self.save();
        Ok(())
    }
    /// A session that another one opens as a part of itself. It gets the same rights and helpers, and works nowhere else.
    #[allow(clippy::too_many_arguments)]
    pub fn open_child(&self, parent: &str, a: &Account, folder: &str, title: Option<&str>, task: &str, model: Option<String>, effort: Option<String>) -> Result<Talk> {
        const MOST: usize = 10;
        let p = self.get(parent)?;
        if self.list().iter().filter(|t| t.opened_by.as_deref() == Some(parent)).count() >= MOST { return Err(user(format!("You have opened {MOST} sessions that are still open. Go on in one of them, using its id from `sessions`, or ask the person to close some."))); }
        accounts::get(&a.id)?;
        if p.plain && !crate::plain::can(a.agent) { return Err(crate::plain::refused()); }
        let id = self.add(a, folder, title.unwrap_or(task), p.helpers, (p.mode, model, effort), None);
        self.change(&id, |t| { (t.parent, t.opened_by, t.plain) = (Some(parent.into()), Some(parent.into()), p.plain); if title.is_some() { t.naming = Some(Naming::Mine); } });
        self.save();
        self.get(&id)
    }
    fn recent(&self, t: &Talk) -> String {
        let now = self.all.lock().unwrap().get(&t.id).and_then(|l| l.items.as_ref().filter(|i| !i.is_empty()).map(|i| gist(&t.title, i.iter())));
        if let Some(g) = now { return g; }
        if !t.recent.is_empty() { return t.recent.clone(); }
        // One from before this was kept is read once.
        let g = gist(&t.title, self.recall(t).iter());
        if !g.is_empty() { self.change(&t.id, |x| x.recent.clone_from(&g)); }
        g
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn says_what_a_conversation_has_come_to() {
        let guest = Item { detail: "Claude in shop".into(), ..Item::user("STATUS") };
        let talk = [Item::user("Fix the shop"), Item::text("a", "Which one?\nTell me"), Item::user("The big one"), Item::text("b", "\nDone.\nTests pass"), guest];
        assert_eq!(gist("Fix the shop", talk.iter()), "Last request: The big one\nLast answer: Done.");
        assert_eq!(gist("Fix the shop", talk[..2].iter()), "Last answer: Which one?");
        assert_eq!(gist("Fix the shop", talk[..1].iter()), "");
    }
}
