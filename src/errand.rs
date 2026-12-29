//! Signing in, and the first questions of a remote, without a terminal window. The CLI runs behind the
//! page, believing it has a terminal where it wants one. The page shows what it says and passes on the answers.
//! What is typed goes to the CLI and nowhere else: it is not kept, logged or shown again.
use crate::lang::tr;
use crate::say;
use crate::accounts::{self, bin, env_for};
use crate::bridge::Bridge;
use crate::error::user;
use crate::paths::HOME;
use crate::proc;
use crate::remote::{self, Remotes};
use crate::types::*;
#[cfg(unix)] use anyhow::Context;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::File;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "what", rename_all = "lowercase")]
pub enum What {
    /// Signs an account in.
    Login { account: String },
    /// Signs in to one of an account's connectors.
    Connector { account: String, name: String },
    /// The questions Claude Code asks before its first remote in a folder.
    Remote { #[serde(rename(serialize = "key_of"))] key: String },
    /// Claude Code begins a session in the cloud only in a terminal, where it may ask something first.
    Cloud { talk: String },
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State { Running, Done, Failed, /** It goes on in a terminal that has just opened. */ Away }
#[derive(Debug, Clone, Serialize)]
pub struct Errand {
    pub id: String,
    #[serde(flatten)] pub what: What,
    pub state: State,
    /// What the CLI shows right now.
    pub screen: String,
    /// The page to sign in on.
    pub url: Option<String>,
    /// It wants a key, and only then goes on.
    pub key: bool,
}
struct Live { errand: Errand, say: mpsc::UnboundedSender<String>, stop: CancellationToken }
pub struct Errands { bridge: Arc<Bridge>, remotes: Arc<Remotes>, all: Mutex<BTreeMap<String, Live>> }

const WIDE: u16 = 100;
/// Long enough to find a password, short enough not to be forgotten.
const LIMIT: Duration = Duration::from_secs(15 * 60);

struct Plan { account: Account, cwd: PathBuf, args: Vec<String>, terminal: bool, key: bool }

impl Errands {
    pub fn new(bridge: Arc<Bridge>, remotes: Arc<Remotes>) -> Arc<Errands> { Arc::new(Errands { bridge, remotes, all: Mutex::default() }) }
    pub fn list(&self) -> Vec<Errand> { self.all.lock().unwrap().values().map(|l| l.errand.clone()).collect() }

    fn hosts(&self) -> Result<Arc<crate::host::Hosts>> { self.bridge.hosts().ok_or_else(|| user(tr("Interline is closing", "Interline กำลังปิด"))) }
    fn plan(&self, what: &What) -> Result<Plan> {
        let words = |w: &[&str]| w.iter().map(|w| w.to_string()).collect::<Vec<_>>();
        Ok(match what {
            What::Login { account } => { let a = accounts::get(account)?; if a.local.is_some() { return Err(user(tr("This account uses a local model and needs no sign-in", "บัญชีนี้ใช้โมเดลในเครื่อง ไม่ต้องล็อกอิน"))); } let args = accounts::login_args(&a); Plan { cwd: HOME.clone(), args: words(args), terminal: a.agent != Agent::Codex, key: args.contains(&"--with-api-key"), account: a } }
            What::Connector { account, name } => { let a = accounts::full(account)?; Plan { cwd: HOME.clone(), args: words(&["mcp", "login", "--", name]), terminal: a.agent == Agent::Claude, key: false, account: a } }
            What::Remote { key } => {
                let r = self.remotes.list().into_iter().find(|r| r.key == *key).ok_or_else(|| user(tr("This remote was not found", "ไม่พบรีโมตนี้")))?.remote;
                Plan { account: accounts::get_for(&r.account, Agent::Claude)?, cwd: r.path.as_deref().unwrap_or(".").into(), args: remote::claude_args(&r), terminal: true, key: false }
            }
            What::Cloud { talk } => { let (t, words) = self.hosts()?.first_words(talk)?; Plan { account: accounts::get_for(&t.account, Agent::Claude)?, cwd: t.folder.into(), args: vec!["--cloud".into(), words], terminal: true, key: false } }
        })
    }
    pub fn start(self: &Arc<Self>, what: What) -> Result<Errand> {
        let plan = self.plan(&what)?;
        // Asking again starts over. Two sign-ins at once would wait for the same port.
        let old: Vec<String> = self.all.lock().unwrap().values().filter(|l| l.errand.what == what).map(|l| l.errand.id.clone()).collect();
        for id in old { self.end(&id); }
        let (say, said) = mpsc::unbounded_channel();
        let stop = CancellationToken::new();
        // Only where a terminal can be had behind the page.
        if !cfg!(unix) && plan.terminal {
            let line = accounts::own_command(&match &what { What::Login { account } => vec!["login", account], What::Connector { account, name } => vec!["connect", account, name], What::Remote { .. } => vec!["remote", &plan.account.id, plan.cwd.to_str().unwrap_or(".")], What::Cloud { talk } => vec!["begin", talk] });
            accounts::open_terminal(&line)?;
            let errand = Errand { id: crate::bridge::new_id(), what, state: State::Away, screen: line, url: None, key: false };
            self.all.lock().unwrap().insert(errand.id.clone(), Live { errand: errand.clone(), say, stop });
            self.tell();
            return Ok(errand);
        }
        let errand = Errand { id: crate::bridge::new_id(), what, state: State::Running, screen: String::new(), url: None, key: plan.key };
        let run = Cli::open(&plan)?;
        self.all.lock().unwrap().insert(errand.id.clone(), Live { errand: errand.clone(), say, stop: stop.clone() });
        self.tell();
        tokio::spawn(self.clone().see_through(errand.id.clone(), run, plan, said, stop));
        Ok(errand)
    }
    pub fn say(&self, id: &str, text: String) -> Result<()> {
        self.all.lock().unwrap().get(id).filter(|l| l.errand.state == State::Running).and_then(|l| l.say.send(text).ok()).ok_or_else(|| user(tr("This is over. You can start it again", "ขั้นตอนนี้จบไปแล้ว เริ่มใหม่ได้เลย")))
    }
    /// Takes it off the page, and stops it when it is still going.
    pub fn end(&self, id: &str) { if let Some(l) = self.all.lock().unwrap().remove(id) { l.stop.cancel(); } self.tell(); }
    /// The person says the questions are answered, for when that cannot be told from what is on the screen.
    pub fn answered(&self, id: &str) {
        let what = self.all.lock().unwrap().get(id).map(|l| l.errand.what.clone());
        self.end(id);
        if let Some(What::Remote { key }) = what { let me = self.remotes.clone(); tokio::spawn(async move { tokio::time::sleep(Duration::from_secs(2)).await; me.retry(&key); }); }
    }
    pub async fn shutdown(&self) {
        let any = { let all = self.all.lock().unwrap(); for l in all.values() { l.stop.cancel(); } all.values().any(|l| l.errand.state == State::Running) };
        if any { tokio::time::sleep(Duration::from_millis(300)).await; }
    }
    fn tell(&self) { self.bridge.push(&Push::Errands { errands: self.list() }); }
    fn change(&self, id: &str, f: impl FnOnce(&mut Errand)) { if let Some(l) = self.all.lock().unwrap().get_mut(id) { f(&mut l.errand); } self.tell(); }

    async fn see_through(self: Arc<Self>, id: String, mut run: Cli, plan: Plan, mut said: mpsc::UnboundedReceiver<String>, stop: CancellationToken) {
        let cloud = match self.all.lock().unwrap().get(&id).map(|l| &l.errand.what) { Some(What::Cloud { talk }) => Some(talk.clone()), _ => None };
        let first = matches!(self.all.lock().unwrap().get(&id).map(|l| &l.errand.what), Some(What::Remote { .. }));
        let mut screen = vt100::Parser::new(40, WIDE, 0);
        let (mut raw, mut secrets, mut answered) = (String::new(), Vec::<String>::new(), false);
        let over = tokio::time::sleep(LIMIT);
        tokio::pin!(over);
        let ok = loop {
            tokio::select! {
                () = stop.cancelled() => { run.out.close(); proc::stop(&mut run.child).await; if let Some(t) = &cloud && let Ok(h) = self.hosts() { h.not_begun(t, tr("Starting it was cancelled. If it had begun already, paste its link here", "ยกเลิกการเริ่มแล้ว ถ้ามันเริ่มไปแล้ว วางลิงก์ของมันที่นี่")); } return; }
                () = &mut over => { run.out.close(); proc::stop(&mut run.child).await; break false; }
                Some(text) = said.recv() => {
                    answered = true;
                    if text.trim().len() > 3 { secrets.push(text.trim().into()); }
                    run.say(&text, plan.key);
                }
                got = run.out.recv() => match got {
                    Some(b) => {
                        if plan.terminal { screen.process(&b); } else { screen.process(&String::from_utf8_lossy(&b).replace('\n', "\r\n").into_bytes()); }
                        proc::push_tail(&mut raw, &remote::plain(&String::from_utf8_lossy(&b)), 16_000);
                        let shown = without(&screen.screen().contents(), &secrets);
                        let url = link(&raw);
                        self.change(&id, |e| { e.screen = shown; if url.is_some() { e.url = url; } });
                        // Up and running, so the questions are over. The remote itself is opened anew, and watched, elsewhere.
                        // It has begun. What it goes on to show here is only a view of it, and closing that leaves it at work.
                        if let Some(t) = &cloud && let Some(at) = raw.find("claude.ai/code/") && raw[at..].contains(char::is_whitespace) && crate::host::cloud::id_in(Agent::Claude, &raw[at..]).is_some() {
                            let done = self.hosts().and_then(|h| h.connect(t, &raw[at..]));
                            tokio::time::sleep(Duration::from_secs(1)).await;
                            run.out.close(); proc::stop(&mut run.child).await;
                            break done.is_ok();
                        }
                        if first && answered && remote::find_url(&raw).is_some() && !asks(&screen.screen().contents()) { run.out.close(); proc::stop_gently(&mut run.child).await; break true; }
                    }
                    None => { let ok = run.child.wait().await.is_ok_and(|s| s.success()); break ok && cloud.is_none(); }
                }
            }
        };
        self.change(&id, |e| e.state = if ok { State::Done } else { State::Failed });
        if !ok && let Some(t) = &cloud && let Ok(h) = self.hosts() { h.not_begun(t, tr("Claude Code did not start it in the cloud", "Claude Code ยังไม่ได้เริ่มมันบน cloud")); }
        if !ok { return; }
        let what = self.all.lock().unwrap().get(&id).map(|l| l.errand.what.clone());
        match what {
            Some(What::Remote { key }) => self.remotes.retry(&key),
            Some(What::Login { account }) => { crate::host::models::forget(&account); self.remotes.retry_waiting(&account); }
            _ => {}
        }
    }
}
/// The screen without anything the person typed that may be a secret, as some prompts repeat it.
fn without(screen: &str, secrets: &[String]) -> String {
    let mut s = screen.trim().to_string();
    for x in secrets { s = s.replace(x.as_str(), "•••"); }
    // A long one is repeated piece by piece, so the whole rest of that line goes.
    if !secrets.is_empty() { s = s.lines().map(|l| match l.find("prompted >").or_else(|| l.to_lowercase().find("paste")) { Some(_) => l.split_once('>').map_or(l, |(a, _)| a), None => l }).collect::<Vec<_>>().join("\n"); }
    s
}
fn asks(screen: &str) -> bool { screen.trim_end().lines().last().is_some_and(|l| l.contains("(y/n)") || l.contains("[y/N]") || l.contains("[Y/n]")) }
/// The sign-in page. It is the one address with a question mark: the others are about help.
fn link(raw: &str) -> Option<String> {
    raw.match_indices("http").filter_map(|(i, _)| {
        let u: &str = raw[i..].split(|c: char| c.is_whitespace() || "\"'<>│".contains(c)).next()?;
        // At the very end it may still be on its way.
        ((u.starts_with("https://") || u.starts_with("http://")) && u.contains('?') && raw.len() > i + u.len()).then(|| u.to_string())
    }).last()
}

/// Runs a command of the CLI that wants a terminal but asks nothing, and gives whether it went well and what it showed.
pub async fn once(account: Account, cwd: PathBuf, args: Vec<String>, limit: Duration) -> Result<(bool, String)> {
    let mut run = Cli::open(&Plan { account, cwd, args, terminal: true, key: false })?;
    let mut screen = vt100::Parser::new(40, WIDE, 0);
    let ended = tokio::time::timeout(limit, async { while let Some(b) = run.out.recv().await { screen.process(&b); } run.child.wait().await }).await;
    if ended.is_err() { run.out.close(); proc::stop(&mut run.child).await; }
    Ok((ended.is_ok_and(|e| e.is_ok_and(|s| s.success())), screen.screen().contents().trim().to_string()))
}

/// The CLI, with its words coming in and a way to answer.
struct Cli { child: tokio::process::Child, out: mpsc::Receiver<Vec<u8>>, input: Option<File> }
impl Cli {
    fn say(&mut self, text: &str, last: bool) {
        let Some(f) = &mut self.input else { return };
        let _ = f.write_all(text.as_bytes()).and_then(|()| f.flush());
        // A key ends with the end of the input.
        if last { self.input = None; }
    }
    #[cfg(unix)]
    fn open(p: &Plan) -> Result<Cli> {
        use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
        let program = which::which(bin(p.account.agent)).map_err(|_| user(say!("The command {} was not found on this computer", "ไม่พบคำสั่ง {} ในเครื่อง", p.account.agent.id())))?;
        let mut c = tokio::process::Command::new(program);
        c.args(&p.args).current_dir(&p.cwd).kill_on_drop(true);
        for (k, v) in env_for(&p.account) { match v { Some(v) => c.env(k, v), None => c.env_remove(k) }; }
        let (tx, out) = mpsc::channel(64);
        // Reads on a thread of its own, since a terminal is not something to wait on otherwise. It reads to the very end
        // even when nobody listens: on a Mac a program cannot exit while its terminal still holds words.
        let read = |mut f: File, tx: mpsc::Sender<Vec<u8>>| { std::thread::spawn(move || { let mut b = [0u8; 8192]; while let Ok(n @ 1..) = f.read(&mut b) { let _ = tx.blocking_send(b[..n].to_vec()); } }); };
        let own = |fd: i32| -> File { // SAFETY: each descriptor was just made here and has no other owner.
            unsafe { File::from(OwnedFd::from_raw_fd(fd)) } };
        let input = if p.terminal {
            let (mut a, mut b) = (0, 0);
            let mut size = libc::winsize { ws_row: 40, ws_col: WIDE, ws_xpixel: 0, ws_ypixel: 0 };
            // SAFETY: both descriptors and the size live through the call, and the rest may be null.
            if unsafe { libc::openpty(&mut a, &mut b, std::ptr::null_mut(), std::ptr::null_mut(), &raw mut size) } != 0 { return Err(std::io::Error::last_os_error().into()); }
            let (ours, theirs) = (own(a), own(b));
            // SAFETY: plain calls on descriptors that are open. Ours must not leak into other programs, or the end would never be seen.
            unsafe {
                libc::fcntl(ours.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC);
                libc::fcntl(theirs.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC);
                let mut t: libc::termios = std::mem::zeroed();
                if libc::tcgetattr(theirs.as_raw_fd(), &mut t) == 0 { t.c_lflag &= !libc::ECHO; libc::tcsetattr(theirs.as_raw_fd(), libc::TCSANOW, &t); }
            }
            c.env("TERM", "xterm-256color").stdin(Stdio::from(theirs.try_clone()?)).stdout(Stdio::from(theirs.try_clone()?)).stderr(Stdio::from(theirs));
            // SAFETY: both calls are safe between fork and exec. They make this the program's own terminal.
            unsafe { c.pre_exec(|| { if libc::setsid() < 0 || libc::ioctl(0, libc::TIOCSCTTY as _, 0) < 0 { return Err(std::io::Error::last_os_error()); } Ok(()) }); }
            read(ours.try_clone()?, tx);
            Some(ours)
        } else {
            let pipe = || -> Result<(File, File)> { let mut f = [0; 2]; // SAFETY: the array holds the two descriptors asked for.
                if unsafe { libc::pipe(f.as_mut_ptr()) } != 0 { return Err(std::io::Error::last_os_error().into()); }
                for x in f { unsafe { libc::fcntl(x, libc::F_SETFD, libc::FD_CLOEXEC); } }
                Ok((own(f[0]), own(f[1]))) };
            let ((their_in, our_in), (our_out, their_out)) = (pipe()?, pipe()?);
            c.process_group(0).stdin(if p.key { Stdio::from(their_in) } else { Stdio::null() }).stdout(Stdio::from(their_out.try_clone()?)).stderr(Stdio::from(their_out));
            read(our_out, tx);
            p.key.then_some(our_in)
        };
        let child = c.spawn().context(tr("Could not start the CLI", "เปิด CLI ไม่ได้"))?;
        drop(c); // and with it our copies of its end, so that the end is seen
        Ok(Cli { child, out, input })
    }
    /// Without a terminal, which is enough for Codex.
    #[cfg(not(unix))]
    fn open(p: &Plan) -> Result<Cli> {
        use std::os::windows::io::OwnedHandle;
        let mut c = proc::command(bin(p.account.agent), &p.cwd, &env_for(&p.account));
        let ((out_r, out_w), (in_r, in_w)) = (std::io::pipe()?, std::io::pipe()?);
        c.args(&p.args).stdin(if p.key { Stdio::from(in_r) } else { Stdio::null() }).stdout(Stdio::from(out_w.try_clone()?)).stderr(Stdio::from(out_w));
        let child = c.spawn().map_err(|_| user(say!("The command {} was not found on this computer", "ไม่พบคำสั่ง {} ในเครื่อง", p.account.agent.id())))?;
        drop(c);
        let (tx, out) = mpsc::channel(64);
        std::thread::spawn(move || { let (mut f, mut b) = (out_r, [0u8; 8192]); while let Ok(n @ 1..) = f.read(&mut b) { let _ = tx.blocking_send(b[..n].to_vec()); } });
        Ok(Cli { child, out, input: p.key.then(|| File::from(OwnedHandle::from(in_w))) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn finds_the_page_and_hides_what_was_typed() {
        let s = "If the browser didn't open, visit:\nhttps://claude.com/cai/oauth/authorize?code=true&state=x\nMore at https://code.claude.com/docs\nPaste code here if prompted > ";
        assert_eq!(link(s).as_deref(), Some("https://claude.com/cai/oauth/authorize?code=true&state=x"));
        assert_eq!(link("https://a.b/c?d=1"), None, "it may go on");
        assert_eq!(without("Paste code here if prompted > abcd", &["abcdef#gh".into()]), "Paste code here if prompted ");
        assert!(!without("key abcdef#gh ok", &["abcdef#gh".into()]).contains("abcdef"));
        assert!(asks("Trust?\nEnable Remote Control? (y/n) \n\n") && !asks("Enable? (y/n) y\nReady"));
    }
}
