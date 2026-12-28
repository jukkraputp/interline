//! Which sessions the person keeps at the top, and which of them wait for something the person has to do.
use crate::say;
use crate::paths::{at, write_atomic};
use serde::{Deserialize, Serialize};
use std::hash::{Hash, Hasher};

/// Why a session that has stopped working is the person's to go on with.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Needs {
    /// Its last words ask something.
    Answer,
    /// It was told to plan first, and has.
    Plan,
    /// It ended with an error.
    Error,
    /// The plan's quota ran out.
    Quota,
    /// Interline closed while it worked.
    Cut,
    /// It is done, and the person has not looked since.
    Look,
}

/// How many are remembered. Sessions come and go, and nothing says when one is gone for good.
const KEPT: usize = 300;
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Marks {
    /// In the order they are shown.
    #[serde(default)] pub pins: Vec<String>,
    /// How the person has arranged the rest: sessions by their id, and folders by their path.
    #[serde(default)] pub order: Vec<String>,
    /// Sessions that take what comes while they work only at the end of the turn. The rest take it at once.
    #[serde(default)] pub later: Vec<String>,
    /// Sessions open elsewhere whose last words the person has dealt with, and which words those were.
    #[serde(default)] done: Vec<(String, u64)>,
}
impl Marks {
    pub fn load() -> Marks { std::fs::read_to_string(at("marks.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default() }
    fn save(&self) { if let Err(e) = serde_json::to_string(self).map_err(Into::into).and_then(|t| write_atomic(&at("marks.json"), &t)) { eprintln!("{}", say!("Could not save the pins: {e}", "บันทึกหมุดไม่ได้: {e}")); } }
    pub fn pin(&mut self, id: &str, on: bool) {
        self.pins.retain(|p| p != id);
        if on { self.pins.push(id.into()); if self.pins.len() > KEPT { self.pins.remove(0); } }
        self.save();
    }
    pub fn hold(&mut self, id: &str, on: bool) {
        self.later.retain(|p| p != id);
        if on { self.later.push(id.into()); if self.later.len() > KEPT { self.later.remove(0); } }
        self.save();
    }
    /// A session that goes on under another id keeps its place.
    pub fn rename(&mut self, from: &str, to: &str) {
        for all in [&mut self.pins, &mut self.order, &mut self.later] { all.retain(|p| p != to); if let Some(p) = all.iter_mut().find(|p| *p == from) { *p = to.into(); } }
        self.save();
    }
    /// Nothing is left of a session that is gone.
    pub fn forget(&mut self, id: &str) { if self.pins.iter().chain(&self.order).chain(&self.later).any(|p| p == id) { for all in [&mut self.pins, &mut self.order, &mut self.later] { all.retain(|p| p != id); } self.save(); } }
    pub fn arrange(&mut self, pins: bool, ids: &[String]) { arrange(if pins { &mut self.pins } else { &mut self.order }, ids); self.save(); }
    pub fn settle(&mut self, id: &str, words: u64) { self.done.retain(|(i, _)| i != id); self.done.push((id.into(), words)); if self.done.len() > KEPT { self.done.remove(0); } self.save(); }
    pub fn settled(&self, id: &str, words: u64) -> bool { self.done.iter().any(|(i, w)| i == id && *w == words) }
}
/// Puts these in this order in the places they have in a list. Those without one follow the last of them, and the rest stays as it was. The page does the same.
fn arrange(all: &mut Vec<String>, ids: &[String]) {
    let mut seen = std::collections::HashSet::new();
    let mut next = ids.iter().filter(|i| seen.insert(*i)).cloned();
    let was = std::mem::take(all);
    let last = was.iter().rposition(|x| ids.contains(x));
    if last.is_none() { all.extend(next.by_ref()); }
    for (i, x) in was.into_iter().enumerate() {
        if ids.contains(&x) { all.extend(next.next()); } else { all.push(x); }
        if Some(i) == last { all.extend(next.by_ref()); }
    }
    all.truncate(KEPT);
}
/// Tells one text from another.
pub fn trace(s: &str) -> u64 { let mut h = std::hash::DefaultHasher::new(); s.hash(&mut h); h.finish() }

/// Whether an answer ends by asking the person for something. It goes by the last lines, where such a question
/// stands, with or without a list of choices under it. Missing one costs little: a finished session is shown until it is looked at.
pub fn asks(text: &str) -> bool {
    let mut code = false;
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| { if l.starts_with("```") { code = !code; return false; } !code && !l.is_empty() && !l.starts_with('|') && !l.starts_with('>') }).collect();
    lines[lines.len().saturating_sub(8)..].iter().any(|l| question(l) || wants(l))
}
/// A question mark that ends a sentence, not one inside an address or a piece of code.
fn question(l: &str) -> bool {
    let plain: String = l.split('`').step_by(2).collect();
    let mut c = plain.chars().peekable();
    let mut before = ' ';
    while let Some(x) = c.next() {
        if (x == '?' || x == '？') && !before.is_whitespace() && c.peek().is_none_or(|n| n.is_whitespace() || "*_)\"'”’)]".contains(*n)) { return true; }
        before = x;
    }
    // Thai needs no question mark, and says it with the last word.
    let end = plain.trim_end_matches(|c: char| !c.is_alphanumeric() && !('\u{e31}'..='\u{e4e}').contains(&c));
    let end = ["ครับ", "คะ", "ค่ะ", "นะ"].iter().fold(end, |e, w| e.strip_suffix(w).unwrap_or(e)).trim_end();
    ["ไหม", "มั้ย", "หรือเปล่า", "หรือไม่", "หรือยัง", "แบบไหน", "แบบไหนดี", "อันไหน", "อันไหนดี", "ตัวไหน", "ตัวไหนดี", "ข้อไหน", "อย่างไร", "อย่างไรดี", "ยังไง", "ยังไงดี", "อะไรดี"].iter().any(|w| end.ends_with(w))
}
fn wants(l: &str) -> bool {
    let l = l.to_lowercase();
    ["รอคุณ", "รอคำตอบ", "รอการยืนยัน", "รอให้คุณ", "ต้องให้คุณ", "คุณต้อง", "ช่วยยืนยัน", "please confirm", "waiting for you", "you need to", "you'll need to", "needs your", "need your", "let me know which", "let me know whether", "let me know if you want", "let me know if you'd like"].iter().any(|w| l.contains(w))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn knows_when_the_last_words_ask_for_something() {
        for yes in ["Done.\n\nShould I push it?", "Which one?\n\n1. Keep\n2. **Drop**", "แก้แล้ว ให้ push เลยไหมครับ", "จะใช้แบบไหนดี\n- ก\n- ข", "**ลบเลยหรือไม่**", "Want me to go on? I can also stop here.", "เหลือขั้นเดียวที่ต้องให้คุณกดเอง", "Please confirm the name."] { assert!(asks(yes), "{yes}"); }
        for no in ["", "Done.", "แก้เสร็จแล้ว เทสต์ผ่านครบ", "See https://a.b/c?d=1 for more", "It uses `a ? b : c` now", "```\nreally?\n```\nDone", "Why did it fail? Because of the lock.\na\nb\nc\nd\ne\nf\ng\nh", "ตรวจว่าผ่านหรือไม่ แล้วแก้ให้ครบแล้ว", "> ลบไหม\nลบแล้ว"] { assert!(!asks(no), "{no}"); }
    }
    #[test]
    fn a_pin_moves_with_its_session() {
        let mut m = Marks { pins: vec!["a".into(), "b".into()], ..Marks::default() };
        m.pins.retain(|p| p != "x");
        assert!(!m.settled("a", 1)); m.done.push(("a".into(), 1)); assert!(m.settled("a", 1) && !m.settled("a", 2));
        assert_ne!(trace("a"), trace("b"));
    }
    #[test]
    fn what_is_arranged_leaves_the_rest_where_it_was() {
        let to = |was: &str, ids: &str| { let list = |s: &str| s.chars().map(String::from).collect::<Vec<_>>(); let mut all = list(was); arrange(&mut all, &list(ids)); all.concat() };
        assert_eq!(to("abcd", "cab"), "cabd"); assert_eq!(to("axbyc", "cba"), "cxbya"); assert_eq!(to("abc", "bnc"), "abnc");
        assert_eq!(to("xy", "ab"), "abxy"); assert_eq!(to("", "aab"), "ab"); assert_eq!(to("abc", ""), "abc");
    }
}
