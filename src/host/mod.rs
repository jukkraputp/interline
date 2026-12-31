//! Sessions the person runs from Interline's own page. Each one is the vendor's CLI, spoken to in its
//! machine protocol, with the person's settings, tools and bridge. The program behind a quiet session
//! is closed after a while to give its memory back, and picks up again with the next message.
mod acp;
pub mod calls;
mod claude;
pub mod cloud;
mod codex;
pub mod history;
pub mod directory;
pub mod letters;
pub mod line;
pub mod models;
pub mod trail;

use crate::paths::Real;
use crate::lang::tr;
use crate::say;
use crate::marks::{Needs, asks};
use crate::accounts;
use crate::agents::{Say, writer};
use crate::bridge::{Bridge, Hosted, new_id, now};
use crate::error::user;
use crate::habits;
use crate::paths::{HOME, at, write_atomic};
use crate::proc::{self, clip, headline};
use crate::types::*;
use anyhow::{Context, Result};
use serde::Deserialize;
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::sync::mpsc;

/// How long a session may sit still before its program is closed.
const QUIET: Duration = Duration::from_secs(600);
const ITEMS_KEPT: usize = 600;
const DAY: u64 = 24 * 3_600_000;
/// Said for the person, and shown as said, when a session goes on after its quota ran out.
fn go_on() -> &'static str { tr("Go on from where you were (sent by Interline after the quota was reset)", "ทำต่อจากที่ค้างไว้ (Interline ส่งให้เองหลังโควตารีเซ็ต)") }
/// What the person sends with one press to a session that hung.
fn again() -> &'static str { tr("Go on from where you were. If a message has not been answered yet, answer it first", "ทำต่อจากที่ค้างไว้ ถ้ามีข้อความที่ยังไม่ได้ตอบ ให้ตอบก่อน") }
const TALKS_KEPT: usize = 40;
/// A program that was told to stop and has not by then is ended. The conversation is in its record.
fn patience() -> Duration { wait("INTERLINE_STOP_MS", 8_000) }
/// After this long without a word in the middle of a turn, and with no step under way, the person is told.
fn silence() -> Duration { wait("INTERLINE_SILENT_MS", 180_000) }
fn wait(var: &str, usual: u64) -> Duration { Duration::from_millis(std::env::var(var).ok().and_then(|v| v.parse().ok()).unwrap_or(usual)) }
/// Whether a line has to do with the work. Both CLIs also speak up about other things from time to time.
fn at_work(m: &Value) -> bool { m["type"] != "keep_alive" && !m["method"].as_str().is_some_and(|n| ["account/", "app/", "mcpServer/startupStatus", "remoteControl/", "skills/", "fs/", "project/"].iter().any(|p| n.starts_with(p))) }

/// What a line from a CLI means for the session.
pub enum Change {
    Native(String),
    Item(Item),
    /// How a tool call ended: its id, what it printed and whether it worked.
    Ended(String, String, bool),
    /// Pictures that a step brought back.
    Shown(String, Vec<String>),
    /// More of the answer that is being written.
    Words(String),
    /// It cannot reach its model, and tries again.
    Snag(String),
    Ask(Pending),
    /// A question the CLI no longer needs an answer to.
    Unask(String),
    /// Work that goes on beside the conversation, as it stands now.
    Job(Job),
    /// More of what a background command printed.
    Printed(String, String),
    Mode(Mode),
    /// The model it runs on, by its full name.
    Using(String),
    /// How hard it thinks now.
    Effort(Option<String>),
    /// What the person may want to say next.
    Suggest(String),
    /// The name that the CLI has for it.
    Title(String),
    /// It will not work this way: the mode it goes on in, and why.
    Refused(Mode, String),
    /// It would not change to another model: the one it stays with, and why.
    Kept(Option<String>, String),
    /// The quota is used up until then, in ms. Zero when it was not said. The end of the turn follows.
    Full(u64),
    Done(Option<String>),
}
/// What the person decided about a `Pending`.
#[derive(Debug, Default, Deserialize)]
pub struct Answer {
    pub id: String,
    #[serde(default)] pub yes: bool,
    /// Do not ask about this again in this session.
    #[serde(default)] pub always: bool,
    /// Nor in any other session of this folder.
    #[serde(default)] pub here: bool,
    /// Said with a no: what to do instead.
    #[serde(default)] pub note: String,
    /// What goes with it, as files that were attached here.
    #[serde(default)] pub files: Vec<String>,
    /// Question to chosen answers.
    #[serde(default)] pub answers: HashMap<String, Vec<String>>,
    /// With a yes to a plan: how to go on.
    #[serde(default)] pub mode: Option<Mode>,
}
/// One CLI's side of a session.
trait Driver: Send {
    fn begin(&mut self, say: &Say);
    fn send(&mut self, text: &str, say: &Say);
    fn stop(&mut self, say: &Say);
    fn mode(&mut self, m: Mode, say: &Say);
    fn model(&mut self, m: &str, say: &Say);
    fn effort(&mut self, e: Option<&str>, say: &Say);
    fn answer(&mut self, a: &Answer, say: &Say);
    /// Stops one job and leaves the rest of the session alone.
    fn stop_job(&mut self, id: &str, say: &Say);
    /// What the person allows for good in this folder, for a CLI that would else say no by itself before anyone is asked.
    fn allow(&mut self, _rules: &[String], _say: &Say) {}
    /// Has the CLI keep this name.
    fn name(&mut self, _title: &str, _say: &Say) {}
    fn line(&mut self, m: Value, say: &Say) -> Vec<Change>;
    /// What came of the last thing the person did, where that is known at once.
    fn late(&mut self) -> Vec<Change> { vec![] }
    /// The program is no use any more, and the next message needs a new one.
    fn gone(&self) -> bool { false }
}

enum Do { Send(String), Stop, Answer(Answer), Mode(Mode), Model(String), Effort(Option<String>), StopJob(String), Name(String), Close }
struct Live { talk: Talk, items: Option<VecDeque<Item>>, words: String, printed: HashMap<String, String>, /** The person has told it to stop. */ halted: bool, tx: Option<mpsc::UnboundedSender<Do>>,
    /// Another session asked for what it does now. How many turns have ended, how often the person stopped it, and the line of messages for it.
    guest: bool, /** The turn is of someone whose requests the person answers one by one, whatever they have allowed for good. */ capped: bool, turns: u64, stops: u64, line: Arc<tokio::sync::Mutex<()>>, /** The last line of the conversation when the last turn ended. */ end: String }
impl Live { fn new(talk: Talk, items: Option<VecDeque<Item>>) -> Live { Live { talk, items, words: String::new(), printed: HashMap::new(), halted: false, tx: None, guest: false, capped: false, turns: 0, stops: 0, line: Arc::default(), end: String::new() } } }
pub struct Hosts { bridge: Arc<Bridge>, all: Mutex<HashMap<String, Live>> }

#[derive(Deserialize)]
pub struct NewTalk { /** On the maker's computers, and there in this saved environment of Codex. */ #[serde(default)] pub cloud: Option<String>, /** One that runs there already. */ #[serde(default)] pub link: String, /** By the instructions of its folder alone. */ #[serde(default)] pub plain: bool, pub agent: Agent, #[serde(default)] pub account: Option<String>, pub folder: String, pub text: String, #[serde(default)] pub files: Vec<String>, #[serde(default)] pub mode: Mode, #[serde(default)] pub model: Option<String>, #[serde(default)] pub effort: Option<String>, #[serde(default)] pub helpers: Option<Vec<String>>, #[serde(default)] pub parent: Option<String> }

/// A command as a rule, when it is short enough to be looked at.
fn run_rule(c: &str) -> Option<String> { (!c.trim().is_empty() && c.len() <= 500 && !c.contains(char::is_control)).then(|| format!("run:{}", c.trim())) }
pub fn simple_prefix(command: &str, prefix: &str) -> bool { crate::agents::allowed_by_prefix(command, [prefix]) }
/// Where sessions that were given no folder work, each in one of its own. The page knows it by this name.
pub const NO_FOLDER: &str = "no-folder";

impl Hosts {
    pub fn new(bridge: Arc<Bridge>) -> Arc<Hosts> {
        let old: Vec<Talk> = std::fs::read_to_string(at("talks.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        // One that was at work had no chance to say how it ended.
        let all = old.into_iter().map(|mut t| { if t.state != TalkState::Idle && !t.away { t.needs = Some(Needs::Cut); t.trail.end(t.last_at); } (t.id.clone(), Live::new(Talk { state: TalkState::Idle, pending: vec![], ..t }, None)) }).collect();
        let h = Arc::new(Hosts { bridge, all: Mutex::new(all) });
        h.tell_natives();
        let _ = h.bridge.hosts.set(Arc::downgrade(&h));
        h
    }
    pub fn list(&self) -> Vec<Talk> {
        let mut v: Vec<Talk> = self.all.lock().unwrap().values().map(|l| l.talk.clone()).collect();
        v.sort_by_key(|t| std::cmp::Reverse(t.last_at));
        v
    }
    pub fn busy(&self) -> usize { self.all.lock().unwrap().values().filter(|l| l.talk.state != TalkState::Idle || l.talk.jobs.iter().any(Job::running)).count() }
    fn get(&self, id: &str) -> Result<Talk> { self.all.lock().unwrap().get(id).map(|l| l.talk.clone()).ok_or_else(|| user(tr("This session was not found", "ไม่พบ session นี้"))) }
    fn save(&self) {
        let list: Vec<Talk> = self.list().into_iter().take(TALKS_KEPT).collect();
        if let Err(e) = serde_json::to_string(&list).map_err(Into::into).and_then(|t| write_atomic(&at("talks.json"), &t)) { eprintln!("{}", say!("Could not save the list of sessions: {e}", "บันทึกรายการ session ไม่ได้: {e}")); }
        self.tell_natives();
    }
    /// The watcher must not list these a second time, and a call for a helper goes by what is set here.
    fn tell_natives(&self) { self.bridge.host(self.all.lock().unwrap().values().map(|l| Hosted { talk: l.talk.id.clone(), native: l.talk.native.clone().filter(|_| l.talk.fork_from.is_none()), pid: l.talk.pid, helpers: l.talk.helpers.clone() }).collect()); }

    /// The conversation so far, and the part of the answer that is still being written.
    pub fn read(&self, id: &str) -> Result<(Vec<Item>, String)> {
        let t = self.get(id)?;
        if let Some(l) = self.all.lock().unwrap().get(id) && let Some(i) = &l.items { return Ok((i.iter().cloned().collect(), l.words.clone())); }
        let items = self.recall(&t);
        if t.away { return Ok((items, String::new())); } // it grows without this page hearing of it
        let mut all = self.all.lock().unwrap();
        let l = all.get_mut(id).ok_or_else(|| user(tr("This session was not found", "ไม่พบ session นี้")))?;
        Ok((l.items.get_or_insert_with(|| items.into()).iter().cloned().collect(), l.words.clone()))
    }
    /// Brings an earlier conversation in where only the CLI itself can tell it, which takes a moment.
    pub async fn bring(&self, id: &str) -> Result<()> {
        static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let t = self.get(id)?;
        if t.agent != Agent::Agy { return Ok(()); }
        let _one = ONE.lock().await;
        let empty = || self.all.lock().unwrap().get(id).is_some_and(|l| l.items.is_none() && l.tx.is_none());
        let Some(n) = t.native.as_ref().filter(|_| empty()) else { return Ok(()) };
        let items = acp::recall(&accounts::get(&t.account)?, n, &t.folder).await.unwrap_or_else(|e| vec![Item::note(&new_id(), &say!("Could not read the earlier conversation from AGY: {e:#}", "อ่านบทสนทนาก่อนหน้าจาก AGY ไม่ได้: {e:#}"))]);
        if empty() && let Some(l) = self.all.lock().unwrap().get_mut(id) { l.items = Some(items.into()); }
        Ok(())
    }
    fn recall(&self, t: &Talk) -> Vec<Item> {
        if t.cloud.is_some() { return cloud::recall(&t.id); }
        t.fork_from.as_ref().or(t.native.as_ref()).and_then(|n| history::read(&accounts::get(&t.account).ok()?, n, &t.folder)).unwrap_or_default().into_iter()
            // Nothing runs it any more, so a step without an end never got to one. One that moved to its own app may well be at it.
            .map(|mut i| { if i.state == StepState::Running && !t.away { i.state = StepState::Failed; } i }).collect()
    }

    pub async fn start(self: &Arc<Self>, n: NewTalk) -> Result<String> {
        let text = crate::files::with(&n.text, &n.files)?;
        let linked = n.cloud.is_some() && !n.link.trim().is_empty();
        if n.cloud.is_some() && !n.files.is_empty() { return Err(user(tr("Files on this computer cannot go to a cloud session. Put them in the repo, or paste the text", "ส่งไฟล์ในเครื่องไปที่ cloud session ไม่ได้ ใส่ไว้ใน repo หรือวางเป็นข้อความแทน"))); }
        if text.is_empty() && !linked { return Err(user(tr("Type what you want done first", "พิมพ์สิ่งที่อยากให้ทำก่อน"))); }
        // Without a folder it gets an empty one of its own, so that it starts among nobody's files.
        let place = if n.folder.is_empty() { at(NO_FOLDER).join(new_id()) } else { PathBuf::from(&n.folder) };
        if !n.folder.is_empty() && !place.is_dir() { return Err(user(say!("The folder {} was not found", "ไม่พบโฟลเดอร์ {}", n.folder))); }
        if let Some(p) = &n.parent { self.get(p).map_err(|_| user(tr("The session above this one is closed", "session หลักปิดไปแล้ว")))?; }
        if n.agent == Agent::Assistant { return Err(accounts::only_answers()); }
        let account = accounts::get_for(n.account.as_deref().unwrap_or(n.agent.id()), n.agent)?;
        accounts::ready(&account).await?;
        if n.cloud.is_some() {
            Hosts::fit(&account)?;
            if linked && cloud::id_in(n.agent, &n.link).is_none() { return Err(user(tr("There is no session in this link. Copy the link of the session from the web page", "ไม่พบ session ในลิงก์นี้ คัดลอกลิงก์ของ session จากหน้าเว็บ"))); }
            if n.agent == Agent::Claude && !linked && n.folder.is_empty() { return Err(user(tr("Pick the project folder first. The cloud session works on the repo of that folder", "เลือก folder ของโปรเจกต์ก่อน cloud session จะทำงานกับ repo ของ folder นั้น"))); }
        }
        if n.folder.is_empty() { std::fs::create_dir_all(&place)?; }
        let folder = place.real()?;
        let helpers = n.helpers.clone();
        // What someone else asked for is named after their words, not after what is written around them.
        let theirs = letters::unwrap(&n.text).map(|(_, t)| t);
        let id = self.add(&account, &folder.to_string_lossy(), if n.text.trim().is_empty() { if linked { tr("Cloud session", "cloud session") } else { tr("Attachments", "ไฟล์แนบ") } } else { theirs.as_deref().unwrap_or(&n.text) }, n.helpers, (n.mode, n.model.filter(|m| !m.trim().is_empty()), n.effort.filter(|e| !e.trim().is_empty())), None);
        if !n.folder.is_empty() { for f in [n.folder.as_str(), &folder.to_string_lossy()] { habits::note(f, account.agent, &account.id, &helpers); } }
        if n.parent.is_some() { self.put_under(&id, n.parent)?; }
        if n.plain { self.change(&id, |t| t.plain = true); self.save(); }
        if let Some(env) = n.cloud {
            self.change(&id, |t| { t.cloud = Some(Cloud { env, ..Cloud::default() }); t.mode = Mode::Auto; });
            self.save();
            if linked {
                if let Err(e) = self.connect(&id, &n.link) { self.close(&id); return Err(e); }
                if text.is_empty() { return Ok(id); }
            } else if n.agent == Agent::Claude {
                // Its CLI begins one only in a terminal, where it may ask the person something first.
                self.item(&id, Item::user(&text));
                self.change(&id, |t| { t.state = TalkState::Working; t.doing = Some(tr("Starting it in the cloud", "กำลังเริ่มบน cloud").into()); });
                return Ok(id);
            }
        }
        self.send(&id, text)?;
        Ok(id)
    }
    /// Goes on from a session that is open somewhere else, as a copy. The other one is not touched.
    pub fn fork(self: &Arc<Self>, native: &str) -> Result<String> {
        let n = self.bridge.sessions().into_iter().find(|n| n.id == native).ok_or_else(|| user(tr("This session is closed, or can no longer be seen", "session นี้ปิดไปแล้ว หรือมองไม่เห็นแล้ว")))?;
        let a = accounts::full(&n.account)?;
        let id = self.add(&a, &n.folder, n.name.as_deref().or(n.asked.as_deref()).unwrap_or(tr("Copy", "แยกมาทำต่อ")), None, (Mode::Auto, None, None), Some(native.into()));
        if n.name.is_some() { self.change(&id, |t| t.naming = Some(Naming::Mine)); self.save(); }
        Ok(id)
    }
    fn add(&self, a: &Account, folder: &str, about: &str, helpers: Option<Vec<String>>, (mode, model, effort): (Mode, Option<String>, Option<String>), fork_from: Option<String>) -> String {
        let id = new_id();
        let talk = Talk { cloud: None, plain: false, id: id.clone(), agent: a.agent, account: a.id.clone(), folder: folder.into(), title: headline(about, 100), mode, model, helpers, queue: vec![], helped: vec![], using: None, effort, using_effort: None, state: TalkState::Idle, native: None, fork_from, pending: vec![], doing: None, pid: None, quiet: None, snag: None, jobs: vec![], away: false, suggestion: None, needs: None, error: None, full: None, go_on: None, about: String::new(), recent: String::new(), parent: None, opened_by: None, naming: Some(Naming::Open), trail: Default::default(), created_at: now(), last_at: now() };
        let items = if talk.fork_from.is_some() { None } else { Some(VecDeque::new()) };
        self.bridge.push(&Push::Talk { talk: &talk });
        self.all.lock().unwrap().insert(id.clone(), Live::new(talk, items));
        self.save();
        id
    }

    /// Hands something to the session's program. Only a message starts one that is not running:
    /// anything else has nothing to act on.
    fn hand(self: &Arc<Self>, id: &str, what: Do) -> Result<()> {
        let mut all = self.all.lock().unwrap();
        let l = all.get_mut(id).ok_or_else(|| user(tr("This session was not found", "ไม่พบ session นี้")))?;
        let what = match &l.tx { Some(tx) => match tx.send(what) { Ok(()) => return Ok(()), Err(e) => e.0 }, None => what };
        let Do::Send(_) = what else { return Err(user(tr("This session is not doing anything", "session นี้ไม่ได้กำลังทำอะไรอยู่"))) };
        self.spawn(id, l, what);
        Ok(())
    }
    fn spawn(self: &Arc<Self>, id: &str, l: &mut Live, first: Do) {
        let (tx, rx) = mpsc::unbounded_channel();
        let _ = tx.send(first);
        l.tx = Some(tx);
        tokio::spawn(self.clone().run(id.to_string(), l.talk.clone(), rx));
    }
    pub fn send(self: &Arc<Self>, id: &str, text: String) -> Result<()> {
        let text = text.trim().to_string();
        if text.is_empty() { return Err(user(tr("There is nothing typed yet", "ยังไม่ได้พิมพ์อะไร"))); }
        self.back(id)?;
        self.read(id)?; // brings the earlier conversation in before the first new line
        self.item(id, Item::user(&text));
        self.change(id, |t| { t.state = TalkState::Working; t.error = None; t.needs = None; t.suggestion = None; t.full = None; });
        if let Some(l) = self.all.lock().unwrap().get_mut(id) { (l.halted, l.guest) = (false, false); }
        self.save();
        self.hand(id, Do::Send(text))
    }
    /// Keeps a message for when the turn that runs is over. With none running it goes at once.
    pub fn queue(self: &Arc<Self>, id: &str, text: String) -> Result<()> {
        let text = text.trim().to_string();
        if text.is_empty() { return Err(user(tr("There is nothing typed yet", "ยังไม่ได้พิมพ์อะไร"))); }
        let t = self.get(id)?;
        if t.state == TalkState::Idle && t.queue.is_empty() { return self.send(id, text); }
        if t.queue.len() >= 50 { return Err(user(tr("There is no room for more messages in the queue", "คิวเต็มแล้ว"))); }
        self.change(id, |t| t.queue.push(Queued { id: new_id(), text }));
        self.save();
        if t.state == TalkState::Idle { self.next(id); }
        Ok(())
    }
    /// Takes a message out of the queue. With `now` it is said at once, also in the middle of a turn.
    pub fn unqueue(self: &Arc<Self>, id: &str, which: &str, now: bool) -> Result<()> {
        let q = self.get(id)?.queue.into_iter().find(|q| q.id == which).ok_or_else(|| user(tr("This message was sent already", "ข้อความนี้ส่งไปแล้ว")))?;
        self.change(id, |t| t.queue.retain(|q| q.id != which));
        self.save();
        if now && let Err(e) = self.send(id, q.text.clone()) { self.change(id, |t| t.queue.insert(0, q)); self.save(); return Err(e); }
        Ok(())
    }
    /// Says the first message of the queue, if the session is free.
    fn next(self: &Arc<Self>, id: &str) {
        let Some(q) = self.get(id).ok().filter(|t| t.state == TalkState::Idle).and_then(|t| t.queue.into_iter().next()) else { return };
        if let Err(e) = self.unqueue(id, &q.id, true) { eprintln!("queue: {e:#}"); }
    }
    /// Whether a session goes on by itself when its quota is back. It stays on the same account.
    pub fn go_on(&self, id: &str, on: bool) -> Result<()> {
        self.get(id)?;
        self.change(id, |t| { t.go_on = Some(on); if t.full.is_some() && t.state == TalkState::Idle { t.needs = (!on).then_some(Needs::Quota); } });
        self.save();
        Ok(())
    }
    /// Starts those whose quota is back again, one at a time.
    pub async fn wait_for_quota(self: Arc<Self>) {
        let grace = std::env::var("INTERLINE_GRACE_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(60_000u64);
        loop {
            tokio::time::sleep(Duration::from_millis(grace.min(10_000))).await;
            let always = self.bridge.settings().go_on;
            let due = self.list().into_iter().filter(|t| t.state == TalkState::Idle && !t.away && t.go_on.unwrap_or(always)).filter_map(|t| Some((t.full?, t.id))).filter(|(at, _)| at + grace <= now()).min();
            let Some((at, id)) = due else { continue };
            // After days the person may have moved on, so it is theirs to say again.
            if now() - at > DAY { let _ = self.go_on(&id, false); continue; }
            let _ = self.bring(&id).await;
            if let Err(e) = self.send(&id, go_on().into()) { self.over(&id, Some(format!("{e:#}"))); self.change(&id, |t| { t.full = None; t.needs = Some(Needs::Error); }); }
        }
    }
    pub fn stop(self: &Arc<Self>, id: &str) -> Result<()> {
        if let Some(l) = self.all.lock().unwrap().get_mut(id) { l.halted = true; l.stops += 1; }
        self.hand(id, Do::Stop)
    }
    /// Stops a session that hangs, and has it go on from there.
    pub async fn again(self: &Arc<Self>, id: &str) -> Result<()> {
        if self.get(id)?.state != TalkState::Idle {
            self.stop(id)?;
            let since = tokio::time::Instant::now();
            while self.get(id)?.state != TalkState::Idle {
                if since.elapsed() > patience() + Duration::from_secs(20) { return Err(user(tr("Could not stop this session. Close Interline and open it again", "หยุด session นี้ไม่ได้ ปิด Interline แล้วเปิดใหม่"))); }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }
        self.send(id, again().into())
    }
    /// The person has looked at what it did, or, with `all`, says that nothing is left to do about it.
    pub fn seen(&self, id: &str, all: bool) -> Result<()> {
        if self.get(id)?.needs.is_some_and(|n| all || n == Needs::Look) { self.change(id, |t| { t.needs = None; if all { t.full = None; } }); self.save(); }
        Ok(())
    }
    pub fn answer(self: &Arc<Self>, id: &str, mut a: Answer) -> Result<()> {
        a.note = crate::files::with(&a.note, &a.files)?;
        if !self.get(id)?.pending.iter().any(|p| p.id == a.id) { return Err(user(tr("This was already answered, or no longer needs an answer", "คำขอนี้ตอบไปแล้ว หรือไม่ต้องตอบแล้ว"))); }
        if a.yes && a.here {
            let t = self.get(id)?;
            let rule = t.pending.iter().find(|p| p.id == a.id).and_then(|p| crate::allowed::rule_for(p, &t.folder)).ok_or_else(|| user(tr("This cannot be allowed for good. Allow it once", "เรื่องนี้อนุญาตตลอดไม่ได้ กดอนุญาตครั้งนี้แทน")))?;
            crate::allowed::add(&t.folder, &rule)?;
            self.bridge.push(&Push::Library);
        }
        if !a.note.trim().is_empty() { self.item(id, Item::user(a.note.trim())); }
        self.change(id, |t| { t.pending.retain(|p| p.id != a.id); if t.pending.is_empty() { t.state = TalkState::Working; }
            if let Some(m) = a.mode.filter(|_| a.yes) { t.mode = m; } });
        self.hand(id, Do::Answer(a))
    }
    /// The rules that hold for the turn that runs or begins now.
    fn standing(&self, id: &str) -> Vec<String> { self.all.lock().unwrap().get(id).filter(|l| !l.capped).map(|l| crate::allowed::of(&l.talk.folder)).unwrap_or_default() }
    /// Whether the person has said yes to this beforehand: with the mode, or for good. What only they can know still waits for them.
    fn goes_on(&self, id: &str, p: &Pending) -> bool {
        if matches!(p.kind, PendingKind::Question | PendingKind::Plan) { return false; }
        let Some((mode, folder, capped)) = self.all.lock().unwrap().get(id).map(|l| (l.talk.mode, l.talk.folder.clone(), l.capped)) else { return false };
        mode == Mode::Free || !capped && crate::allowed::lets(&folder, p)
    }
    /// The name of a session, here and in the CLI's own app.
    pub fn rename(self: &Arc<Self>, id: &str, title: &str) -> Result<()> {
        let title = headline(title, 100);
        if title.is_empty() { return Err(user(tr("The name cannot be empty", "ชื่อว่างไม่ได้"))); }
        self.get(id)?;
        self.change(id, |t| (t.title, t.naming) = (title.clone(), Some(Naming::Mine)));
        self.save();
        // Without a program the CLI hears of it with the next message.
        let _ = self.hand(id, Do::Name(title));
        Ok(())
    }
    /// Takes over the name that the CLI has by now, such as one from its own app.
    fn name_there(&self, a: &Account, id: &str) {
        let Ok(t) = self.get(id) else { return };
        if t.naming == Some(Naming::Mine) || t.fork_from.is_some() { return; }
        if let Some(n) = t.native.as_ref().and_then(|n| crate::sessions::title(a, n, &t.folder)) { self.apply(id, Change::Title(n)); }
        else if t.naming.is_none() {
            // Until then the title was the first request, unless the person had given another.
            let first = self.read(id).ok().and_then(|(i, _)| i.into_iter().find(|i| i.kind == ItemKind::User)).map(|i| headline(&i.text, 100));
            self.change(id, |x| x.naming = Some(if first.as_ref() == Some(&x.title) { Naming::Open } else { Naming::Set }));
        }
    }
    pub fn mode(self: &Arc<Self>, id: &str, m: Mode) -> Result<()> {
        self.get(id)?;
        self.change(id, |t| t.mode = m);
        self.save();
        let _ = self.hand(id, Do::Mode(m)); // a quiet session takes it with its next message
        Ok(())
    }
    pub fn stop_job(self: &Arc<Self>, id: &str, job: &str) -> Result<()> {
        if !self.get(id)?.jobs.iter().any(|j| j.id == job && j.running() && j.can_stop) { return Err(user(tr("This job is over, or cannot be stopped from here", "งานนี้จบไปแล้ว หรือหยุดจากที่นี่ไม่ได้"))); }
        self.hand(id, Do::StopJob(job.into()))
    }
    /// The end of what a job printed.
    pub fn printed(&self, id: &str, job: &str) -> Result<String> {
        const MOST: u64 = 64 * 1024;
        let all = self.all.lock().unwrap();
        let l = all.get(id).ok_or_else(|| user(tr("This session was not found", "ไม่พบ session นี้")))?;
        let j = l.talk.jobs.iter().find(|j| j.id == job).ok_or_else(|| user(tr("This job is gone", "ไม่พบงานนี้แล้ว")))?;
        if let Some(p) = l.printed.get(job) { return Ok(p.clone()); }
        let Some(f) = &j.log else { return Ok(String::new()) };
        let size = f.metadata().map_or(0, |m| m.len());
        let mut b = Vec::new();
        if let Ok(mut f) = std::fs::File::open(f) { use std::io::{Read, Seek, SeekFrom}; let _ = f.seek(SeekFrom::Start(size.saturating_sub(MOST))); let _ = f.take(MOST).read_to_end(&mut b); }
        Ok(crate::remote::plain(String::from_utf8_lossy(&b).trim_start_matches('\u{fffd}')))
    }
    pub fn helpers(&self, id: &str, h: Option<Vec<String>>) -> Result<()> {
        let t = self.get(id)?;
        if !Path::new(&t.folder).starts_with(at(NO_FOLDER)) { habits::note(&t.folder, t.agent, &t.account, &h); }
        self.change(id, |t| t.helpers = h);
        self.save();
        Ok(())
    }
    /// Claude Code changes with its next step, Codex with its next turn.
    pub fn model(self: &Arc<Self>, id: &str, m: String) -> Result<()> {
        if m.trim().is_empty() { return Err(user(tr("No model picked yet", "ยังไม่ได้เลือกโมเดล"))); }
        self.get(id)?;
        self.change(id, |t| t.model = Some(m.clone()));
        self.save();
        let _ = self.hand(id, Do::Model(m));
        Ok(())
    }
    /// The same, for how hard it thinks.
    pub fn effort(self: &Arc<Self>, id: &str, e: Option<String>) -> Result<()> {
        let e = e.filter(|e| !e.trim().is_empty());
        self.get(id)?;
        self.change(id, |t| { t.effort = e.clone(); t.using_effort = None; });
        self.save();
        let _ = self.hand(id, Do::Effort(e));
        Ok(())
    }
    /// Lets go of a session. The CLI keeps its record, so it can still be resumed elsewhere.
    pub fn close(&self, id: &str) {
        let gone = self.all.lock().unwrap().remove(id);
        if let Some(l) = gone {
            // Its own folder goes with it when nothing was made there. This removes only an empty one.
            if at(NO_FOLDER).real().is_ok_and(|d| Path::new(&l.talk.folder).parent() == Some(&d)) { let _ = std::fs::remove_dir(&l.talk.folder); }
            if let Some(tx) = l.tx { let _ = tx.send(Do::Close); }
            if l.talk.cloud.is_some() { cloud::forget(id); }
            // What stood under it moves up to where it stood.
            let below: Vec<String> = self.all.lock().unwrap().values().filter(|x| x.talk.parent.as_deref() == Some(id)).map(|x| x.talk.id.clone()).collect();
            for b in below { self.change(&b, |t| t.parent.clone_from(&l.talk.parent)); }
        }
        self.save();
        self.bridge.repin(|m| m.forget(id));
        self.bridge.push(&Push::TalkGone { id });
    }
    /// The session and the CLI's name for it, when it can go on somewhere else now.
    fn movable(&self, id: &str) -> Result<(Talk, String)> {
        let t = self.get(id)?;
        if t.cloud.is_some() { return Err(user(tr("This session runs in the cloud. Open it on the web instead", "session นี้รันบน cloud เปิดบนเว็บแทน"))); }
        let Some(n) = t.native.clone().filter(|_| t.fork_from.is_none()) else { return Err(user(tr("This session has not started. Type what you want done first", "session นี้ยังไม่ได้เริ่ม พิมพ์สั่งงานก่อน"))) };
        if t.state != TalkState::Idle { return Err(user(tr("Wait until it is done or press Stop, then move it", "รอให้ทำเสร็จหรือกดหยุดก่อน แล้วค่อยย้าย"))); }
        if t.jobs.iter().any(Job::running) { return Err(user(tr("There is still work in the background. Wait for it or stop it first, because moving would end it", "ยังมีงานเบื้องหลังอยู่ รอให้จบหรือหยุดก่อน เพราะมันจะหยุดเมื่อย้าย"))); }
        Ok((t, n))
    }
    /// Ends the program behind a quiet session and waits until it has gone. The session itself stays.
    async fn rest(&self, id: &str) {
        let tx = self.all.lock().unwrap().get(id).and_then(|l| l.tx.clone());
        let Some(tx) = tx else { return };
        let _ = tx.send(Do::Close);
        for _ in 0..100 { if self.all.lock().unwrap().get(id).is_none_or(|l| l.tx.is_none()) { return; } tokio::time::sleep(Duration::from_millis(100)).await; }
    }
    /// Goes on in the maker's own app, which has a browser and a phone simulator. It is the same session, so it can come back.
    pub async fn to_app(&self, id: &str) -> Result<()> {
        let (t, n) = self.movable(id)?;
        let a = accounts::get(&t.account)?;
        // Two programs must not write one session.
        self.rest(id).await;
        match t.agent {
            Agent::Claude => {
                let (ok, said) = crate::errand::once(a, PathBuf::from(&t.folder), ["--desktop", "--resume", &n].map(String::from).to_vec(), Duration::from_secs(60)).await?;
                if !ok { return Err(user(say!("Claude Code could not move it to the app\n{}", "Claude Code ยังย้ายไปแอพไม่ได้\n{}", if said.is_empty() { tr("It did not say why", "ไม่ได้บอกเหตุผล") } else { proc::tail(&said, 600) }))); }
            }
            Agent::Codex => { accounts::open_link(&format!("codex://threads/{n}"))?; }
            Agent::Agy | Agent::Assistant => return Err(user(tr("AGY has no way yet to open a session from here in its app", "AGY ยังไม่มีทางเปิด session จากที่นี่ในแอพ"))),
        }
        if let Some(l) = self.all.lock().unwrap().get_mut(id) { l.items = None; }
        self.change(id, |t| { t.away = true; t.needs = None; t.suggestion = None; });
        self.save();
        Ok(())
    }
    /// A new session in the app, in the same folder, with a message ready that says where to read what was said here.
    pub fn new_in_app(&self, id: &str) -> Result<()> {
        let (t, n) = self.movable(id)?;
        let record = crate::sessions::find_record(&accounts::get(&t.account)?, &n, &t.folder).ok_or_else(|| user(tr("The record of this session was not found", "ไม่พบบันทึกของ session นี้")))?;
        let (folder, words) = (accounts::escaped(&t.folder), accounts::escaped(&format!("Go on from a session that was started elsewhere. Read the end of its transcript first, then say in a few lines where it stands and wait for me: {}", record.display())));
        accounts::open_link(&match t.agent { Agent::Claude => format!("claude://code/new?folder={folder}&q={words}"), Agent::Codex => format!("codex://threads/new?path={folder}&prompt={words}"), Agent::Agy | Agent::Assistant => return Err(user(tr("AGY has no way yet to open a session from here in its app", "AGY ยังไม่มีทางเปิด session จากที่นี่ในแอพ"))) })?;
        Ok(())
    }
    /// Takes a session back from the app, with whatever was said there.
    pub fn back(&self, id: &str) -> Result<()> {
        if !self.get(id)?.away { return Ok(()); }
        if let Some(l) = self.all.lock().unwrap().get_mut(id) { l.items = None; }
        self.change(id, |t| t.away = false);
        self.save();
        if let Ok(t) = self.get(id) && let Ok(a) = accounts::get(&t.account) { self.name_there(&a, id); }
        Ok(())
    }
    /// The line that opens the session in a terminal, after letting go of it here.
    pub fn to_terminal(&self, id: &str) -> Result<String> {
        let (t, n) = self.movable(id)?;
        let line = accounts::own_command(&["resume", &t.account, &n, &t.folder]);
        self.bridge.repin(|m| m.rename(id, &n));
        self.close(id);
        Ok(line)
    }
    pub async fn shutdown(&self) {
        let any = { let all = self.all.lock().unwrap(); let live: Vec<_> = all.values().filter_map(|l| l.tx.clone()).filter(|t| !t.is_closed()).collect(); for t in &live { let _ = t.send(Do::Close); } live };
        // A program has two seconds to leave and two more to be stopped. The app waits ten in all.
        for _ in 0..140 { if any.iter().all(mpsc::UnboundedSender::is_closed) { return; } tokio::time::sleep(Duration::from_millis(50)).await; }
    }

    fn change(&self, id: &str, f: impl FnOnce(&mut Talk)) {
        let mut all = self.all.lock().unwrap();
        if let Some(l) = all.get_mut(id) { f(&mut l.talk); self.bridge.push(&Push::Talk { talk: &l.talk }); }
    }
    /// A helper of this session works on `account`.
    pub fn helped(&self, id: &str, account: &str) {
        if self.get(id).is_ok_and(|t| t.account != account && !t.helped.iter().any(|x| x == account)) { self.change(id, |t| t.helped.push(account.into())); self.save(); }
    }
    fn item(&self, id: &str, item: Item) {
        let mut all = self.all.lock().unwrap();
        let Some(l) = all.get_mut(id) else { return };
        if item.kind == ItemKind::Text { l.words.clear(); }
        l.talk.last_at = now();
        let doing = match item.kind { ItemKind::Step if item.state == StepState::Running => Some(headline(&item.text, 120)), ItemKind::User => l.talk.doing.clone(), _ => None };
        let items = l.items.get_or_insert_default();
        let was = items.iter().rev().find(|i| i.id == item.id).map(|i| i.state);
        let new = l.talk.trail.hear(&item, was, items.iter());
        if doing != l.talk.doing || new { l.talk.doing = doing; self.bridge.push(&Push::Talk { talk: &l.talk }); }
        self.bridge.push(&Push::Item { talk: id, item: &item });
        match items.iter_mut().find(|i| i.id == item.id) { Some(i) => *i = item, None => items.push_back(item) }
        while items.len() > ITEMS_KEPT { items.pop_front(); }
    }
    fn ended(&self, id: &str, tool: &str, output: &str, ok: bool) {
        let found = self.all.lock().unwrap().get(id).and_then(|l| l.items.as_ref()?.iter().find(|i| i.id == tool).cloned());
        if let Some(i) = found { self.item(id, Item { output: clip(output.trim_end(), 12_000), state: if ok { StepState::Done } else { StepState::Failed }, ..i }); }
    }
    fn apply(&self, id: &str, c: Change) {
        // It has got through again.
        if matches!(c, Change::Words(_) | Change::Item(_) | Change::Ended(..) | Change::Ask(_)) && self.get(id).is_ok_and(|t| t.snag.is_some()) { self.change(id, |t| t.snag = None); }
        match c {
            Change::Snag(why) => self.change(id, |t| t.snag = Some(headline(&why, 200))),
            // Also heard as a turn begins, which it does by itself for a message that came late in the last one.
            Change::Native(n) => { if self.get(id).is_ok_and(|t| t.state == TalkState::Idle) { self.change(id, |t| { t.state = TalkState::Working; t.needs = None; t.suggestion = None; }); self.save(); }
                let new = self.get(id).is_ok_and(|t| t.native.as_ref() != Some(&n) || t.fork_from.is_some()); if new { self.change(id, |t| { t.native = Some(n); t.fork_from = None; }); self.save(); } }
            Change::Item(i) => self.item(id, i),
            Change::Ended(tool, out, ok) => self.ended(id, &tool, &out, ok),
            Change::Shown(tool, media) => { let found = self.all.lock().unwrap().get(id).and_then(|l| l.items.as_ref()?.iter().find(|i| i.id == tool).cloned()); if let Some(i) = found { self.item(id, Item { media, ..i }); } }
            Change::Words(w) => { if let Some(l) = self.all.lock().unwrap().get_mut(id) { l.words.push_str(&w); } self.bridge.push(&Push::Words { talk: id, text: &w }); }
            Change::Ask(p) => self.change(id, |t| { t.pending.retain(|x| x.id != p.id); t.pending.push(p); t.state = TalkState::Waiting; }),
            Change::Unask(p) => self.change(id, |t| { t.pending.retain(|x| x.id != p); if t.pending.is_empty() && t.state == TalkState::Waiting { t.state = TalkState::Working; } }),
            Change::Job(j) => self.change(id, |t| {
                match t.jobs.iter_mut().find(|x| x.id == j.id) { Some(x) => *x = j, None => t.jobs.push(j) }
                // The finished ones are only of passing interest.
                while t.jobs.len() > 30 && let Some(i) = t.jobs.iter().position(|j| !j.running()) { t.jobs.remove(i); }
            }),
            Change::Printed(job, text) => if let Some(l) = self.all.lock().unwrap().get_mut(id) { proc::push_tail(l.printed.entry(job).or_default(), &crate::remote::plain(&text), 32_000); },
            Change::Mode(m) => { self.change(id, |t| t.mode = m); self.save(); }
            Change::Refused(m, why) => { self.change(id, |t| t.mode = m); self.item(id, Item::note(&new_id(), &say!("This mode cannot be used, so it is back to the one before: {why}", "ใช้โหมดนี้ไม่ได้ กลับไปเป็นแบบเดิมแล้ว: {why}"))); self.save(); }
            Change::Using(m) => if self.get(id).is_ok_and(|t| t.using.as_ref() != Some(&m)) { self.change(id, |t| t.using = Some(m)); },
            Change::Effort(e) => if self.get(id).is_ok_and(|t| t.using_effort != e) { self.change(id, |t| t.using_effort = e); },
            // One that comes after the next message was sent is about a moment that has passed.
            Change::Suggest(s) => if let Some(s) = guess(&s) && self.get(id).is_ok_and(|t| t.state == TalkState::Idle) { self.change(id, |t| t.suggestion = Some(s)); },
            Change::Title(n) => {
                let n = headline(n.trim().trim_matches(['"', '“', '”', '`', '*']), 100);
                if !n.is_empty() && self.get(id).is_ok_and(|t| t.naming != Some(Naming::Mine) && (t.title != n || t.naming != Some(Naming::Set))) { self.change(id, |t| (t.title, t.naming) = (n, Some(Naming::Set))); self.save(); }
            }
            Change::Kept(m, why) => { self.change(id, |t| t.model = m); self.item(id, Item::note(&new_id(), &say!("Could not change the model: {why}", "เปลี่ยนโมเดลไม่ได้: {why}"))); self.save(); }
            Change::Full(at) => self.change(id, |t| t.full = Some(if at == 0 { now() + 30 * 60_000 } else { at })),
            Change::Done(why) => { self.over(id, why); self.save(); }
        }
    }
    /// A turn has ended, for whatever reason. Of what it started only its background jobs go on.
    fn over(&self, id: &str, why: Option<String>) {
        let open: Vec<Item> = self.all.lock().unwrap().get(id).and_then(|l| Some((l, l.items.as_ref()?))).map(|(l, i)| i.iter().filter(|i| i.state == StepState::Running && !l.talk.jobs.iter().any(|j| j.running() && j.id == i.id)).cloned().collect()).unwrap_or_default();
        for i in open { self.item(id, Item { state: StepState::Failed, ..i }); }
        if let Ok(t) = self.get(id) { self.bridge.spend(&t.account); }
        // What the person stopped, or what broke, does not go on with the queue by itself.
        let mut goes = false;
        let (mut halted, mut asked, mut recent, always) = (false, false, String::new(), self.bridge.settings().go_on);
        if let Some(l) = self.all.lock().unwrap().get_mut(id) {
            l.words.clear();
            (l.guest, l.capped) = (false, false);
            halted = std::mem::take(&mut l.halted);
            asked = l.items.iter().flatten().rev().take_while(|i| i.kind != ItemKind::User).find(|i| i.kind == ItemKind::Text).is_some_and(|i| asks(&i.text));
            recent = directory::gist(&l.talk.title, l.items.iter().flatten());
        }
        self.change(id, |t| {
            if why.is_none() { (t.full, t.go_on) = (None, None); }
            goes = why.is_none() && !halted && !t.queue.is_empty();
            t.needs = if goes { None } else if t.full.is_some() { (!t.go_on.unwrap_or(always)).then_some(Needs::Quota) } else if why.is_some() { Some(Needs::Error) } else if halted { None } else if asked { Some(Needs::Answer) }
                else if t.mode == Mode::Plan && t.agent != Agent::Claude { Some(Needs::Plan) }
                // With something still running beside it, it comes back by itself.
                else if t.jobs.iter().any(Job::running) { None } else { Some(Needs::Look) };
            t.trail.end(now());
            t.state = TalkState::Idle; t.doing = None; (t.quiet, t.snag) = (None, None); t.pending.clear(); t.error = why; t.last_at = now();
            if !recent.is_empty() { t.recent = recent; }
        });
        // Last, so that whoever waits for the end finds all of it.
        if let Some(l) = self.all.lock().unwrap().get_mut(id) { l.turns += 1; l.end = l.items.iter().flatten().next_back().map(|i| i.id.clone()).unwrap_or_default(); }
        // Not from in here: whoever called this may still have something to put in order.
        if goes && let Some(h) = self.bridge.hosts() { let id = id.to_string(); tokio::spawn(async move { h.next(&id); }); }
    }

    async fn run(self: Arc<Self>, id: String, talk: Talk, mut rx: mpsc::UnboundedReceiver<Do>) {
        let (mut talk, mut first) = (talk, None);
        let r = loop {
            let r = if talk.cloud.is_some() { self.fly(&id, &talk, &mut rx).await } else { self.serve(&id, &talk, &mut rx, first.take()).await };
            self.bridge.memory.host(&id, "", None);
            // They were children of the program that has just gone.
            self.change(&id, |t| { t.pid = None; for j in t.jobs.iter_mut().filter(|j| j.running()) { j.end(JobState::Stopped); } });
            match (r, self.get(&id)) {
                // The same session in a new program, which has the login that is there now.
                (Ok(Some(text)), Ok(t)) => (talk, first) = (t, Some(text)),
                (r, _) => break r,
            }
        };
        let busy = self.get(&id).is_ok_and(|t| t.state != TalkState::Idle);
        if let Err(e) = r { self.over(&id, Some(format!("{e:#}"))); } else if busy { self.over(&id, None); self.change(&id, |t| t.needs = Some(Needs::Cut)); self.save(); }
        // A message that came in as the program was leaving starts it again.
        rx.close();
        let mut late = vec![];
        while let Ok(d) = rx.try_recv() { if let Do::Send(t) = d { late.push(t); } }
        let mut all = self.all.lock().unwrap();
        let Some(l) = all.get_mut(&id) else { return };
        l.tx = None;
        if !late.is_empty() { l.talk.state = TalkState::Working; self.bridge.push(&Push::Talk { talk: &l.talk }); self.spawn(&id, l, Do::Send(late.join("\n\n"))); }
    }
    /// Runs the CLI for as long as it is needed. Gives a message back when it has to be said to a new one, because the person signed in to another account
    /// or changed how long a conversation may get: a CLI that runs keeps what it began with. `again` is such a message.
    async fn serve(&self, id: &str, talk: &Talk, rx: &mut mpsc::UnboundedReceiver<Do>, again: Option<String>) -> Result<Option<String>> {
        let account = accounts::get_for(&talk.account, talk.agent)?;
        accounts::ready(&account).await?;
        if !Path::new(&talk.folder).is_dir() { return Err(user(say!("The folder {} was not found", "ไม่พบโฟลเดอร์ {}", talk.folder))); }
        self.name_there(&account, id);
        let talk = &Talk { naming: self.get(id)?.naming, ..talk.clone() };
        // On the person's own computer a guess would only keep the next message waiting.
        let suggest = !self.bridge.settings().skip_suggestions && account.local.is_none();
        let (mut cmd, mut driver): (_, Box<dyn Driver>) = match talk.agent { Agent::Claude => claude::open(&account, talk, suggest), Agent::Codex => codex::open(&account, talk, suggest)?, Agent::Agy => acp::open(&account, talk), Agent::Assistant => return Err(accounts::only_answers()) };
        // The guard ends it together with what it started. Dropping it would end it alone.
        cmd.env("INTERLINE_TALK", id).kill_on_drop(false);
        let (who, room) = (accounts::signed_in(&account), crate::context::now());
        let mut child = cmd.spawn().map_err(|e| if e.kind() == std::io::ErrorKind::NotFound { user(say!("The command {} was not found on this computer", "ไม่พบคำสั่ง {} ในเครื่อง", talk.agent.id())) } else { e.into() })?;
        self.bridge.memory.host(id, &say!("{} in {}", "{} ใน {}", talk.agent.name(), crate::library::base_name(&talk.folder)), child.id());
        let watched = crate::guard::watch(child.id());
        self.change(id, |t| t.pid = child.id());
        self.tell_natives();
        let (tx, lines) = mpsc::unbounded_channel();
        tokio::spawn(writer(child.stdin.take().context("stdin")?, lines));
        let mut stderr = child.stderr.take().context("stderr")?;
        let errors = tokio::spawn(async move {
            let (mut s, mut buf) = (String::new(), [0u8; 4096]);
            while let Ok(n @ 1..) = stderr.read(&mut buf).await { proc::push_tail(&mut s, &String::from_utf8_lossy(&buf[..n]), 3000); }
            s
        });
        let mut out = BufReader::new(child.stdout.take().context("stdout")?);
        let say = Say(tx);
        driver.begin(&say);
        // What the turn that runs was asked, and whether it has done anything yet.
        let mut retried = again.is_some();
        let mut turn = again.map(|t| (t, false));
        if let Some((t, _)) = &turn { driver.allow(&self.standing(id), &say); driver.send(t, &say); }
        let mut buf = Vec::new();
        // When it last said something, and when it was told to stop.
        let (mut heard, mut halt) = (tokio::time::Instant::now(), None::<tokio::time::Instant>);
        let r = 'on: loop {
            let now_is = self.get(id).map(|t| (t.state, t.quiet.is_some(), t.pending.is_empty() && t.doing.is_none()));
            let busy = now_is.as_ref().is_ok_and(|(s, ..)| *s != TalkState::Idle);
            if !busy { halt = None; }
            if halt.is_some_and(|h| h.elapsed() >= patience()) {
                self.item(id, Item::note(&new_id(), &say!("{} did not answer Stop, so its program was closed. The conversation is kept, and you can go on", "{} ไม่ตอบคำสั่งหยุด จึงปิดโปรแกรมแล้ว บทสนทนายังอยู่ สั่งต่อได้เลย", talk.agent.name())));
                self.over(id, None);
                self.save();
                break Ok(None);
            }
            if matches!(now_is, Ok((TalkState::Working, false, true))) && heard.elapsed() >= silence() { let since = now().saturating_sub(heard.elapsed().as_millis() as u64); self.change(id, |t| t.quiet = Some(since)); }
            // Half a line may be in it when something else came in between.
            if buf.is_empty() && buf.capacity() > 1 << 20 { buf = Vec::new(); }
            for c in driver.late() { self.apply(id, c); }
            if driver.gone() { break Ok(None); }
            tokio::select! {
                d = rx.recv() => match d {
                    Some(Do::Send(t)) => {
                        if turn.is_none() { heard = tokio::time::Instant::now(); }
                        let free = turn.is_none() && self.get(id).is_ok_and(|t| !t.jobs.iter().any(Job::running));
                        if free && (accounts::switched(who.as_ref(), accounts::signed_in(&account).as_ref()) || room != crate::context::now()) { break Ok(Some(t)); }
                        driver.allow(&self.standing(id), &say);
                        driver.send(&t, &say);
                        turn = Some(match turn { Some((before, made)) => (format!("{before}\n\n{t}"), made), None => (t, false) });
                    }
                    Some(Do::Stop) => { driver.stop(&say); if busy { halt.get_or_insert_with(tokio::time::Instant::now); } }
                    Some(Do::Answer(a)) => { heard = tokio::time::Instant::now(); if a.here { driver.allow(&self.standing(id), &say); } driver.answer(&a, &say); }
                    Some(Do::Mode(m)) => driver.mode(m, &say),
                    Some(Do::Model(m)) => driver.model(&m, &say),
                    Some(Do::Effort(e)) => driver.effort(e.as_deref(), &say),
                    Some(Do::StopJob(j)) => driver.stop_job(&j, &say),
                    Some(Do::Name(n)) => { driver.name(&n, &say); self.change(id, |t| t.naming = Some(Naming::Set)); self.save(); }
                    Some(Do::Close) | None => break Ok(None),
                },
                n = out.read_until(b'\n', &mut buf) => match n {
                    Ok(0) | Err(_) => {
                        let code = child.wait().await.ok().and_then(|s| s.code());
                        let err = tokio::time::timeout(Duration::from_secs(1), errors).await.ok().and_then(Result::ok).unwrap_or_default();
                        break Err(user(say!("{} closed (exit {})\n{}", "{} ปิดตัวไป (exit {})\n{}", talk.agent.name(), code.map_or("?".into(), |c| c.to_string()), err.trim()).trim().to_string()));
                    }
                    Ok(_) => { if let Ok(m) = serde_json::from_slice::<Value>(&buf) {
                        if at_work(&m) { heard = tokio::time::Instant::now(); if self.get(id).is_ok_and(|t| t.quiet.is_some()) { self.change(id, |t| t.quiet = None); } }
                        for c in driver.line(m, &say) {
                        // AGY does not say when, so its own usage command is asked. Where that does not know either, it is an ordinary error.
                        let c = if matches!(c, Change::Full(0)) && talk.agent == Agent::Agy {
                            let using = self.get(id).ok().and_then(|t| t.using.or(t.model));
                            match crate::limits::agy_back(&account, using.as_deref()).await { Some(at) => Change::Full(at), None => continue }
                        } else { c };
                        match &c {
                            Change::Words(_) => if let Some(t) = &mut turn { t.1 = true; },
                            Change::Item(i) if matches!(i.kind, ItemKind::Text | ItemKind::Step) => if let Some(t) = &mut turn { t.1 = true; },
                            Change::Done(why) => {
                                let asked = turn.take();
                                // Codex has found another account's login where its own was. It never takes that one by itself.
                                if why.as_deref().is_some_and(|w| w.contains("signed in to another account")) {
                                    if let Some((t, false)) = asked && !retried { break 'on Ok(Some(t)); }
                                    self.apply(id, Change::Done(Some(tr("The account on this computer was switched during the work. Send your next message, and this session uses the account that is signed in now", "บัญชีในเครื่องถูกสลับระหว่างที่ทำงานอยู่ ส่งข้อความต่อได้เลย session นี้จะใช้บัญชีที่ล็อกอินอยู่ตอนนี้").into())));
                                    break 'on Ok(None);
                                }
                                retried = false;
                            }
                            _ => {}
                        }
                        let begun = matches!(c, Change::Native(_));
                        // A message to someone else's session is asked about where it leaves this computer, with who gets it. Once is enough.
                        if let Change::Ask(p) = &c && p.kind == PendingKind::Helper && self.bridge.is_far(&p.why) { driver.answer(&Answer { id: p.id.clone(), yes: true, ..Answer::default() }, &say); continue; }
                        if let Change::Ask(p) = &c && self.goes_on(id, p) { driver.answer(&Answer { id: p.id.clone(), yes: true, ..Answer::default() }, &say); continue; }
                        self.apply(id, c);
                        if begun && let Ok(t) = self.get(id) && t.naming == Some(Naming::Mine) { driver.name(&t.title, &say); self.change(id, |t| t.naming = Some(Naming::Set)); self.save(); }
                    } } buf.clear(); }
                },
                // Only to look at the clock.
                () = tokio::time::sleep(Duration::from_millis(500)), if busy => {}
                () = tokio::time::sleep(QUIET), if self.get(id).is_ok_and(|t| t.state == TalkState::Idle && !t.jobs.iter().any(Job::running)) => break Ok(None),
            }
        };
        // In the middle of a turn it would work on to the end before it left, so it is told to stop first.
        if self.get(id).is_ok_and(|t| t.state != TalkState::Idle) { driver.stop(&say); }
        say.end();
        tokio::select! { _ = child.wait() => {}, () = tokio::time::sleep(Duration::from_secs(2)) => {} }
        proc::stop(&mut child).await;
        watched.gone();
        r
    }
}
/// A guess worth showing: one short line, and not the model saying that it has none.
fn guess(s: &str) -> Option<String> {
    let s = s.trim().trim_matches(['"', '“', '”', '`']).trim();
    (!s.is_empty() && !s.contains('\n') && s.chars().count() <= 160 && !["none", "none.", "n/a", "(none)"].contains(&s.to_lowercase().as_str())).then(|| s.to_string())
}
/// Runs the CLI itself in this terminal, on a session that was started here.
pub fn resume_command(a: &Account, native: &str, folder: &str) -> std::process::Command {
    let mut c = proc::command(accounts::bin(a.agent), if Path::new(folder).is_dir() { Path::new(folder) } else { &HOME }, &accounts::env_for(a));
    match a.agent { Agent::Claude => c.args(["--resume", native]), Agent::Codex => c.args(["resume", native]), Agent::Agy => c.args(["--conversation", native]), Agent::Assistant => &mut c };
    c.into_std()
}
/// What a session cannot know by itself: where its words are read, and what can be seen there.
const PAGE: &str = "The person reads this conversation on the page of Interline, which is an app and not a terminal. The page shows pictures (png, jpg, gif, webp, svg) and plays videos (mp4, mov, webm) in place. To show one, write its full path in your answer between backticks, such as `/path/to/clip.mp4`. So never say that you cannot show a picture or play a video here, and do not open another app for it unless the person asks for that. Convert a video in any other format first. A file inside a hidden folder may not be shown: put a copy in the temporary folder. Other files that you name by their path become links, and Mermaid code blocks become diagrams.";

