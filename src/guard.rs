//! Interline can end without a chance to clean up: a crash, a forced quit, the system out of memory. The CLIs it runs
//! would then go on alone, still changing files, and nobody would see it. So a small second copy of this program
//! waits on a pipe that closes when the first one is gone, however that came about, and stops what is left.
use crate::proc::{self, Quiet};
use std::collections::HashSet;
use std::io::{BufRead, Write};
use std::process::{ChildStdin, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

static PIPE: Mutex<Option<ChildStdin>> = Mutex::new(None);

/// Starts the guard. Without one everything works as before, only a crash leaves programs behind.
pub fn start() {
    let Ok(me) = std::env::current_exe() else { return };
    let mut c = Command::new(me);
    c.arg("guard").stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null());
    c.quiet();
    // What ends this program from a terminal must not reach the guard.
    #[cfg(unix)] { use std::os::unix::process::CommandExt; c.process_group(0); }
    match c.spawn() {
        Ok(mut child) => { *PIPE.lock().unwrap() = child.stdin.take(); std::thread::spawn(move || child.wait()); }
        Err(e) => eprintln!("guard: {e}"),
    }
}
fn say(line: &str) {
    let mut p = PIPE.lock().unwrap();
    if p.as_mut().is_some_and(|w| writeln!(w, "{line}").and_then(|()| w.flush()).is_err()) { *p = None; }
}
/// A program that has to end with this one. Only `gone` takes it off the list: when this is dropped on the way out, the program may still be there.
pub struct Watched(Option<u32>);
pub fn watch(pid: Option<u32>) -> Watched { if let Some(p) = pid { say(&format!("+{p}")); } Watched(pid) }
impl Watched { pub fn gone(self) { if let Some(p) = self.0 { say(&format!("-{p}")); } } }

/// `interline guard`: lives as long as the program that started it, and a few seconds more when there is something left to stop.
pub fn run() {
    let mut left = HashSet::new();
    for l in std::io::stdin().lock().lines().map_while(Result::ok) {
        match (l.get(..1), l.get(1..).and_then(|p| p.parse::<u32>().ok())) { (Some("+"), Some(p)) => { left.insert(p); } (Some("-"), Some(p)) => { left.remove(&p); } _ => {} }
    }
    if left.is_empty() { return; }
    // The first signal lets a CLI finish writing its record.
    let all: Vec<_> = left.into_iter().map(proc::whole).collect();
    for t in &all { proc::signal(t, false); }
    std::thread::sleep(Duration::from_secs(2));
    for t in &all { proc::signal(t, true); }
}
