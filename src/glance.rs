//! What Interline is doing, in the few words that fit in the Mac's menu bar. Only sessions run from here
//! count: to see those open elsewhere their CLI has to be asked, which is done while a page is open.
use crate::lang::tr;
use crate::say;
use crate::marks::Needs;
use crate::types::*;
use serde::{Deserialize, Serialize};

/// How many of a kind the menu names. The rest are counted.
const NAMED: usize = 6;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Row { pub id: String, pub text: String }
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Glance {
    /// Whether the person wants it in the menu bar.
    pub on: bool,
    pub waiting: usize,
    pub working: usize,
    pub rows: Vec<Row>,
    /// A version that can be updated to.
    pub newer: Option<String>,
    /// The language of all this, for the app's own menus.
    pub thai: bool,
}

fn waits(t: &Talk) -> Option<&'static str> {
    if t.away { return None; }
    match (t.state, t.needs) {
        (TalkState::Waiting, _) => Some(tr("waiting for your answer", "รอคำตอบจากคุณ")),
        (TalkState::Idle, Some(n)) => Some(match n { Needs::Answer => tr("asked you a question", "ถามคุณไว้"), Needs::Plan => tr("has a plan to show", "เสนอแผนให้ดู"), Needs::Quota => tr("quota used up", "โควตาหมด"), Needs::Error => tr("stopped on a problem", "หยุดเพราะมีปัญหา"), Needs::Cut => tr("stopped midway", "หยุดกลางทาง"), Needs::Look => tr("done, not seen yet", "เสร็จแล้ว ยังไม่ได้ดู") }),
        _ => None,
    }
}
fn works(t: &Talk) -> Option<String> {
    let jobs = t.jobs.iter().filter(|j| j.running()).count();
    if t.state == TalkState::Working { Some(tr("working", "กำลังทำ").into()) } else if jobs > 0 && waits(t).is_none() { Some(say!("{jobs} in the background", "เบื้องหลัง {jobs} งาน")) } else { None }
}
/// `wrote` has the sessions that someone else sent a message to, which waits to be let in, with their name.
pub fn of(talks: &[Talk], wrote: &[(String, String)], on: bool, newer: Option<String>) -> Glance {
    let row = |t: &Talk, why: &str| Row { id: t.id.clone(), text: format!("{} ({why})", crate::proc::headline(&t.title, 48)) };
    let from = |t: &Talk| wrote.iter().find(|(s, _)| *s == t.id || Some(s) == t.native.as_ref()).map(|(_, n)| say!("{n} sent a message", "{n} ส่งข้อความมา"));
    let waiting: Vec<Row> = talks.iter().filter_map(|t| from(t).or_else(|| waits(t).map(String::from)).map(|w| row(t, &w))).collect();
    let working: Vec<Row> = talks.iter().filter_map(|t| works(t).filter(|_| from(t).is_none()).map(|w| row(t, &w))).collect();
    Glance { on, waiting: waiting.len(), working: working.len(), rows: waiting.into_iter().take(NAMED).chain(working.into_iter().take(NAMED)).collect(), newer, thai: crate::lang::thai() }
}
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
impl Glance {
    pub fn head(&self) -> String {
        match (self.waiting, self.working) { (0, 0) => tr("Nothing at work", "ไม่มีงานค้าง").into(), (n, 0) => say!("{n} waiting for you", "รอคุณ {n}"), (0, n) => say!("{n} working", "กำลังทำ {n}"), (a, b) => say!("{a} waiting for you, {b} working", "รอคุณ {a}, กำลังทำ {b}") }
    }
    /// Those that the menu does not name.
    pub fn more(&self) -> usize { self.waiting + self.working - self.rows.len() }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn talk(id: usize, state: TalkState, needs: Option<Needs>) -> Talk {
        let mut t: Talk = serde_json::from_value(serde_json::json!({ "id": format!("t{id}"), "agent": "claude", "account": "claude", "folder": "/x", "title": format!("Job {id}"), "mode": "auto", "native": null, "forkFrom": null, "createdAt": 0, "lastAt": 0 })).unwrap();
        (t.state, t.needs) = (state, needs);
        t
    }
    #[test]
    fn says_who_waits_before_who_works() {
        let mut all = vec![talk(0, TalkState::Working, None), talk(1, TalkState::Idle, None), talk(2, TalkState::Idle, Some(Needs::Look)), talk(3, TalkState::Waiting, None)];
        let g = of(&all, &[], true, None);
        assert_eq!((g.head().as_str(), g.more()), ("2 waiting for you, 1 working", 0));
        assert_eq!(g.rows.iter().map(|r| r.text.as_str()).collect::<Vec<_>>(), ["Job 2 (done, not seen yet)", "Job 3 (waiting for your answer)", "Job 0 (working)"]);
        all.extend((4..12).map(|i| talk(i, TalkState::Working, None)));
        assert_eq!(of(&all, &[], true, None).more(), 3);
        all.iter_mut().for_each(|t| { t.state = TalkState::Idle; t.needs = None; });
        assert_eq!(of(&all, &[], true, None).head(), "Nothing at work");
    }
}
