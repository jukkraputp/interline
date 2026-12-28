//! Child programs. Stopping one also stops everything it started.
use crate::say;
use crate::error::Stopped;
use crate::memory::{Memory, Permit};
use anyhow::{Context, Result};
use std::collections::HashSet;
use std::ffi::OsStr;
use std::path::Path;
use std::process::Stdio;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::process::{Child, Command};
use tokio_util::sync::CancellationToken;

pub type Env = Vec<(String, Option<String>)>;

/// Windows gives a console window to every program that has none to share, unless it is told not to.
pub trait Quiet { fn quiet(&mut self) -> &mut Self; /** For one that the person is to see, in the window that is there. */ fn shown(&mut self) -> &mut Self; }
macro_rules! quiet { ($($t:ty),*) => { $(impl Quiet for $t {
    fn quiet(&mut self) -> &mut Self { #[cfg(windows)] { #[allow(unused_imports)] use std::os::windows::process::CommandExt; self.creation_flags(0x0800_0000); } self }
    fn shown(&mut self) -> &mut Self { #[cfg(windows)] { #[allow(unused_imports)] use std::os::windows::process::CommandExt; self.creation_flags(0); } self }
})* } }
quiet!(Command, std::process::Command);
/// Where a program is, and what has to come before its own arguments.
pub fn find(program: &OsStr) -> Option<(std::path::PathBuf, Option<std::path::PathBuf>)> {
    // Finds `claude.cmd` as well as `claude.exe` on Windows.
    let at = which::which(program).ok()?;
    if cfg!(windows) && at.extension().is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat")) && let Some((p, first)) = std::fs::read_to_string(&at).ok().and_then(|t| crate::windows::behind(&at, &t)) {
        return Some((which::which(&p).unwrap_or(p), first));
    }
    Some((at, None))
}
pub fn command(program: impl AsRef<OsStr>, cwd: &Path, env: &Env) -> Command {
    let (resolved, first) = find(program.as_ref()).unwrap_or_else(|| (program.as_ref().into(), None));
    let mut c = Command::new(resolved);
    c.args(first).quiet();
    c.current_dir(cwd).kill_on_drop(true).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(unix)] c.process_group(0);
    for (k, v) in env { match v { Some(v) => c.env(k, v), None => c.env_remove(k) }; }
    c
}
pub fn shell(line: &str, cwd: &Path) -> Command {
    let mut c;
    #[cfg(windows)] { c = command("cmd", cwd, &vec![]); c.arg("/d").arg("/s").arg("/c").raw_arg(format!("\"{line}\"")); }
    #[cfg(not(windows))] { c = command("/bin/sh", cwd, &vec![]); c.arg("-c").arg(line); }
    c
}

/// Every process under `root`, including ones that were left behind in its process group.
pub fn tree(sys: &System, root: u32) -> HashSet<Pid> {
    let mut found = HashSet::from([Pid::from_u32(root)]);
    #[cfg(unix)]
    for pid in sys.processes().keys() {
        // SAFETY: getpgid only reads, and returns -1 for a process that is gone.
        if unsafe { libc::getpgid(pid.as_u32() as i32) } == root as i32 { found.insert(*pid); }
    }
    loop {
        let before = found.len();
        for (pid, p) in sys.processes() { if p.parent().is_some_and(|x| found.contains(&x)) { found.insert(*pid); } }
        if found.len() == before { return found; }
    }
}
/// Fails only on systems that this program does not run on.
pub fn system() -> System { System::new().expect("this system can report its processes") }
pub fn processes() -> System {
    let mut s = system();
    s.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().without_tasks());
    s
}

/// A program and all it started, each with the time it began. The number of one that has ended may come to stand for another.
pub fn whole(root: u32) -> Vec<(Pid, u64)> { let sys = processes(); tree(&sys, root).into_iter().filter_map(|p| Some((p, sys.process(p)?.start_time()))).collect() }
/// Signals those that are still there, and what they have started since.
pub fn signal(of: &[(Pid, u64)], hard: bool) {
    let sys = processes();
    let all: HashSet<Pid> = of.iter().filter(|(p, at)| sys.process(*p).is_some_and(|x| x.start_time() == *at)).flat_map(|(p, _)| tree(&sys, p.as_u32())).collect();
    for pid in all {
        #[cfg(unix)]
        // SAFETY: plain kill(2) on processes Interline started.
        unsafe { libc::kill(pid.as_u32() as i32, if hard { libc::SIGKILL } else { libc::SIGTERM }); }
        #[cfg(not(unix))]
        if let Some(p) = sys.process(pid) { let _ = hard; p.kill(); }
    }
}
/// Asks nicely, then insists after two seconds. Returns once the program is gone.
pub async fn stop(child: &mut Child) {
    let Some(pid) = child.id() else { return };
    let all = whole(pid);
    signal(&all, false);
    let slow = tokio::time::timeout(std::time::Duration::from_secs(2), child.wait()).await.is_err();
    // What it started may take no notice and stay when the program itself has gone.
    signal(&all, true);
    if slow { let _ = child.wait().await; }
}

#[derive(Clone, Copy)]
pub enum Keep { Head(usize), Tail(usize) }

/// Collects a stream without ever holding much more than was asked for.
async fn collect(mut r: impl AsyncRead + Unpin, keep: Keep) -> String {
    let mut kept: Vec<u8> = Vec::new();
    let mut buf = vec![0u8; 16 * 1024];
    while let Ok(n @ 1..) = r.read(&mut buf).await {
        match keep {
            Keep::Head(max) => { let room = max.saturating_sub(kept.len()); kept.extend_from_slice(&buf[..n.min(room)]); }
            Keep::Tail(max) => { kept.extend_from_slice(&buf[..n]); if kept.len() > max * 2 { kept.drain(..kept.len() - max); } }
        }
    }
    if let Keep::Tail(max) = keep && kept.len() > max { kept.drain(..kept.len() - max); }
    // A Thai letter is three bytes, so a cut can leave a broken one at either end.
    String::from_utf8_lossy(&kept).trim_matches('\u{fffd}').to_string()
}

pub struct Done { pub code: i32, pub out: String, pub err: String }

/// Runs a short helper program to the end.
pub async fn run(mut cmd: Command, keep: Keep) -> Result<Done> {
    let mut child = cmd.stdin(Stdio::null()).spawn()?;
    let (o, e) = (child.stdout.take().context("stdout")?, child.stderr.take().context("stderr")?);
    let (out, err) = tokio::join!(collect(o, keep), collect(e, Keep::Tail(8000)));
    Ok(Done { code: child.wait().await?.code().unwrap_or(1), out, err })
}

/// Runs one of the person's own commands under the memory limits.
pub async fn run_step(mut cmd: Command, stop_on: &CancellationToken, memory: &Memory, permit: &Permit) -> Result<Done> {
    let mut child = cmd.stdin(Stdio::null()).spawn()?;
    let limit = memory.track(permit, child.id());
    let (o, e) = (child.stdout.take().context("stdout")?, child.stderr.take().context("stderr")?);
    // Both streams go to one place in the order they arrive, the way a terminal shows them.
    let (tx, mut rx) = tokio::sync::mpsc::channel::<String>(16);
    let tx2 = tx.clone();
    let pump = |r, tx: tokio::sync::mpsc::Sender<String>| async move { read_into(r, tx).await };
    tokio::spawn(pump(Box::pin(o) as std::pin::Pin<Box<dyn AsyncRead + Send>>, tx));
    tokio::spawn(pump(Box::pin(e), tx2));
    let mut out = String::new();
    const LIMIT: usize = 60_000;
    loop {
        tokio::select! {
            () = stop_on.cancelled() => { stop(&mut child).await; return Err(Stopped.into()); }
            () = limit.cancelled() => { stop(&mut child).await; return Err(memory.over_limit(permit)); }
            // The pipes stay open while a background process the command left behind still holds them.
            status = child.wait() => {
                while let Ok(Some(s)) = tokio::time::timeout(std::time::Duration::from_millis(300), rx.recv()).await { push_tail(&mut out, &s, LIMIT); }
                return Ok(Done { code: status?.code().unwrap_or(1), out, err: String::new() });
            }
            Some(s) = rx.recv() => { push_tail(&mut out, &s, LIMIT); }
        }
    }
}
async fn read_into(r: std::pin::Pin<Box<dyn AsyncRead + Send>>, tx: tokio::sync::mpsc::Sender<String>) {
    let mut r = r;
    let mut carry: Vec<u8> = Vec::new();
    let mut buf = vec![0u8; 8192];
    while let Ok(n @ 1..) = r.read(&mut buf).await {
        carry.extend_from_slice(&buf[..n]);
        let whole = match std::str::from_utf8(&carry) { Err(e) if e.error_len().is_none() => e.valid_up_to(), _ => carry.len() };
        let s = String::from_utf8_lossy(&carry[..whole]).into_owned();
        carry.drain(..whole);
        if tx.send(s).await.is_err() { return; }
    }
}
/// Appends, dropping the oldest text once there is twice as much as wanted.
pub fn push_tail(out: &mut String, s: &str, max: usize) {
    out.push_str(s);
    if out.len() > max * 2 {
        let mut cut = out.len() - max;
        while !out.is_char_boundary(cut) { cut += 1; }
        out.drain(..cut);
    }
}
/// The first `max` bytes, cut between letters, with a note of how much is missing.
/// The first line that says something, for a title. At most `max` characters.
pub fn headline(s: &str, max: usize) -> String {
    let l = s.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or_default();
    if l.chars().count() <= max { l.into() } else { l.chars().take(max - 1).chain(['…']).collect() }
}
pub fn clip(s: &str, max: usize) -> String {
    if s.len() <= max { return s.to_string(); }
    let mut cut = max;
    while !s.is_char_boundary(cut) { cut -= 1; }
    say!("{}\n… {} characters left out", "{}\n… ตัดออก {} ตัวอักษร", &s[..cut], s[cut..].chars().count())
}
pub fn tail(s: &str, max: usize) -> &str {
    let mut cut = s.len().saturating_sub(max);
    while !s.is_char_boundary(cut) { cut += 1; }
    &s[cut..]
}
/// Lets a program say goodbye first: only it is told to stop, and what it started gets time to follow.
pub async fn stop_gently(child: &mut Child) {
    #[cfg(unix)]
    if let Some(pid) = child.id() {
        // SAFETY: plain kill(2) on a program Interline started.
        unsafe { libc::kill(pid as i32, libc::SIGINT); }
        if tokio::time::timeout(std::time::Duration::from_secs(5), child.wait()).await.is_ok() { return; }
    }
    stop(child).await;
}
/// The outermost running program whose file lies under `dir`.
pub fn with_program_under(dir: &Path) -> Option<u32> {
    let mut s = system();
    s.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().without_tasks().with_memory().with_exe(sysinfo::UpdateKind::Always));
    let ours = |p: &sysinfo::Process| p.exe().is_some_and(|e| e.starts_with(dir));
    s.processes().iter().filter(|(_, p)| ours(p) && !p.parent().and_then(|x| s.process(x)).is_some_and(ours)).max_by_key(|(_, p)| p.memory()).map(|(pid, _)| pid.as_u32())
}
