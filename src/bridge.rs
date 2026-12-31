//! Carries a job from a session in one CLI to a helper in the other, and the answer back.
//!
//! The session belongs to the vendor's own app: that is where the person talks, approves and sees
//! the work. A helper has nobody to ask, so it runs shut in: it reads, or it writes inside one
//! folder without network. Whatever needs more than that is handed back to the session.
use crate::paths::Real;
use crate::lang::tr;
use crate::say;
use crate::marks::Marks;
use crate::accounts;
use crate::agents::{self, Turn, allowed_by_prefix};
use crate::disk::{self, gb};
use crate::error::{Stopped, user};
use crate::git;
use crate::host::Hosts;
use crate::host::directory::Entry;
use crate::library;
use crate::limits::Limits;
use crate::memory::{Memory, Request};
use crate::paths::{at, user_home, write_atomic};
use crate::playbook;
use crate::proc::{self, clip};
use crate::types::*;
use anyhow::{Context, Result};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet, HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::{broadcast, mpsc};
use tokio_util::sync::CancellationToken;

mod post;
mod watch;

const KEPT: usize = 100;
const RUNS_KEPT: usize = 60;
/// What a session says as its step once a playbook is finished.
pub const DONE: &str = "done";

pub fn now() -> u64 { SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64) }
/// Random, because every session makes its own in a process of its own, and two may start in the same millisecond.
pub fn new_id() -> String {
    let mut raw = [0u8; 5];
    getrandom::fill(&mut raw).expect("the system gives random bytes");
    raw.iter().map(|b| format!("{b:02x}")).collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum How { Steer, Queue }
/// Arguments of the `ask` tool. Its schema is in `mcp.rs`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AskArgs {
    pub task: String,
    pub folder: String,
    pub agent: Option<Agent>,
    pub access: Option<Access>,
    pub role: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub account: Option<String>,
    pub session: Option<String>,
    pub diff_from: Option<String>,
    pub step: Option<String>,
    #[serde(default)] pub isolated: bool,
    /// Only for an assistant, which cannot open files by itself.
    #[serde(default)] pub files: Vec<String>,
    /// Only for a message to an open session.
    pub wait: Option<bool>,
    /// Only for a message to an open session: into the work that runs there, or after it.
    pub how: Option<How>,
    /// Only to send a message again: the id it had.
    pub message: Option<String>,
    /// Only for a new sub-session: its name.
    pub title: Option<String>,
}
/// The session a call came from.
#[derive(Debug, Clone, Default)]
pub struct Caller { pub run: String, pub cwd: String, pub native: Option<String>, pub pid: u32, pub talk: Option<String> }
/// A session run from here, as the bridge has to know it.
#[derive(Debug, Clone, Default)]
pub struct Hosted { pub talk: String, pub native: Option<String>, pub pid: Option<u32>, /// The accounts it may call helpers on. None leaves that to the settings.
    pub helpers: Option<Vec<String>> }
#[derive(Debug, Default, Deserialize)]
pub struct PlaybookArgs { pub name: Option<String>, pub folder: Option<String>, pub step: Option<String>, #[serde(default)] pub asked_for: bool }

pub struct Bridge {
    pub memory: Memory,
    bus: broadcast::Sender<Arc<str>>,
    asks: Mutex<VecDeque<Ask>>,
    runs: Mutex<VecDeque<Run>>,
    /// Sessions whose line to here is open right now.
    here: Mutex<HashSet<String>>,
    natives: Mutex<Vec<Native>>,
    marks: Mutex<Marks>,
    /// Accounts that did something since their limits were last read.
    spent: Mutex<HashSet<String>>,
    /// Sessions run from here, which the watcher leaves out.
    hosted: Mutex<Vec<Hosted>>,
    live: Mutex<HashMap<String, CancellationToken>>,
    settings: Mutex<Settings>,
    /// The sessions run from here, once they are loaded.
    pub hosts: OnceLock<Weak<Hosts>>,
    /// Which sessions wait for an answer of which.
    waits: Mutex<Vec<(String, String)>>,
    /// Who wrote to whom of late.
    sent: Mutex<VecDeque<(String, String, u64)>>,
    /// Who has had a message from whom, the latest last. Kept, since one that is shown in Discord writes only to those outside that wrote first.
    met: Mutex<Vec<(String, String)>>,
    /// Messages to others that the person is asked about, whatever they said before.
    asked: Mutex<std::collections::HashSet<String>>,
    /// The lines of messages for sessions elsewhere, each of which waits for the turn to end.
    lines: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    /// When the sessions on this computer were last looked for.
    looked: std::sync::atomic::AtomicU64,
    pub limits: OnceLock<Weak<Limits>>,
    pub people: OnceLock<Weak<crate::people::People>>,
    /// Messages that stand in line here, as they will be sent. Kept, so that closing Interline does not lose them.
    unsent: Mutex<BTreeMap<String, String>>,
    /// Those that were under way when Interline last ended.
    cut: Mutex<Vec<String>>,
    closing: std::sync::atomic::AtomicBool,
    said: Mutex<Vec<Said>>,
}
/// What a helper's turn can do to the outside: say what it is doing, and hit a wall.
pub struct Host { bridge: Arc<Bridge>, id: String, allow: Vec<String>, tell: mpsc::Sender<String>, own: Arc<Mutex<Own>> }
/// What is kept of a turn that no session asked for.
#[derive(Debug, Clone, Default)]
pub struct Own { pub session: Option<String> }
impl Host {
    /// For a turn that is not on the list of jobs.
    pub fn apart(bridge: Arc<Bridge>, allow: String, own: Arc<Mutex<Own>>) -> Host { Host { bridge, id: String::new(), allow: vec![allow], tell: mpsc::channel(1).0, own } }
    pub fn session(&self, id: &str) { self.own.lock().unwrap().session = Some(id.into()); self.bridge.change(&self.id, |a| a.session = Some(id.into())); }
    pub fn activity(&self, s: &str) {
        let s = clip(s.lines().next().unwrap_or_default(), 200);
        self.bridge.change(&self.id, |a| a.activity.clone_from(&s));
        let _ = self.tell.try_send(s); // a slow reader only misses a progress line
    }
    pub fn allows(&self, command: &str) -> bool { allowed_by_prefix(command, self.allow.iter().map(String::as_str)) }
    pub fn blocked(&self, what: &str) { let w = clip(what, 500); self.bridge.change(&self.id, |a| if !a.blocked.contains(&w) { a.blocked.push(w) }); }
}

impl Bridge {
    pub fn new() -> Arc<Bridge> {
        // Copies left by an Interline that was cut off. Finished work is on a branch, not in here.
        for d in std::fs::read_dir(at("helpers")).into_iter().flatten().flatten() { let _ = std::fs::remove_dir_all(d.path()); }
        let mut asks: VecDeque<Ask> = std::fs::read_to_string(at("history.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        let cut = asks.iter().filter(|a| a.post.is_some() && a.ended_at.is_none()).map(|a| a.id.clone()).collect();
        for a in asks.iter_mut().filter(|a| matches!(a.status, AskStatus::Queued | AskStatus::Running)) { a.status = AskStatus::Stopped; a.activity.clear(); a.ended_at = Some(now()); }
        let mut runs: VecDeque<Run> = std::fs::read_to_string(at("sessions.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        for r in runs.iter_mut().filter(|r| r.closed_at.is_none()) { r.closed_at = Some(now()); } // one that is still open says so again
        let peaks: Vec<_> = asks.iter().rev().filter_map(|a| Some((a.agent.id(), a.peak_mb?))).collect();
        let met = std::fs::read_to_string(at("met.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_else(|| asks.iter().rev().flat_map(|a| post::pairs(a, None)).collect());
        let settings = std::fs::read_to_string(at("bridge.yaml")).ok().and_then(|t| serde_yaml_ng::from_str(&t).ok()).unwrap_or_default();
        Arc::new(Bridge { memory: Memory::new(peaks), bus: broadcast::channel(256).0, asks: Mutex::new(asks), runs: Mutex::new(runs), here: Mutex::default(), natives: Mutex::default(), marks: Mutex::new(Marks::load()), spent: Mutex::default(), hosted: Mutex::default(), live: Mutex::default(), hosts: OnceLock::new(), waits: Mutex::default(), sent: Mutex::default(), met: Mutex::new(met), looked: Default::default(), limits: OnceLock::new(), asked: Mutex::default(), lines: Mutex::default(), people: OnceLock::new(), unsent: Mutex::new(std::fs::read_to_string(at("letters.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()), cut: Mutex::new(cut), closing: Default::default(), said: Default::default(), settings: Mutex::new(settings) })
    }
    pub fn subscribe(&self) -> broadcast::Receiver<Arc<str>> { self.bus.subscribe() }
    pub fn push(&self, m: &Push) {
        if self.bus.receiver_count() == 0 { return; } // nobody is looking, so do not even write it out
        if let Ok(s) = serde_json::to_string(m) { let _ = self.bus.send(s.into()); }
    }
    pub fn asks(&self) -> Vec<Ask> { self.asks.lock().unwrap().iter().cloned().collect() }
    pub fn runs(&self) -> Vec<Run> { self.runs.lock().unwrap().iter().cloned().collect() }
    /// Changes what is known about a session, which may be the first time it is heard of.
    fn change_run(&self, from: &Account, c: &Caller, f: impl FnOnce(&mut Run)) {
        if c.run.is_empty() || c.run.len() > 64 { return; }
        let mut all = self.runs.lock().unwrap();
        if !all.iter().any(|r| r.id == c.run) {
            all.push_front(Run { id: c.run.clone(), from: from.id.clone(), agent: from.agent, folder: c.cwd.clone(), opened_at: now(), closed_at: None, used: false, playbook: None, marks: vec![], native: None, pid: 0 });
        }
        let r = all.iter_mut().find(|r| r.id == c.run).expect("just added");
        if c.native.is_some() { r.native.clone_from(&c.native); }
        if c.pid != 0 { r.pid = c.pid; }
        f(r);
        self.push(&Push::Run { run: r });
        all.retain(|r| r.used || r.closed_at.is_none());
        all.truncate(RUNS_KEPT);
        let used: Vec<&Run> = all.iter().filter(|r| r.used).collect();
        if let Err(e) = serde_json::to_string(&used).map_err(Into::into).and_then(|t| write_atomic(&at("sessions.json"), &t)) { eprintln!("{}", say!("Could not save the session history: {e}", "บันทึกประวัติ session ไม่ได้: {e}")); }
    }
    pub fn opened(&self, from: &Account, c: &Caller) { self.here.lock().unwrap().insert(c.run.clone()); self.change_run(from, c, |r| r.closed_at = None); }
    pub fn closed(&self, from: &Account, c: &Caller) {
        self.here.lock().unwrap().remove(&c.run);
        // One program of Codex may have served several sessions.
        let all: Vec<String> = self.runs.lock().unwrap().iter().filter(|r| r.closed_at.is_none() && base_of(&r.id) == c.run).map(|r| r.id.clone()).collect();
        for run in all { self.change_run(from, &Caller { run, cwd: c.cwd.clone(), ..Caller::default() }, |r| r.closed_at = Some(now())); }
    }
    /// After a call: a session that never said it was open may be gone already.
    pub fn after_call(&self, from: &Account, c: &Caller) { if !self.here.lock().unwrap().contains(base_of(&c.run)) { self.change_run(from, c, |r| r.closed_at = Some(now())); } }
    /// What stops when Interline does, apart from its own sessions: helpers at work for sessions that are open elsewhere, and sessions
    /// at work under its remotes. Helpers of a session run from here count with it. A message is not work of its own. About.tsx counts the same way.
    pub fn busy(&self) -> usize { self.stops(false) }
    /// The same for one who is about to quit. With no page open nobody has looked at the sessions for a while, and when a look takes
    /// too long one under a remote counts as at work, since it may be.
    pub async fn busy_now(self: &Arc<Self>) -> usize { let late = tokio::time::timeout(Duration::from_secs(2), self.around()).await.is_err(); self.stops(late) }
    fn stops(&self, unsure: bool) -> usize {
        let (asks, runs, hosted) = (self.asks.lock().unwrap(), self.runs.lock().unwrap(), self.hosted.lock().unwrap());
        let here = |id: &Option<String>| runs.iter().find(|r| Some(&r.id) == id.as_ref()).is_some_and(|r| hosted.iter().any(|h| (r.native.is_some() && h.native == r.native) || (r.pid != 0 && h.pid == Some(r.pid))));
        let remote: Vec<String> = self.natives.lock().unwrap().iter().filter(|n| n.app.as_deref() == Some("Interline") && (unsure || n.state != NativeState::Idle)).map(|n| n.id.clone()).collect();
        let there = |id: &Option<String>| runs.iter().find(|r| Some(&r.id) == id.as_ref()).and_then(|r| r.native.as_ref()).is_some_and(|n| remote.contains(n));
        remote.len() + asks.iter().filter(|a| a.post.is_none() && matches!(a.status, AskStatus::Queued | AskStatus::Running) && !here(&a.run) && !there(&a.run)).count()
    }
    pub fn host(&self, all: Vec<Hosted>) { *self.hosted.lock().unwrap() = all; }
    /// Claude Code hands its environment on, so the call says which session it is. Codex names its own thread.
    fn caller(&self, c: &Caller) -> Option<Hosted> {
        self.hosted.lock().unwrap().iter().find(|h| c.talk.as_ref() == Some(&h.talk) || (c.native.is_some() && c.native == h.native) || (c.pid != 0 && h.pid == Some(c.pid))).cloned()
    }
    fn helped(&self, c: &Caller, account: &str) { if let (Some(me), Some(h)) = (self.caller(c), self.hosts()) { h.helped(&me.talk, account); } }
    fn allowed(&self, c: &Caller) -> Option<Vec<String>> { self.caller(c)?.helpers }
    pub fn hosts(&self) -> Option<Arc<Hosts>> { self.hosts.get()?.upgrade() }
    /// The sessions elsewhere as they are now. With no page open nobody else looks for them.
    pub async fn around(self: &Arc<Self>) -> Vec<Native> {
        if now().saturating_sub(self.looked.load(std::sync::atomic::Ordering::Relaxed)) > 6000 { crate::sessions::once(self).await; }
        self.sessions()
    }
    pub fn sessions(&self) -> Vec<Native> { self.natives.lock().unwrap().clone() }
    /// Takes in what runs on this computer now, without the helpers started from here.
    pub fn see(&self, mut found: Vec<Native>) {
        self.looked.store(now(), std::sync::atomic::Ordering::Relaxed);
        { let (asks, hosted) = (self.asks.lock().unwrap(), self.hosted.lock().unwrap()); found.retain(|n| !hosted.iter().any(|h| h.native.as_ref() == Some(&n.id)) && !asks.iter().any(|a| a.session.as_ref() == Some(&n.id))); }
        { let marks = self.marks.lock().unwrap(); for n in found.iter_mut().filter(|n| marks.settled(&n.id, n.said)) { n.needs = None; } }
        let mut known = self.natives.lock().unwrap();
        if *known != found { self.push(&Push::Sessions { sessions: &found }); *known = found; }
    }
    /// The person has dealt with what a session open elsewhere last said.
    pub fn settle(&self, id: &str) {
        let mut all = self.natives.lock().unwrap();
        let Some(n) = all.iter_mut().find(|n| n.id == id && n.needs.is_some()) else { return };
        n.needs = None;
        self.marks.lock().unwrap().settle(id, n.said);
        self.push(&Push::Sessions { sessions: &all });
    }
    pub fn spend(&self, account: &str) { self.spent.lock().unwrap().insert(account.into()); }
    pub fn spent(&self, account: &str) -> bool { self.spent.lock().unwrap().contains(account) }
    pub fn unspent(&self, account: &str) { self.spent.lock().unwrap().remove(account); }
    pub fn pins(&self) -> Vec<String> { self.marks.lock().unwrap().pins.clone() }
    pub fn order(&self) -> Vec<String> { self.marks.lock().unwrap().order.clone() }
    pub fn later(&self) -> Vec<String> { self.marks.lock().unwrap().later.clone() }
    /// Whether a session takes what comes while it works only at the end of the turn.
    pub fn holds(&self, id: &str) -> bool { self.marks.lock().unwrap().later.iter().any(|l| l == id) }
    pub fn pin(&self, id: &str, on: bool) { self.repin(|m| m.pin(id, on)); }
    pub fn repin(&self, f: impl FnOnce(&mut Marks)) {
        let mut m = self.marks.lock().unwrap();
        let was = (m.pins.clone(), m.order.clone(), m.later.clone());
        f(&mut m);
        if (&m.pins, &m.order, &m.later) != (&was.0, &was.1, &was.2) { self.push(&Push::Pins { pins: &m.pins, order: &m.order, later: &m.later }); }
    }
    pub fn settings(&self) -> Settings { self.settings.lock().unwrap().clone() }
    pub fn set_settings(&self, s: Settings) -> Result<()> {
        for (agent, id) in &s.accounts { accounts::get_for(id, *agent)?; }
        s.context.check()?;
        write_atomic(&at("bridge.yaml"), &serde_yaml_ng::to_string(&s)?)?;
        crate::lang::set(s.thai);
        crate::context::set(s.context);
        *self.settings.lock().unwrap() = s;
        self.push(&Push::Library);
        Ok(())
    }
    pub fn stop(&self, id: &str) {
        if self.let_go(id) { return; }
        if let Some(t) = self.live.lock().unwrap().get(id) { t.cancel(); }
    }
    pub async fn shutdown(&self) {
        self.closing.store(true, std::sync::atomic::Ordering::Relaxed);
        self.keep();
        for t in self.live.lock().unwrap().values() { t.cancel(); }
        for _ in 0..80 { if self.live.lock().unwrap().is_empty() { return; } tokio::time::sleep(Duration::from_millis(50)).await; }
    }
    fn change(&self, id: &str, f: impl FnOnce(&mut Ask)) {
        let mut all = self.asks.lock().unwrap();
        if let Some(a) = all.iter_mut().find(|a| a.id == id) { f(a); self.push(&Push::Ask { ask: a }); }
    }
    fn keep(&self) {
        let all: Vec<Ask> = self.asks.lock().unwrap().iter().map(|a| Ask { output: clip(&a.output, 6000), ..a.clone() }).collect();
        if let Err(e) = serde_json::to_string(&all).map_err(Into::into).and_then(|t| write_atomic(&at("history.json"), &t)) { eprintln!("{}", say!("Could not save the history: {e}", "บันทึกประวัติไม่ได้: {e}")); }
    }

    /// Every open session, on Interline's page and elsewhere, so that one can find another.
    pub async fn directory(self: &Arc<Self>, c: &Caller) -> Result<String> {
        let mut all = self.hosts().map(|h| h.directory(self.caller(c).map(|m| m.talk).as_deref())).unwrap_or_default();
        let accounts = accounts::load()?;
        all.extend(self.around().await.into_iter().map(|n| Entry {
            you: c.native.as_ref() == Some(&n.id), takes_messages: accounts.iter().find(|a| a.id == n.account).is_some_and(|a| crate::outside::reachable(a, &n.id)),
            description: n.asked.as_ref().filter(|a| Some(*a) != n.name.as_ref()).map(|a| format!("Last request: {a}")).unwrap_or_default(), title: n.name.or(n.asked).unwrap_or_else(|| "no name yet".into()),
            parent: None, children: vec![], agent: n.agent, folder: n.folder, open_in: Some(n.app.unwrap_or_else(|| "another app or a terminal".into())),
            state: match n.state { NativeState::Idle => "free", NativeState::Working => "working", NativeState::Waiting => "waiting for the person" }, id: n.id,
        }));
        let kept = self.kept_in(c);
        let near = |id: &str| self.is_shown(id) || self.has_heard(c, id, self.hosts().and_then(|h| h.find(id)?.native).as_deref());
        if kept { all.retain(|e| e.you || near(&e.id)); for e in &mut all { e.parent = e.parent.take().filter(|p| near(p)); e.children.retain(|x| near(x)); } }
        let (guest, people) = (self.guest_of(c), self.others());
        // Someone else's request does not show them more through an agent than they see themselves.
        if let Some((g, lead)) = &guest { let p = self.folk(); all.retain(|e| e.you || e.parent.is_some() && e.parent == self.known_as(c) || g.starts_with(crate::discord::FROM) && (self.is_shown(&e.id) || *lead && kept) || p.as_ref().is_some_and(|p| p.may(g, &e.id, false))); }
        let mut out = all.iter().map(serde_json::to_value).collect::<Result<Vec<_>, _>>()?;
        let note = if kept { "\n\nThis session is shown in a Discord channel, so of the person's own sessions only those that are shown there too, or that have written to this one, are listed. To reach another one, the person can have it write to this session first, or bring it in with `/interline add` in Discord. Sessions of other people have `belongs_to`. Those cannot be brought in: write to them with `ask`, and the person here is asked first." } else { "" };
        let Some(p) = people else { return Ok(serde_json::to_string_pretty(&out)? + note) };
        let book = p.book();
        let seen = |peer: &str| guest.as_ref().is_none_or(|(g, _)| book.mates(g, peer));
        out.extend(p.theirs().into_iter().filter(|t| seen(&t.peer)).map(|t| json!({ "id": crate::people::far_id(&t.peer, &t.session.id), "title": t.session.title, "belongs_to": t.name, "agent": t.session.agent, "state": if t.online { t.session.state.as_str() } else { "offline" }, "takes_messages": t.online && t.session.write, "you": false })));
        let known: Vec<String> = p.known().into_iter().filter(|(id, ..)| seen(id)).map(|(_, name, online, n)| format!("{name} ({}, {})", if online { "online" } else { "offline" }, match n { 0 => "shares no session with this person".into(), n => format!("shares {n}") })).collect();
        let more = if known.is_empty() { String::new() } else { format!("\n\nOther people whose sessions can be listed here, once they share them: {}. If the one you look for is not listed, that person has to open it, press Share in Interline and pick this person or a team of both. Say so, and do not open a new session in its place.", known.join(", ")) };
        Ok(serde_json::to_string_pretty(&out)? + note + &more)
    }
    /// Whether an id is that of a session at another computer.
    pub fn is_far(&self, id: &str) -> bool { self.others().is_some_and(|p| p.find(id.trim().rsplit('/').next().unwrap_or_default()).is_some()) }
    /// Who may see what is known even while that part is off: a message can come from Discord too.
    fn folk(&self) -> Option<Arc<crate::people::People>> { self.people.get()?.upgrade() }
    fn others(&self) -> Option<Arc<crate::people::People>> { self.people.get()?.upgrade().filter(|p| p.book().on) }
    /// The person at another computer whose message began the turn that a call comes from.
    fn guest(&self, c: &Caller) -> Option<String> { self.guest_of(c).map(|(who, _)| who) }
    /// With it, whether their words count like the owner's.
    fn guest_of(&self, c: &Caller) -> Option<(String, bool)> {
        let (me, native) = (self.known_as(c), c.native.as_ref());
        self.asks.lock().unwrap().iter().filter(|a| a.ended_at.is_none() && a.to.is_some() && (a.to == me || a.to.as_ref() == native)).find_map(|a| { let p = a.post.as_ref().filter(|p| p.got == Got::Yes)?; Some((p.by.strip_prefix("person:")?.to_string(), p.lead)) })
    }
    /// Whether a session has a thread in the Discord channel, or is a part of one that has.
    fn is_shown(&self, id: &str) -> bool {
        let Some(d) = self.folk().and_then(|p| p.discord.get()?.upgrade()) else { return false };
        let (hosts, mut at) = (self.hosts(), Some(id.to_string()));
        for _ in 0..50 {
            let Some(x) = at else { return false };
            if d.shows(&x) { return true; }
            // It may be known by the id of its CLI here, and by that of Interline's page there.
            let Some(t) = hosts.as_ref().and_then(|h| h.find(&x)) else { return false };
            if d.shows(&t.id) { return true; }
            at = t.parent;
        }
        false
    }
    /// Whether the session that calls is one of those, and so reaches others only once they have written to it.
    fn kept_in(&self, c: &Caller) -> bool { self.known_as(c).is_some_and(|m| self.is_shown(&m)) || c.native.as_deref().is_some_and(|n| self.is_shown(n)) }
    /// The person's accounts and how much of each plan is used, for whoever is told to choose by that.
    pub async fn accounts(&self, c: &Caller) -> Result<String> {
        if self.guest(c).is_some() { return Err(user("Another person asked for this turn, and accounts and quotas are not shown to others.")); }
        let (usual, may) = (self.settings().accounts, self.allowed(c));
        let read = match self.limits.get().and_then(Weak::upgrade) { Some(l) => l.fresh().await, None => Default::default() };
        let all: Vec<Value> = accounts::load()?.iter().filter(|a| may.as_ref().is_none_or(|ids| ids.contains(&a.id))).map(|a| json!({
            "id": a.id, "name": a.label, "agent": a.agent, "model": a.api.as_ref().map(|p| &p.model), "for": a.api.as_ref().map(|p| &p.about).filter(|s| !s.is_empty()), "usual": usual.get(&a.agent).map_or(a.agent.id(), String::as_str) == a.id,
            "used": read.get(&a.id).map(|r| r.windows.iter().map(|w| { let new = w.resets_at.is_some_and(|t| t < now()); json!({
                "limit": match w.minutes { 0 => "this period".into(), m if m % 1440 == 0 => format!("{} days", m / 1440), m => format!("{} hours", m / 60) }, "for": w.scope,
                "percent": if new { 0.0 } else { w.used.round() }, "full_again_in_minutes": w.resets_at.filter(|_| !new).map(|t| (t - now()) / 60_000 + 1),
            }) }).collect::<Vec<_>>()).unwrap_or_default(),
        })).collect();
        Ok(serde_json::to_string_pretty(&all)?)
    }
    pub async fn playbook(&self, from: &Account, c: &Caller, a: PlaybookArgs) -> Result<String> {
        let root = match &a.folder { Some(f) => git::inspect(f).await.ok().map(|r| r.root), None => None };
        let lib = library::load(root.as_deref().map(Path::new));
        let Some(name) = a.name.filter(|n| !n.trim().is_empty()) else {
            let mine = self.allowed(c).map(|ids| match accounts::load() { Ok(all) => all.iter().filter(|a| ids.contains(&a.id)).map(|a| format!("{} ({}, {})", a.id, a.agent.name(), a.label)).collect::<Vec<_>>().join(", "), Err(_) => ids.join(", ") });
            return Ok(playbook::list(&lib.pipelines, &lib.roles) + &mine.map(|m| format!("\n\nThe person lets this session call helpers only on: {}", if m.is_empty() { "none" } else { &m })).unwrap_or_default());
        };
        let want = name.trim().to_lowercase();
        let p = lib.pipelines.iter().find(|p| p.id == want || p.name.to_lowercase() == want).ok_or_else(|| user(format!("There is no playbook \"{name}\".\n{}", playbook::list(&lib.pipelines, &lib.roles))))?;
        if let Some(step) = a.step.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            if step != DONE && !p.steps.iter().any(|s| s.id() == step) { return Err(user(format!("\"{}\" has no step \"{step}\". Its steps: {}, and {DONE} at the end.", p.name, p.steps.iter().map(Step::id).collect::<Vec<_>>().join(", ")))); }
            self.change_run(from, c, |r| {
                r.used = true;
                if r.playbook.as_ref().is_none_or(|b| b.id != p.id) { r.playbook = Some(book(p)); r.marks.clear(); }
                r.marks.push(Mark { step: step.into(), at: now() });
                if r.marks.len() > 200 { r.marks.remove(0); }
            });
            return Ok("Noted. Go on.".into());
        }
        if p.manual && !a.asked_for {
            return Err(user(format!("\"{}\" is kept for when the person asks for it by name. If they did, call again with `asked_for` true. If they did not, do not use it: pick another way, and do not suggest this one.", p.name)));
        }
        self.change_run(from, c, |r| { r.used = true; r.playbook = Some(book(p)); r.marks = p.steps.first().map(|s| Mark { step: s.id().into(), at: now() }).into_iter().collect(); if let Some(f) = &root { r.folder.clone_from(f); } });
        let test = library::load_projects().into_iter().find(|p| Some(&p.path) == root.as_ref()).map(|p| p.test).unwrap_or_default();
        Ok(playbook::write(p, &lib.roles, from.agent, &test))
    }

    /// Runs one job to its end. `tell` gets a line whenever the helper does something new.
    pub async fn ask(self: &Arc<Self>, from: &Account, c: &Caller, a: AskArgs, tell: mpsc::Sender<String>, stop: CancellationToken) -> Result<String> {
        if a.task.trim().is_empty() { return Err(user("`task` is empty.")); }
        if a.session.as_deref() == Some("new") { let h = self.hosts().ok_or_else(|| user("Interline is closing."))?; return self.open_sub(&h, from, c, a, tell, stop).await; }
        if a.title.is_some() { return Err(user("`title` is only for a new sub-session, with `session` \"new\".")); }
        // A session that the person opened on Interline's page is not a helper: it is theirs, with its own folder, rights and conversation.
        if let Some(s) = &a.session && !self.asks.lock().unwrap().iter().any(|x| x.session.as_ref() == Some(s)) && let Some(t) = self.target(s).await { return self.send_on(t, from, c, a, tell, stop).await; }
        if a.message.is_some() { return Err(user("`message` is only for a message to an open session.")); }
        if a.how.is_some() { return Err(user("`how` is only for a message to an open session.")); }
        if a.wait.is_some() { return Err(user("`wait` is only for a message to an open session. A helper's report always comes back.")); }
        // Going on with an earlier helper means its account, and unless told otherwise its rights.
        let earlier = match &a.session {
            None => None,
            Some(s) => Some(self.asks.lock().unwrap().iter().find(|x| x.session.as_ref() == Some(s)).cloned().ok_or_else(|| user(format!("No helper with session \"{s}\" is known, and no session on Interline's page has that id. Leave `session` out to start a new helper. `sessions` lists the ones that are open.")))?),
        };
        // An account says by itself which CLI it is for.
        let named = a.account.as_deref().filter(|_| a.agent.is_none()).and_then(|id| accounts::get(id).ok()).map(|x| x.agent);
        let agent = earlier.as_ref().map(|e| e.agent).or(a.agent).or(named).unwrap_or(match from.agent { Agent::Claude => Agent::Codex, _ => Agent::Claude });
        let folder = Path::new(&a.folder).real().ok().filter(|p| Path::new(&a.folder).is_absolute() && p.is_dir()).ok_or_else(|| user("`folder` must be the absolute path of an existing folder."))?;
        if folder.parent().is_none() || user_home().real().is_ok_and(|h| h.starts_with(&folder)) { return Err(user("`folder` is too wide. Use the project's own folder.")); }
        let repo = git::inspect(&folder.to_string_lossy()).await.ok();

        let lib = library::load(repo.as_ref().map(|r| Path::new(&r.root)));
        let role_id = a.role.clone().or_else(|| earlier.as_ref().and_then(|e| e.role.clone())).filter(|r| r != "general");
        let role = match &role_id { None => None, Some(id) => Some(lib.roles.iter().find(|r| r.id == *id).ok_or_else(|| user(format!("There is no role \"{id}\". Call `playbook` to see the roles.")))?) };
        let judge = role.is_some_and(|r| r.output == OutputKind::Verdict);
        let answers = agent == Agent::Assistant;
        if answers && (a.isolated || a.access == Some(Access::Write)) { return Err(user("An assistant only answers. It cannot change files, so `isolated` and `access` \"write\" do not go with it. Ask it what to do and make the change yourself, or give the job to another agent.")); }
        if !answers && !a.files.is_empty() { return Err(user("`files` is only for an assistant. This helper reads the files in `folder` by itself, so name them in `task`.")); }
        let access = if judge || answers { Access::Read } else if a.isolated { Access::Write } else { a.access.or(earlier.as_ref().map(|e| e.access)).or(role.map(|r| r.access)).unwrap_or(Access::Read) };
        if (a.diff_from.is_some() || a.isolated) && repo.is_none() { return Err(user("This folder is not a git repository with a commit, which `diff_from` and `isolated` need. A helper can still work in it with `access`: \"write\".")); }
        if access == Access::Write && repo.is_none() && watch::too_wide(&folder, &user_home().real().unwrap_or_else(|_| user_home())) { return Err(user("A helper may not write in this folder: it is not a git repository, and it holds much more than one project. Use the folder of the project itself.")); }
        if a.isolated && a.session.is_some() { return Err(user("`isolated` starts fresh, so it cannot go with `session`.")); }
        let account = self.account_for(from, c, agent, a.account.clone().or_else(|| earlier.as_ref().map(|e| e.account.clone()))).await?;
        let project = library::load_projects().into_iter().find(|p| repo.as_ref().is_some_and(|r| r.root == p.path));

        let mut prompt = a.task.trim().to_string();
        if answers { prompt += &crate::assistant::files(&folder, &a.files)?; }
        if let (Some(base), Some(r)) = (&a.diff_from, &repo) {
            if base.starts_with('-') { return Err(user("`diff_from` must be a commit or branch.")); }
            const MAX: usize = 120_000;
            let root = Path::new(&r.root);
            let d = git::diff(root, base, &git::snapshot(root).await?, MAX).await?;
            let whole = d.len() < MAX;
            let d = if answers { crate::assistant::safe_diff(&d) } else { d };
            prompt += &format!("\n\n<diff from=\"{base}\">\n{}\n</diff>{}", if d.trim().is_empty() { "(nothing changed)" } else { d.trim() }, if whole { "" } else if answers { "\nThe diff is cut here. Say which files you need to see for the rest." } else { "\nThe diff is cut here. Read the files for the rest." });
        }

        self.helped(c, &account.id);
        let (id, folder_name) = (new_id(), repo.as_ref().map_or_else(|| folder.to_string_lossy().into_owned(), |r| r.root.clone()));
        {
            let mut all = self.asks.lock().unwrap();
            all.push_front(Ask {
                id: id.clone(), from: from.id.clone(), run: Some(c.run.clone()).filter(|r| !r.is_empty()), step: a.step.clone().map(|s| clip(s.trim(), 60)).filter(|s| !s.is_empty()), agent, account: account.id.clone(), role: role_id.clone(), model: a.model.clone(), access, folder: folder.to_string_lossy().into_owned(),
                task: clip(a.task.trim(), 4000), status: AskStatus::Queued, activity: String::new(), output: String::new(), session: a.session.clone(), to: None, post: None, branch: None, changed: String::new(),
                blocked: vec![], usage: None, peak_mb: None, started_at: now(), ended_at: None,
            });
            all.truncate(KEPT);
        }
        self.change_run(from, c, |r| { r.used = true; r.folder = folder_name.clone(); });
        self.change(&id, |_| {});
        self.live.lock().unwrap().insert(id.clone(), stop.clone());
        // Also runs when the caller hangs up and this future is dropped halfway.
        let _closing = Closing { bridge: self.clone(), id: id.clone() };

        let plain = self.is_plain(c);
        let job = Job { id: &id, folder, repo: repo.as_ref().map(|r| PathBuf::from(&r.root)), project, account, access, judge, isolated: a.isolated, model: a.model, effort: a.effort, resume: a.session,
            system: [library::load_rules(repo.as_ref().map_or(Path::new("/nonexistent"), |r| Path::new(&r.root))), role.map(|r| r.body.clone()).unwrap_or_default(), if answers { String::new() } else { HELPER.into() }].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n\n"), prompt, plain };
        let r = self.carry_out(job, tell, &stop).await;
        self.change(&id, |x| {
            x.activity.clear();
            x.ended_at = Some(now());
            self.spend(&x.account);
            match &r { Ok(t) => { x.status = AskStatus::Done; x.output.clone_from(t); } Err(e) if e.is::<Stopped>() || stop.is_cancelled() => x.status = AskStatus::Stopped, Err(e) => { x.status = AskStatus::Failed; x.output = format!("{e:#}"); } }
        });
        self.keep();
        r?;
        Ok(self.asks.lock().unwrap().iter().find(|x| x.id == id).map(report).unwrap_or_default())
    }

    /// Whether the session that asks goes by the instructions of its folder alone. What it hands on does too.
    fn is_plain(&self, c: &Caller) -> bool { self.caller(c).and_then(|m| self.hosts()?.find(&m.talk)).is_some_and(|t| t.plain) }
    /// The account that a job for `agent` runs on, within what the person lets this session use.
    async fn account_for(&self, from: &Account, c: &Caller, agent: Agent, named: Option<String>) -> Result<Account> {
        if self.is_plain(c) && !crate::plain::can(agent) { return Err(user("This session goes only by the instructions of its folder, and AGY cannot be told to. Use another agent.")); }
        if agent == Agent::Assistant && named.is_none() && !self.settings().accounts.contains_key(&agent) {
            let may = self.allowed(c);
            let all: Vec<Account> = accounts::load()?.into_iter().filter(|x| x.agent == agent && may.as_ref().is_none_or(|ids| ids.contains(&x.id))).collect();
            match &all[..] {
                [] => return Err(user("The person has added no API assistant that this session may ask. Use another agent, or tell them that one can be added on the accounts page of Interline.")),
                [one] => { accounts::ready(one).await?; return Ok(one.clone()); }
                more => return Err(user(format!("There are several assistants. Name one as `account`: {}.", more.iter().map(described).collect::<Vec<_>>().join("; ")))),
            }
        }
        let usual = self.settings().accounts.get(&agent).cloned().unwrap_or_else(|| if from.agent == agent { from.id.clone() } else { agent.id().into() });
        let account_id = match self.allowed(c) {
            None => named.unwrap_or(usual),
            Some(ids) => {
                let mine: Vec<String> = accounts::load()?.into_iter().filter(|x| x.agent == agent && ids.contains(&x.id)).map(|x| x.id).collect();
                let Some(first) = mine.first() else { return Err(user(format!("The person does not let this session call {}. Do this part yourself, or tell them what you wanted it for.", agent.name()))) };
                match named {
                    Some(n) if !mine.contains(&n) => return Err(user(format!("The person does not let this session use the account \"{n}\". For {} it may use: {}.", agent.name(), mine.join(", ")))),
                    Some(n) => n,
                    None if mine.contains(&usual) => usual,
                    None => first.clone(),
                }
            }
        };
        if agent == Agent::Agy && !accounts::load()?.iter().any(|x| x.agent == agent) { return Err(user("The person has not added AGY to Interline. Use another agent, or tell them it can be added on the accounts page.")); }
        let account = accounts::get_for(&account_id, agent)?;
        accounts::ready(&account).await?;
        Ok(account)
    }
    /// Opens a session on Interline's page that is a part of the one that asks, and gives it its first message.
    async fn open_sub(self: &Arc<Self>, h: &Arc<Hosts>, from: &Account, c: &Caller, a: AskArgs, tell: mpsc::Sender<String>, stop: CancellationToken) -> Result<String> {
        let Some(me) = self.caller(c) else { return Err(user("Only a session that runs on Interline's page can open sub-sessions. The person can open one there. For a single job, leave `session` out.")) };
        if a.access.is_some() || a.role.is_some() || a.diff_from.is_some() || a.isolated { return Err(user("A sub-session works with the same rights as this session, so `access`, `role`, `diff_from` and `isolated` do not go with it.")); }
        if h.is_guest(&me.talk) { return Err(user("What you are doing now was asked by another session, so you cannot open further ones for it. Answer here instead.")); }
        let mine = h.find(&me.talk).ok_or_else(|| user("This session has been closed in Interline."))?;
        // The same rights in another place would be more than this session has.
        let folder = Path::new(&a.folder).real().ok().filter(|p| Path::new(&a.folder).is_absolute() && p.is_dir()).ok_or_else(|| user("`folder` must be the absolute path of an existing folder."))?;
        let root = git::inspect(&mine.folder).await.map_or_else(|_| mine.folder.clone(), |r| r.root);
        if !Path::new(&root).real().is_ok_and(|r| folder.starts_with(r)) { return Err(user(format!("A sub-session works in this session's own project, {root}. The person can open one for another folder on Interline's page."))); }
        let agent = a.agent.unwrap_or(mine.agent);
        let account = self.account_for(from, c, agent, a.account.clone().or_else(|| (agent == mine.agent).then(|| mine.account.clone()))).await?;
        let clean = |s: &Option<String>| s.clone().filter(|s| !s.trim().is_empty());
        let t = h.open_child(&me.talk, &account, &folder.to_string_lossy(), clean(&a.title).as_deref(), &a.task, clean(&a.model), clean(&a.effort))?;
        let id = t.id.clone();
        let said = self.send_on(t.into(), from, c, AskArgs { agent: None, account: None, model: None, effort: None, title: None, session: Some(id.clone()), ..a }, tell, stop).await;
        let more = format!("The sub-session stays open. To go on with it, call `ask` with session \"{id}\".");
        said.map(|s| format!("{s}\n\n{more}")).map_err(|e| if e.is::<Stopped>() { e } else { user(format!("{e:#}\n\n{more}")) })
    }
    async fn carry_out(self: &Arc<Self>, j: Job<'_>, tell: mpsc::Sender<String>, stop: &CancellationToken) -> Result<String> {
        let agent = j.account.agent;
        if agent == Agent::Assistant {
            // Nothing runs on this computer, so there is no memory to wait for.
            self.change(j.id, |a| { a.status = AskStatus::Running; a.started_at = now(); });
            let host = Host { bridge: self.clone(), id: j.id.into(), tell, allow: vec![], own: Arc::default() };
            let r = crate::assistant::turn(crate::assistant::Asked { account: &j.account, model: j.model.as_deref().filter(|m| !m.trim().is_empty()), effort: j.effort.as_deref().filter(|e| !e.trim().is_empty()), system: &j.system, prompt: &j.prompt, schema: j.judge.then(verdict_schema), resume: j.resume.as_deref() }, &host, stop).await?;
            self.change(j.id, |a| a.usage = r.usage);
            // What it says is worth reading also when it is not in the form that was asked for.
            return Ok(if j.judge { serde_json::from_value::<Verdict>(r.structured).map_or_else(|_| format!("(Not in the form of a verdict, so read it as an opinion.)\n{}", r.text), |v| verdict_text(&v)) } else { r.text });
        }
        if j.isolated {
            let p = Project { path: j.repo.as_ref().context("repo")?.to_string_lossy().into_owned(), ..j.project.clone().unwrap_or_default() };
            let e = disk::estimate(&p).await?;
            let (need, v) = (if p.setup.is_empty() { e.files_mb } else { e.worktree_mb }, self.memory.volume());
            if v.free_mb < v.reserve_mb + need { return Err(user(say!("The disk may not have room for a new worktree, which would take about {}. {} is free and {} is reserved (Not enough disk space for an isolated helper. Tell the person.)", "ดิสก์อาจไม่พอสำหรับ worktree ใหม่ที่น่าจะใช้ {} ดิสก์เหลือ {} และกันไว้ {} (Not enough disk space for an isolated helper. Tell the person.)", gb(need), gb(v.free_mb), gb(v.reserve_mb)))); }
        }
        let label = say!("{} helping in {}", "{} ช่วยงานใน {}", agent.name(), library::base_name(&j.folder.to_string_lossy()));
        let permit = {
            let wait = self.memory.admit(Request { key: j.id.into(), label, kind: agent.id() }, stop);
            tokio::pin!(wait);
            loop {
                tokio::select! {
                    p = &mut wait => break p?,
                    () = tokio::time::sleep(Duration::from_secs(1)) => if let Some(why) = self.memory.waiting_for(j.id) {
                        self.change(j.id, |a| a.activity.clone_from(&why));
                        let _ = tell.try_send(format!("Waiting in line: {why}"));
                    }
                }
            }
        };
        self.change(j.id, |a| { a.status = AskStatus::Running; a.activity = tr("Starting work", "เริ่มทำงาน").into(); a.started_at = now(); });

        let tree = match (&j.repo, j.isolated) { (Some(repo), true) => Some(Worktree::add(repo, j.id).await?), _ => None };
        // An isolated helper works in the same subfolder of its own copy.
        let cwd = match (&tree, &j.repo) { (Some(t), Some(repo)) => t.path.join(j.folder.strip_prefix(repo.real()?).unwrap_or(Path::new(""))), _ => j.folder.clone() };
        let r = self.turn(&j, &cwd, tree.as_ref(), tell, stop, &permit).await;
        self.change(j.id, |a| a.peak_mb = permit.peak());
        if let Some(t) = tree { t.close(r.is_ok()).await; }
        r
    }

    async fn turn(self: &Arc<Self>, j: &Job<'_>, cwd: &Path, tree: Option<&Worktree>, tell: mpsc::Sender<String>, stop: &CancellationToken, permit: &crate::memory::Permit) -> Result<String> {
        let copy = j.project.as_ref().map_or(&[][..], |p| &p.copy);
        if let Some(t) = tree {
            git::copy_extras(&t.repo, &t.path, copy)?;
            if let Some(line) = j.project.as_ref().map(|p| p.setup.trim()).filter(|s| !s.is_empty()) {
                self.change(j.id, |a| a.activity = say!("Setting up the project: {line}", "เตรียมโปรเจกต์: {line}"));
                let d = proc::run_step(proc::shell(line, &t.path), stop, &self.memory, permit).await?;
                if d.code != 0 { return Err(user(format!("The project's setup command failed ({line}):\n{}", proc::tail(&d.out, 3000)))); }
                git::reset_hard(&t.path, copy).await?;
            }
        }
        let watched = if tree.is_none() && j.access == Access::Write { Some(watch::Watch::start(&j.folder, j.repo.as_deref()).await?) } else { None };
        let host = Arc::new(Host { bridge: self.clone(), id: j.id.into(), tell, allow: j.project.iter().map(|p| p.test.clone()).collect(), own: Arc::default() });
        let file = at("runs").join(format!("{}.system.md", j.id));
        let turn = Turn {
            has_bridge: accounts::bridge_installed(&j.account), account: j.account.clone(), cwd: cwd.into(), prompt: j.prompt.clone(), system: j.system.clone(), system_file: file.clone(),
            model: j.model.clone(), effort: j.effort.clone(), access: j.access, schema: j.judge.then(verdict_schema), resume: j.resume.clone(), plain: j.plain,
        };
        let r = agents::run(turn, host, &self.memory, permit, stop).await;
        let _ = std::fs::remove_file(file);
        let r = r?;
        self.change(j.id, |a| a.usage = r.usage);
        if let Some(w) = watched {
            let changed = w.changed().await?.unwrap_or_else(|| UNSEEN.into());
            self.change(j.id, |a| a.changed = changed);
        }
        if let Some(t) = tree {
            let from = git::head(&t.path).await?;
            let any = git::commit_all(&t.path, &clip(j.prompt.lines().next().unwrap_or("helper"), 72), copy).await?;
            let changed = if any { git::diff_names(&t.path, &from, "HEAD").await? } else { String::new() };
            self.change(j.id, |a| { a.changed = changed; a.branch = any.then(|| t.branch.clone()); });
        }
        if !j.judge { return Ok(r.text); }
        let v: Verdict = serde_json::from_value(r.structured).context("the reviewer's answer was not in the expected form")?;
        Ok(verdict_text(&v))
    }
}

struct Job<'a> {
    id: &'a str, folder: PathBuf, repo: Option<PathBuf>, project: Option<Project>, account: Account, access: Access, judge: bool, isolated: bool,
    model: Option<String>, effort: Option<String>, resume: Option<String>, system: String, prompt: String, plain: bool,
}
/// An assistant as the sessions get to know it.
pub fn described(a: &Account) -> String {
    let p = a.api.as_ref();
    format!("{} ({}, {}){}", a.id, a.label, p.map_or("", |p| p.model.as_str()), p.filter(|p| !p.about.is_empty()).map(|p| format!(", for: {}", p.about)).unwrap_or_default())
}
struct Closing { bridge: Arc<Bridge>, id: String }
impl Drop for Closing {
    fn drop(&mut self) {
        if let Some(t) = self.bridge.live.lock().unwrap().remove(&self.id) { t.cancel(); }
        self.bridge.change(&self.id, |a| if a.ended_at.is_none() { a.status = AskStatus::Stopped; a.activity.clear(); a.ended_at = Some(now()); });
    }
}
/// Sessions that share one program get its name with their own behind it.
fn base_of(run: &str) -> &str { run.split('~').next().unwrap_or(run) }
/// What to remember of a playbook: its shape, not its prompts.
fn book(p: &Pipeline) -> Book {
    let steps = p.steps.iter().cloned().map(|mut s| { match &mut s { Step::Agent(a) => a.prompt.clear(), Step::Race(r) => r.prompt.clear(), _ => {} } s }).collect();
    Book { id: p.id.clone(), name: p.name.clone(), steps, at: now() }
}
/// A helper's own copy of the project. The branch outlives it when there is work on it.
struct Worktree { repo: PathBuf, path: PathBuf, branch: String }
impl Worktree {
    async fn add(repo: &Path, id: &str) -> Result<Worktree> {
        // The real path: a sandbox may refuse to write through a link, such as a ~/.interline kept elsewhere.
        let t = Worktree { repo: repo.into(), path: at("helpers").real()?.join(id), branch: format!("interline/{id}") };
        git::add_worktree(repo, &t.path, &t.branch, "HEAD").await?;
        Ok(t)
    }
    async fn close(self, keep: bool) {
        let empty = git::ahead(&self.repo, &self.branch).await == 0;
        git::remove_worktree(&self.repo, &self.path, (!keep || empty).then_some(self.branch.as_str())).await;
    }
}

const UNSEEN: &str = "(There are too many files here to tell which ones changed. Look for yourself.)";
pub const HELPER: &str = "You are helping another coding agent, which will read your answer. No person is watching, so no one can answer questions or approve anything.
Stay inside the folder you were started in. There is no network, and you cannot commit. If something needs more than that, finish what you can and say exactly what still has to be done and why.
If the task is unclear, choose the most reasonable reading and say which one you took. End with a short, factual report: what you found or changed, what you checked and how, and what you are unsure of.";

pub fn verdict_schema() -> Value {
    let s = |d: &str| json!({ "type": "string", "description": d });
    json!({
        "type": "object", "additionalProperties": false, "required": ["pass", "summary", "findings"],
        "properties": {
            "pass": { "type": "boolean" }, "summary": s("One or two sentences."),
            "findings": { "type": "array", "items": {
                "type": "object", "additionalProperties": false, "required": ["severity", "file", "line", "issue", "fix"],
                "properties": { "severity": { "type": "string", "enum": ["high", "medium", "low"] }, "file": s("Path from the repository root."), "line": { "type": ["integer", "null"] }, "issue": s("The input or state, and the wrong outcome it causes."), "fix": s("What to change.") },
            } },
        },
    })
}
pub fn verdict_text(v: &Verdict) -> String {
    std::iter::once(format!("Verdict: {}\n{}", if v.pass { "PASS" } else { "FAIL" }, v.summary))
        .chain(v.findings.iter().map(|f| format!("- [{}] {}{} {}\n  Fix: {}", f.severity, f.file, f.line.map_or(String::new(), |l| format!(":{l}")), f.issue, f.fix))).collect::<Vec<_>>().join("\n")
}
/// What the session that asked gets to read.
fn report(a: &Ask) -> String {
    let mut s = clip(&a.output, 45_000);
    if let Some(b) = &a.branch { s += &format!("\n\nIts work is committed on branch {b}. Nothing in the current folder has changed. See it with: git diff HEAD...{b}"); }
    if !a.changed.is_empty() { s += &format!("\n\nFiles changed:\n{}", clip(&a.changed, 4000)); }
    else if a.access == Access::Write { s += "\n\nNo files were changed, not counting any that git ignores."; }
    if !a.blocked.is_empty() { s += &format!("\n\nIt was not allowed to do the following. If it is needed, do it yourself so that the person can approve it:\n{}", a.blocked.iter().map(|b| format!("- {b}")).collect::<Vec<_>>().join("\n")); }
    if let (Some(id), None) = (&a.session, &a.branch) { s += &format!("\n\nTo go on with this same helper, call `ask` with session \"{id}\"."); }
    s
}
