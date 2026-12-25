//! Keeps the agents within the memory the person is willing to give them.
//!
//! Interline itself is small. What fills a computer is the CLIs and whatever they start: test
//! runners, compilers, dev servers. So every turn is measured with its whole process tree, turns
//! wait in line when they would not fit, and a turn that outgrows its ceiling is stopped.
use crate::lang::tr;
use crate::say;
use crate::disk::{self, Volume, gb};
use crate::error::{Stopped, user};
use crate::paths::{at, write_atomic};
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

/// In MB. Zero means "work it out from this computer".
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// All agents and commands together.
    pub budget_mb: u64,
    /// One step with everything it started.
    pub step_limit_mb: u64,
    /// What must stay free for the rest of the computer.
    pub reserve_mb: u64,
    pub max_agents: u64,
}
impl Settings {
    fn resolve(self, total: u64) -> Settings {
        let or = |v, auto| if v == 0 { auto } else { v };
        Settings {
            budget_mb: or(self.budget_mb, total * 6 / 10),
            step_limit_mb: or(self.step_limit_mb, total * 4 / 10),
            reserve_mb: or(self.reserve_mb, (total / 10).clamp(512, 4096)),
            max_agents: or(self.max_agents, 4),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item { pub key: String, pub label: String, /// A remote the person keeps open. It has no ceiling and takes no place in line.
    pub remote: bool, pub current_mb: u64, pub peak_mb: u64, pub processes: usize }
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Waiting { pub key: String, pub label: String, pub estimate_mb: u64, pub reason: String }
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub total_mb: u64,
    pub available_mb: u64,
    pub interline_mb: u64,
    pub items: Vec<Item>,
    pub queue: Vec<Waiting>,
    /// What the person set, zeros included, and what that works out to here.
    pub settings: Settings,
    pub limits: Settings,
    pub disk: Volume,
}

pub struct Request { pub key: String, pub label: String, pub kind: &'static str }
struct Active { why: Option<String>, req: Request, estimate: u64, pid: Option<u32>, current: u64, peak: u64, processes: usize, limit: CancellationToken }
struct Ticket { key: String, label: String, estimate: u64, reason: String, forced: bool }
struct Hosted { label: String, pid: u32, current: u64, peak: u64, processes: usize }

#[derive(Default)]
struct Inner {
    settings: Settings,
    active: HashMap<String, Active>,
    hosted: HashMap<String, Hosted>,
    queue: VecDeque<Ticket>,
    /// Recent peaks by kind of program. The largest is the estimate for the next one.
    seen: HashMap<&'static str, VecDeque<u64>>,
    total: u64,
    available: u64,
    interline: u64,
    /// None until the disk has been read.
    disk: Option<Volume>,
    disk_settings: disk::Settings,
}
#[derive(Clone)]
pub struct Memory { inner: Arc<Mutex<Inner>>, changed: Arc<Notify>, viewers: Arc<AtomicU64> }

/// The right to run one turn. Dropping it frees the place for the next in line.
pub struct Permit { memory: Memory, key: String }
impl Permit { pub fn peak(&self) -> Option<u64> { self.memory.inner.lock().unwrap().active.get(&self.key).map(|a| a.peak).filter(|p| *p > 0) } }
impl Drop for Permit {
    fn drop(&mut self) {
        let mut m = self.memory.inner.lock().unwrap();
        if let Some(a) = m.active.remove(&self.key) && a.peak > 0 { m.learn(a.req.kind, a.peak); }
        drop(m);
        self.memory.changed.notify_waiters();
    }
}
/// Takes someone who gave up waiting out of the line.
struct InLine<'a> { memory: &'a Memory, key: String }
impl Drop for InLine<'_> {
    fn drop(&mut self) { self.memory.inner.lock().unwrap().queue.retain(|t| t.key != self.key); self.memory.changed.notify_waiters(); }
}

const MB: u64 = 1024 * 1024;

/// Memory in MB and number of processes under `root`.
fn weigh(sys: &System, root: u32) -> (u64, usize) {
    let live: Vec<u64> = crate::proc::tree(sys, root).iter().filter_map(|p| sys.process(*p)).map(sysinfo::Process::memory).collect();
    (live.iter().sum::<u64>() / MB, live.len())
}

impl Inner {
    fn learn(&mut self, kind: &'static str, peak: u64) {
        let q = self.seen.entry(kind).or_default();
        q.push_back(peak);
        if q.len() > 10 { q.pop_front(); }
    }
    fn estimate(&self, kind: &str) -> u64 {
        self.seen.get(kind).and_then(|q| q.iter().max().copied()).unwrap_or(match kind { "claude" => 600, "codex" => 300, _ => 500 })
    }
    /// Why the ticket cannot start yet, or None when it can.
    fn obstacle(&self, t: &Ticket) -> Option<String> {
        if t.forced { return None; }
        if let Some(d) = self.disk.filter(|d| d.free_mb < d.reserve_mb) { return Some(say!("{} of the disk is free, less than the {} reserved", "ดิสก์เหลือ {} น้อยกว่าที่กันไว้ {}", gb(d.free_mb), gb(d.reserve_mb))); }
        let l = self.settings.resolve(self.total);
        if self.active.len() as u64 >= l.max_agents { return Some(say!("{} are running already", "มีงานวิ่งครบ {} ตัวแล้ว", l.max_agents)); }
        if self.available < l.reserve_mb { return Some(say!("{} of RAM is free, less than the {} reserved", "เครื่องเหลือ RAM {} น้อยกว่าที่กันไว้ {}", gb(self.available), gb(l.reserve_mb))); }
        // Alone, a turn may always start: its own ceiling still applies.
        if self.active.is_empty() { return None; }
        // A turn that just started has not grown yet, so it counts for what it is expected to need.
        let promised: u64 = self.active.values().map(|a| a.current.max(a.estimate)).sum::<u64>() + self.hosted.values().map(|h| h.current).sum::<u64>();
        if promised + t.estimate > l.budget_mb { return Some(say!("{} is used or promised, and this one would take about {} more, over the budget of {}", "ใช้และจองไว้ {} ตัวนี้น่าจะใช้อีก {} เกินงบ {}", gb(promised), gb(t.estimate), gb(l.budget_mb))); }
        let growth: u64 = self.active.values().map(|a| a.estimate.saturating_sub(a.current)).sum();
        if self.available < l.reserve_mb + growth + t.estimate { return Some(say!("{} of RAM is free, not enough for {} more", "เครื่องเหลือ RAM {} ไม่พอสำหรับอีก {}", gb(self.available), gb(t.estimate))); }
        None
    }
}

impl Inner {
    /// Stops everything when the disk is about to fill up.
    fn guard_disk(&mut self) {
        let Some(d) = self.disk.filter(|d| d.free_mb < d.critical_mb()) else { return };
        for a in self.active.values_mut().filter(|a| a.why.is_none()) {
            a.why = Some(say!("This step was stopped because only {} of the disk is free. Make room, then ask again", "หยุด step นี้เพราะดิสก์เหลือแค่ {} ล้างพื้นที่ก่อน แล้วสั่งใหม่", gb(d.free_mb)));
            a.limit.cancel();
        }
    }
}

impl Memory {
    pub fn new(peaks: impl IntoIterator<Item = (&'static str, u64)>) -> Memory {
        let mut inner = Inner { settings: std::fs::read_to_string(at("memory.yaml")).ok().and_then(|t| serde_yaml_ng::from_str(&t).ok()).unwrap_or_default(), disk_settings: disk::load_settings(), ..Inner::default() };
        for (k, p) in peaks { inner.learn(k, p); }
        let m = Memory { inner: Arc::new(Mutex::new(inner)), changed: Arc::new(Notify::new()), viewers: Arc::default() };
        m.sample(&mut crate::proc::system());
        m
    }

    /// Waits for room, in order of arrival.
    pub async fn admit(&self, req: Request, stop: &CancellationToken) -> Result<Permit> {
        let key = req.key.clone();
        {
            let mut m = self.inner.lock().unwrap();
            let estimate = m.estimate(req.kind);
            m.queue.push_back(Ticket { key: key.clone(), label: req.label.clone(), estimate, reason: String::new(), forced: false });
        }
        let in_line = InLine { memory: self, key: key.clone() };
        loop {
            let changed = self.changed.notified();
            tokio::pin!(changed);
            changed.as_mut().enable(); // from here on, no change is missed
            {
                let mut m = self.inner.lock().unwrap();
                let place = m.queue.iter().position(|t| t.key == key).expect("still in line");
                let t = &m.queue[place];
                let why = if place > 0 && !t.forced { Some(tr("Waiting for the one before it", "รอตัวที่มาก่อน").to_string()) } else { m.obstacle(t) };
                match why {
                    None => {
                        let estimate = t.estimate;
                        m.active.insert(key.clone(), Active { why: None, req, estimate, pid: None, current: 0, peak: 0, processes: 0, limit: CancellationToken::new() });
                        drop(m);
                        drop(in_line);
                        return Ok(Permit { memory: self.clone(), key });
                    }
                    Some(why) => m.queue[place].reason = why,
                }
            }
            tokio::select! { () = stop.cancelled() => return Err(Stopped.into()), () = changed => {}, () = tokio::time::sleep(Duration::from_secs(2)) => {} }
        }
    }
    /// Measures something the person keeps running, without limiting it. None takes it off again.
    pub fn host(&self, key: &str, label: &str, pid: Option<u32>) {
        let mut m = self.inner.lock().unwrap();
        match pid { Some(pid) => { m.hosted.insert(key.into(), Hosted { label: label.into(), pid, current: 0, peak: 0, processes: 0 }); } None => { m.hosted.remove(key); } }
        drop(m);
        self.changed.notify_waiters();
    }
    /// Why a turn is still waiting.
    pub fn waiting_for(&self, key: &str) -> Option<String> { self.inner.lock().unwrap().queue.iter().find(|t| t.key == key).map(|t| t.reason.clone()).filter(|r| !r.is_empty()) }
    /// Starts measuring. The token fires if the turn outgrows its ceiling.
    pub fn track(&self, permit: &Permit, pid: Option<u32>) -> CancellationToken {
        let mut m = self.inner.lock().unwrap();
        let a = m.active.get_mut(&permit.key).expect("a permit is always active");
        a.pid = pid;
        let limit = a.limit.clone();
        drop(m);
        self.changed.notify_waiters();
        limit
    }
    pub fn over_limit(&self, permit: &Permit) -> anyhow::Error {
        let m = self.inner.lock().unwrap();
        if let Some(why) = m.active.get(&permit.key).and_then(|a| a.why.clone()) { return user(why); }
        let peak = m.active.get(&permit.key).map_or(0, |a| a.peak);
        user(say!("This step was stopped because it used {} of RAM, over the limit of {} for a step. The limit can be changed on the RAM page. Then ask again", "หยุด step นี้เพราะใช้ RAM {} เกินเพดาน {} ต่อ step ปรับเพดานได้ที่หน้า RAM แล้วสั่งใหม่", gb(peak), gb(m.settings.resolve(m.total).step_limit_mb)))
    }
    /// The person wants this one now, whatever the numbers say.
    pub fn force(&self, key: &str) -> Result<()> {
        let mut m = self.inner.lock().unwrap();
        m.queue.iter_mut().find(|t| t.key == key).ok_or_else(|| user(tr("This job is no longer in the queue", "งานนี้ไม่ได้อยู่ในคิวแล้ว")))?.forced = true;
        drop(m);
        self.changed.notify_waiters();
        Ok(())
    }

    pub fn set(&self, s: Settings) -> Result<()> {
        let mut m = self.inner.lock().unwrap();
        if s.max_agents > 16 { return Err(user(tr("At most 16 jobs can run at once", "จำนวนงานพร้อมกันต้องไม่เกิน 16"))); }
        for (v, what) in [(s.budget_mb, tr("The total ", "งบรวม")), (s.step_limit_mb, tr("The limit per step ", "เพดานต่อ step"))] {
            if v != 0 && (v < 256 || v > m.total) { return Err(user(say!("{what}has to be between 256 MB and {}, or left automatic", "{what}ต้องอยู่ระหว่าง 256 MB ถึง {} หรือปล่อยเป็นอัตโนมัติ", gb(m.total)))); }
        }
        if s.reserve_mb > m.total / 2 { return Err(user(tr("The RAM kept for the computer can be at most half of it all", "RAM ที่กันไว้ให้เครื่องต้องไม่เกินครึ่งหนึ่งของทั้งหมด"))); }
        write_atomic(&at("memory.yaml"), &serde_yaml_ng::to_string(&s)?)?;
        m.settings = s;
        drop(m);
        self.changed.notify_waiters();
        Ok(())
    }

    pub fn set_disk(&self, s: disk::Settings) -> Result<()> {
        disk::save_settings(s)?;
        let mut m = self.inner.lock().unwrap();
        m.disk_settings = s;
        m.disk = Volume::now(s);
        drop(m);
        self.changed.notify_waiters();
        Ok(())
    }
    /// The disk as it is right now, not as it was at the last look.
    pub fn volume(&self) -> Volume {
        let mut m = self.inner.lock().unwrap();
        m.disk = Volume::now(m.disk_settings);
        m.disk.unwrap_or_default()
    }

    pub fn snapshot(&self) -> Snapshot {
        let m = self.inner.lock().unwrap();
        let mut items: Vec<Item> = m.active.values().map(|a| Item { key: a.req.key.clone(), label: a.req.label.clone(), remote: false, current_mb: a.current, peak_mb: a.peak, processes: a.processes })
            .chain(m.hosted.iter().map(|(k, h)| Item { key: k.clone(), label: h.label.clone(), remote: true, current_mb: h.current, peak_mb: h.peak, processes: h.processes })).collect();
        items.sort_by(|a, b| b.current_mb.cmp(&a.current_mb).then_with(|| a.key.cmp(&b.key)));
        Snapshot {
            total_mb: m.total, available_mb: m.available, interline_mb: m.interline, items,
            queue: m.queue.iter().filter(|t| !t.reason.is_empty()).map(|t| Waiting { key: t.key.clone(), label: t.label.clone(), estimate_mb: t.estimate, reason: t.reason.clone() }).collect(),
            settings: m.settings, limits: m.settings.resolve(m.total), disk: m.disk.unwrap_or_default(),
        }
    }

    fn sample(&self, sys: &mut System) {
        sys.refresh_memory();
        // Threads are left out: each would report the whole program's memory again.
        sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().without_tasks().with_memory());
        let mut m = self.inner.lock().unwrap();
        m.total = sys.total_memory() / MB;
        m.available = sys.available_memory() / MB;
        m.interline = sys.process(Pid::from_u32(std::process::id())).map_or(0, |p| p.memory() / MB);
        let ceiling = m.settings.resolve(m.total).step_limit_mb;
        for a in m.active.values_mut() {
            let Some(root) = a.pid else { continue };
            (a.current, a.processes) = weigh(sys, root);
            a.peak = a.peak.max(a.current);
            if a.current > ceiling { a.limit.cancel(); }
        }
        for h in m.hosted.values_mut() { (h.current, h.processes) = weigh(sys, h.pid); h.peak = h.peak.max(h.current); }
        m.disk = Volume::now(m.disk_settings);
        m.guard_disk();
    }
    /// Measures often while something runs, slowly while someone looks, and not at all otherwise.
    pub async fn watch(self, publish: impl Fn(Snapshot)) {
        let mut sys = crate::proc::system();
        let mut idle = false;
        loop {
            let changed = self.changed.notified();
            let (busy, seen) = { let m = self.inner.lock().unwrap(); (!m.active.is_empty() || !m.queue.is_empty(), self.viewers.load(Ordering::Relaxed) > 0) };
            if !busy && !seen {
                if !idle { sys = crate::proc::system(); idle = true; } // the process table is worth more than the rest of the program
                changed.await;
                continue;
            }
            idle = false;
            self.sample(&mut sys);
            if seen { publish(self.snapshot()); }
            // Something new started or ended: look again soon, but let it get going first.
            tokio::select! { () = tokio::time::sleep(Duration::from_millis(if busy { 1000 } else { 5000 })) => {}, () = changed => tokio::time::sleep(Duration::from_millis(150)).await }
        }
    }
    /// Returns once a page is open.
    pub async fn watched(&self) {
        loop {
            let changed = self.changed.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            if self.viewers.load(Ordering::Relaxed) > 0 { return; }
            changed.await;
        }
    }
    pub fn viewer(&self, on: bool) {
        if on { self.viewers.fetch_add(1, Ordering::Relaxed); } else { self.viewers.fetch_sub(1, Ordering::Relaxed); }
        self.changed.notify_waiters();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn mem(settings: Settings, total: u64, available: u64) -> Memory {
        Memory { inner: Arc::new(Mutex::new(Inner { settings, total, available, ..Inner::default() })), changed: Arc::new(Notify::new()), viewers: Arc::default() }
    }
    fn req(key: &str) -> Request { Request { key: key.into(), label: key.into(), kind: "claude" } }
    async fn soon<T>(f: impl Future<Output = T>) -> Option<T> { tokio::time::timeout(Duration::from_millis(80), f).await.ok() }

    #[tokio::test]
    async fn waits_for_budget_then_starts_in_order() {
        let m = mem(Settings { budget_mb: 1000, reserve_mb: 1, ..Settings::default() }, 16_000, 9_000);
        let stop = CancellationToken::new();
        let a = m.admit(req("a"), &stop).await.unwrap();
        let mut b = Box::pin(m.admit(req("b"), &stop));
        assert!(soon(&mut b).await.is_none(), "600 + 600 does not fit in 1000");
        assert!(m.snapshot().queue[0].reason.contains("over the budget"));
        let mut c = Box::pin(m.admit(req("c"), &stop));
        assert!(soon(&mut c).await.is_none());
        drop(a);
        let b = soon(&mut b).await.expect("b is next").unwrap();
        assert!(soon(&mut c).await.is_none());
        drop(b);
        assert!(soon(&mut c).await.is_some());
    }
    #[tokio::test]
    async fn stopping_leaves_the_line_and_force_skips_it() {
        let m = mem(Settings { max_agents: 1, reserve_mb: 1, ..Settings::default() }, 16_000, 9_000);
        let (go, halt) = (CancellationToken::new(), CancellationToken::new());
        let _a = m.admit(req("a"), &go).await.unwrap();
        let mut b = Box::pin(m.admit(req("b"), &halt));
        assert!(soon(&mut b).await.is_none());
        halt.cancel();
        assert!(b.await.is_err());
        assert!(m.snapshot().queue.is_empty());
        let mut c = Box::pin(m.admit(req("c"), &go));
        assert!(soon(&mut c).await.is_none());
        m.force("c").unwrap();
        assert!(soon(&mut c).await.is_some());
    }
    #[tokio::test]
    async fn a_full_computer_makes_even_the_first_wait() {
        let m = mem(Settings::default(), 16_000, 700);
        assert!(soon(m.admit(req("a"), &CancellationToken::new())).await.is_none());
    }
    #[tokio::test]
    async fn a_filling_disk_first_holds_new_steps_then_stops_running_ones() {
        let m = mem(Settings { reserve_mb: 1, ..Settings::default() }, 16_000, 9_000);
        let stop = CancellationToken::new();
        let a = m.admit(req("a"), &stop).await.unwrap();
        let limit = m.track(&a, None);
        let fill = |free| { let mut i = m.inner.lock().unwrap(); i.disk = Some(Volume { total_mb: 500_000, free_mb: free, reserve_mb: 8000, set_mb: 0 }); i.guard_disk(); };
        fill(5000);
        assert!(!limit.is_cancelled());
        assert!(soon(m.admit(req("b"), &stop)).await.is_none(), "a new step waits");
        fill(900);
        assert!(limit.is_cancelled());
        assert!(m.over_limit(&a).to_string().contains("only 900 MB of the disk"));
    }
    #[test]
    fn learns_from_what_ran_before() {
        let mut i = Inner::default();
        assert_eq!(i.estimate("codex"), 300);
        for p in [900, 1200, 700] { i.learn("codex", p); }
        assert_eq!(i.estimate("codex"), 1200);
    }
}
