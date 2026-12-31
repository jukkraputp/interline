//! Keeps each vendor's own remote access running, so sessions on this computer show up in the
//! Claude app and the ChatGPT app. Interline starts and watches them. It never sees what is said.
use crate::paths::Real;
use crate::lang::tr;
use crate::say;
use crate::accounts::{self, bin, env_for};
use crate::bridge::Bridge;
use crate::error::user;
use crate::library::base_name;
use crate::paths::{HOME, at, write_atomic};
use crate::proc::{self, Keep};
use crate::types::*;
use anyhow::{Context, Result};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::Path;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio_util::sync::CancellationToken;

struct Watched { status: RemoteStatus, stop: CancellationToken, again: Arc<tokio::sync::Notify> }
pub struct Remotes { bridge: Arc<Bridge>, all: Mutex<BTreeMap<String, Watched>> }

impl Remotes {
    pub fn new(bridge: Arc<Bridge>) -> Arc<Remotes> {
        let me = Arc::new(Remotes { bridge, all: Mutex::default() });
        let saved: Vec<Remote> = std::fs::read_to_string(at("remotes.yaml")).ok().and_then(|t| serde_yaml_ng::from_str(&t).ok()).unwrap_or_default();
        for r in saved { me.begin(r); }
        tokio::spawn(me.clone().keep_awake());
        me
    }
    pub fn list(&self) -> Vec<RemoteStatus> { self.all.lock().unwrap().values().map(|w| w.status.clone()).collect() }
    fn save(&self) -> Result<()> { write_atomic(&at("remotes.yaml"), &serde_yaml_ng::to_string(&self.list().into_iter().map(|s| s.remote).collect::<Vec<_>>())?) }

    pub fn turn_on(self: &Arc<Self>, r: Remote) -> Result<()> {
        accounts::full(&accounts::get_for(&r.account, r.agent)?.id)?;
        if r.agent == Agent::Claude && !r.path.as_deref().is_some_and(|p| Path::new(p).is_dir()) { return Err(user(tr("Pick the folder to open the Claude remote in", "Claude ต้องเลือกโฟลเดอร์ที่จะเปิดรีโมต"))); }
        // Two servers in one folder would archive each other's sessions.
        for s in self.list() { if s.remote.agent == r.agent && s.remote.path == r.path && (r.agent == Agent::Claude || s.remote.account == r.account) { self.drop_one(&s.key); } }
        self.begin(r);
        self.save()
    }
    pub async fn turn_off(&self, key: &str) -> Result<()> {
        let Some(s) = self.drop_one(key) else { return Ok(()) };
        self.save()?;
        self.tell();
        if s.remote.agent == Agent::Codex {
            codex_stop(&accounts::get(&s.remote.account)?).await;
        }
        Ok(())
    }
    /// Opens an account's remotes again, after the way it signs in has changed.
    pub fn restart(self: &Arc<Self>, account: &str) {
        for s in self.list() { if s.remote.account == account && s.remote.agent == Agent::Claude { self.drop_one(&s.key); self.begin(s.remote); } }
    }
    pub fn retry(&self, key: &str) { if let Some(w) = self.all.lock().unwrap().get(key) { w.again.notify_one(); } }
    /// Goes on with those that waited for this account to be signed in.
    pub fn retry_waiting(&self, account: &str) { for s in self.list() { if s.remote.account == account && s.state == RemoteState::You { self.retry(&s.key); } } }
    fn drop_one(&self, key: &str) -> Option<RemoteStatus> {
        let w = self.all.lock().unwrap().remove(key)?;
        w.stop.cancel();
        self.bridge.memory.host(key, "", None);
        Some(w.status)
    }
    /// Claude's servers belong to this program and end with it. Their sessions can be picked up again for some hours.
    pub async fn shutdown(&self) {
        let any = { let all = self.all.lock().unwrap(); for w in all.values() { w.stop.cancel(); } all.values().any(|w| w.status.remote.agent == Agent::Claude) };
        if any { tokio::time::sleep(Duration::from_millis(1500)).await; }
    }

    fn begin(self: &Arc<Self>, remote: Remote) {
        let key = remote.key();
        let (stop, again) = (CancellationToken::new(), Arc::new(tokio::sync::Notify::new()));
        self.all.lock().unwrap().insert(key.clone(), Watched { status: RemoteStatus { key: key.clone(), remote: remote.clone(), state: RemoteState::Starting, detail: String::new(), url: None, need: None }, stop: stop.clone(), again: again.clone() });
        self.tell();
        let me = self.clone();
        tokio::spawn(async move {
            let mut wait = Duration::from_secs(5);
            while !stop.is_cancelled() {
                me.set(&key, RemoteState::Starting, tr("Starting", "กำลังเปิด"), None);
                let began = Instant::now();
                // Asking first keeps a signed-out Codex from copying hundreds of MB just to fail.
                let signed_in = match accounts::get_for(&remote.account, remote.agent) { Ok(a) if a.local.is_some() => Err(user(say!("{ACCOUNT}The remote does not work with the account {}, because it uses a local model", "{ACCOUNT}รีโมตใช้กับบัญชี {} ไม่ได้ เพราะใช้โมเดลในเครื่อง", a.label))), Ok(a) if a.agent == Agent::Claude && a.billing != Billing::Subscription => Err(user(say!("{ACCOUNT}The remote works only with a Subscription sign-in, but the account {} uses {}", "{ACCOUNT}รีโมตใช้ได้กับการล็อกอินแบบ Subscription เท่านั้น แต่บัญชี {} ใช้ {}", a.label, if a.billing == Billing::Api { "API key" } else { "OAuth token" }))), Ok(a) => Ok(accounts::status(&a).await), Err(e) => Err(e) };
                let why = match signed_in { Err(e) => format!("{e:#}"), Ok(s) if !s.installed => s.detail, Ok(s) if !s.problem.is_empty() => format!("{ACCOUNT}{}", s.problem), Ok(s) if !s.logged_in => "not logged in".into(), Ok(_) => match remote.agent { Agent::Claude => me.claude(&key, &remote, &stop).await, Agent::Agy | Agent::Assistant => return, Agent::Codex => me.codex(&key, &remote, &stop).await }.unwrap_or_else(|e| format!("{e:#}")) };
                me.bridge.memory.host(&key, "", None);
                if stop.is_cancelled() { return; }
                if let Some((need, ask)) = needs_person(&why, remote.agent) {
                    me.set(&key, RemoteState::You, &ask, None);
                    if let Some(w) = me.all.lock().unwrap().get_mut(&key) { w.status.need = Some(need); }
                    me.tell();
                    tokio::select! { () = stop.cancelled() => return, () = again.notified() => {} }
                    continue;
                }
                if began.elapsed() > Duration::from_secs(120) { wait = Duration::from_secs(5); } // it had been fine, so start over quickly
                me.set(&key, RemoteState::Retrying, &say!("Lost. Trying again in {} seconds\n{}", "หลุด จะลองใหม่ใน {} วินาที\n{}", wait.as_secs(), proc::tail(why.trim(), 600)), None);
                tokio::select! { () = stop.cancelled() => return, () = again.notified() => {}, () = tokio::time::sleep(wait) => {} }
                wait = (wait * 2).min(Duration::from_secs(300));
            }
        });
    }
    fn set(&self, key: &str, state: RemoteState, detail: &str, url: Option<String>) {
        if let Some(w) = self.all.lock().unwrap().get_mut(key) {
            if w.status.state == state && w.status.detail == detail && w.status.url == url { return; }
            (w.status.state, w.status.detail, w.status.url, w.status.need) = (state, detail.into(), url, None);
        }
        self.tell();
    }
    fn tell(&self) { self.bridge.push(&Push::Remotes { remotes: self.list() }); }

    /// Runs `claude remote-control` in the folder until it ends, and returns the last thing it said.
    async fn claude(&self, key: &str, r: &Remote, stop: &CancellationToken) -> Result<String> {
        let (a, path) = (accounts::get_for(&r.account, Agent::Claude)?, r.path.as_deref().context(tr("There is no folder", "ไม่มีโฟลเดอร์"))?);
        let mut child = claude_command(&a, r).stdin(Stdio::null()).spawn().map_err(|e| missing(e, Agent::Claude))?;
        self.bridge.memory.host(key, &say!("Claude remote: {}", "รีโมต Claude: {}", base_name(path)), child.id());
        let watched = crate::guard::watch(child.id());
        let (out, err) = (child.stdout.take().context("stdout")?, child.stderr.take().context("stderr")?);
        let (tx, mut rx) = tokio::sync::mpsc::channel::<String>(32);
        for r in [Box::pin(out) as std::pin::Pin<Box<dyn tokio::io::AsyncRead + Send>>, Box::pin(err)] {
            let tx = tx.clone();
            tokio::spawn(async move { let mut r = r; let mut b = [0u8; 4096]; while let Ok(n @ 1..) = r.read(&mut b).await { if tx.send(String::from_utf8_lossy(&b[..n]).into_owned()).await.is_err() { return; } } });
        }
        drop(tx);
        let (mut said, mut url) = (String::new(), None);
        let settled = tokio::time::sleep(Duration::from_secs(8));
        tokio::pin!(settled);
        let mut up = false;
        loop {
            tokio::select! {
                () = stop.cancelled() => { proc::stop_gently(&mut child).await; watched.gone(); return Ok(said); }
                () = &mut settled, if !up => { up = true; self.set(key, RemoteState::On, tr("Open", "เปิดอยู่"), url.clone()); }
                got = rx.recv() => match got {
                    Some(s) => {
                        proc::push_tail(&mut said, &plain(&s), 4000);
                        if let Some(u) = find_url(&said) && url.as_ref() != Some(&u) { url = Some(u); up = true; self.set(key, RemoteState::On, tr("Open", "เปิดอยู่"), url.clone()); }
                    }
                    None => { let _ = child.wait().await; watched.gone(); return Ok(said); }
                }
            }
        }
    }

    /// Codex keeps its own background program. This starts it and looks in on it.
    async fn codex(&self, key: &str, r: &Remote, stop: &CancellationToken) -> Result<String> {
        let a = accounts::get_for(&r.account, Agent::Codex)?;
        let since = crate::bridge::now() / 1000;
        // One that is already up stays up. Starting over would only drop its connection.
        let up = codex_call(&a, "remoteControl/status/read", json!({})).await.is_ok_and(|v| v["status"] != "disabled");
        if !up {
            let mut c = proc::command(bin(Agent::Codex), &HOME, &env_for(&a));
            c.args(["remote-control", "start"]);
            // The first start copies a whole Codex into the account's folder.
            let d = tokio::select! {
                () = stop.cancelled() => return Ok(String::new()),
                d = tokio::time::timeout(Duration::from_secs(180), proc::run(c, Keep::Tail(4000))) => d.context(tr("codex remote-control start did not answer in 3 minutes", "codex remote-control start ไม่ตอบใน 3 นาที"))?.map_err(|e| missing_any(e, Agent::Codex))?,
            };
            let said = without_progress(&plain(&format!("{}\n{}", d.out, d.err)));
            // It also gives up when the first try to connect fails, though the program goes on trying by itself.
            if d.code != 0 && !said.contains("Remote control is enabled on") { return Ok(said); }
        }
        let (mut lost, mut why) = (0, String::new());
        loop {
            match codex_call(&a, "remoteControl/status/read", json!({})).await {
                Ok(v) if v["status"] == "connected" => { lost = 0; self.set(key, RemoteState::On, &say!("Open as {}", "เปิดอยู่ในชื่อ {}", v["serverName"].as_str().unwrap_or(tr("this computer", "เครื่องนี้"))), None); }
                Ok(v) => {
                    lost += 1;
                    if v["status"] == "errored" { why = codex_reason(&a, since).await.unwrap_or(why); }
                    self.set(key, RemoteState::Starting, if why.is_empty() { tr("Connecting to OpenAI", "กำลังต่อกับ OpenAI") } else { &why }, None);
                }
                Err(e) => { lost += 1; if lost > 2 { return Err(e); } }
            }
            if lost > 10 || needs_person(&why, Agent::Codex).is_some() {
                // The next try starts from nothing, with whatever login there is by then.
                codex_stop(&a).await;
                return Ok(if why.is_empty() { tr("Codex could not connect to OpenAI and did not say why", "Codex ต่อกับ OpenAI ไม่ได้ และไม่ได้บอกเหตุผล").into() } else { why });
            }
            self.bridge.memory.host(key, &say!("Codex remote: {}", "รีโมต Codex: {}", a.label), codex_pid(&a));
            tokio::select! { () = stop.cancelled() => return Ok(String::new()), () = tokio::time::sleep(Duration::from_secs(if lost > 0 { 3 } else { 30 })) => {} }
        }
    }

    async fn keep_awake(self: Arc<Self>) {
        if !cfg!(target_os = "macos") { return; }
        let mut held: Option<tokio::process::Child> = None;
        loop {
            let want = self.bridge.settings().keep_awake && self.list().iter().any(|r| r.state == RemoteState::On);
            if want && held.is_none() { held = proc::command("caffeinate", &HOME, &vec![]).args(["-i", "-s"]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().ok(); }
            if !want && let Some(mut c) = held.take() { let _ = c.kill().await; }
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    }
}

/// A note the terminal window leaves once the person has answered Claude Code's first questions.
pub fn first_done(key: &str) -> std::path::PathBuf {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut h = DefaultHasher::new();
    key.hash(&mut h);
    at("runs").join(format!("first-{:x}", h.finish()))
}
impl Remotes {
    /// Tries again by itself when that note appears.
    pub fn after_first(self: &Arc<Self>, key: String) {
        let (me, note) = (self.clone(), first_done(&key));
        let _ = std::fs::remove_file(&note);
        tokio::spawn(async move {
            for _ in 0..900 {
                tokio::time::sleep(Duration::from_secs(1)).await;
                if std::fs::remove_file(&note).is_ok() { me.retry(&key); return; }
            }
        });
    }
}

pub fn claude_command(a: &Account, r: &Remote) -> tokio::process::Command {
    let path = r.path.as_deref().unwrap_or(".");
    let mut c = proc::command(bin(Agent::Claude), Path::new(path), &env_for(a));
    c.args(claude_args(r));
    c
}
pub fn claude_args(r: &Remote) -> Vec<String> { ["remote-control", "--spawn", match r.spawn { Spawn::SameDir => "same-dir", Spawn::Worktree => "worktree" }].map(String::from).into() }
/// Gives a phone the right to use this Codex. The code is short-lived and only shown on this computer.
pub async fn pair(a: &Account) -> Result<Value> {
    let mut c = proc::command(bin(Agent::Codex), &HOME, &env_for(a));
    c.args(["remote-control", "pair", "--json"]);
    let d = tokio::time::timeout(Duration::from_secs(30), proc::run(c, Keep::Tail(4000))).await.context(tr("codex did not answer", "codex ไม่ตอบ"))??;
    let v: Option<Value> = d.out.lines().rev().find_map(|l| serde_json::from_str(l).ok()).or_else(|| serde_json::from_str(&d.out).ok());
    match v { Some(v) if d.code == 0 && v["pairingCode"].is_string() => Ok(json!({ "code": v["manualPairingCode"].as_str().or(v["pairingCode"].as_str()), "expiresAt": v["expiresAt"] })), _ => Err(user(say!("Could not get a pairing code\n{}", "ขอรหัสจับคู่ไม่ได้\n{}", plain(d.err.trim())))) }
}

fn missing(e: std::io::Error, a: Agent) -> anyhow::Error { if e.kind() == std::io::ErrorKind::NotFound { user(say!("The command {} was not found on this computer", "ไม่พบคำสั่ง {} ในเครื่อง", a.id())) } else { e.into() } }
fn missing_any(e: anyhow::Error, a: Agent) -> anyhow::Error { if e.downcast_ref::<std::io::Error>().is_some_and(|e| e.kind() == std::io::ErrorKind::NotFound) { user(say!("The command {} was not found on this computer", "ไม่พบคำสั่ง {} ในเครื่อง", a.id())) } else { e } }

/// Marks a problem found here, not by the CLI, that is fixed on the accounts page.
const ACCOUNT: &str = "account: ";
/// Problems that trying again cannot fix, and where the person fixes them.
fn needs_person(said: &str, agent: Agent) -> Option<(Need, String)> {
    if let Some(p) = said.strip_prefix(ACCOUNT) { return Some((Need::Account, p.into())); }
    if agent == Agent::Codex && [tr("OpenAI wants multi-factor", "OpenAI ให้เปิดการยืนยันตัวตน"), tr("This account has to be signed in with ChatGPT", "บัญชีนี้ต้องล็อกอินด้วย ChatGPT"), tr("OpenAI does not let this account", "OpenAI ไม่ให้บัญชีนี้")].iter().any(|k| said.starts_with(k)) { return Some((Need::Account, said.into())); }
    let s = said.to_lowercase();
    let any = |w: &[&str]| w.iter().any(|w| s.contains(w));
    let last = proc::tail(said.trim(), 400);
    if any(&[tr("was not found on this computer", "ไม่พบคำสั่ง"), tr("there is no account", "ไม่พบบัญชี")]) { return Some((Need::Account, last.into())); }
    if agent == Agent::Claude && any(&["not trusted", "trust <", "trust this", "enable remote control?", "isn't a terminal", "not a terminal"]) { return Some((Need::Terminal, tr("Claude Code has to ask you first whether you trust this folder and want Remote Control", "Claude Code ต้องถามคุณก่อนว่าเชื่อถือโฟลเดอร์นี้และเปิด Remote Control ไหม").into())); }
    if any(&["logged in", "log in", "login", "sign in", "signed in", "subscription", "unauthorized", "api-key auth", "organization's policy", "isn't enabled"]) { return Some((Need::Account, if s.trim() == "not logged in" { tr("This account is not signed in", "บัญชีนี้ยังไม่ได้ล็อกอิน").into() } else { say!("Sign in or get access first\n{last}", "ต้องล็อกอินหรือเปิดสิทธิ์ก่อน\n{last}") })); }
    if s.contains("unrecognized subcommand") || s.contains("unknown command") { return Some((Need::Update, say!("This version of the CLI has no remote yet. Update it first\n{last}", "CLI รุ่นนี้ยังไม่มีรีโมต อัปเดตก่อน\n{last}"))); }
    None
}
/// Takes out the codes that colour and move text in a terminal.
pub fn plain(s: &str) -> String {
    let (mut out, mut it) = (String::with_capacity(s.len()), s.chars().peekable());
    while let Some(c) = it.next() {
        match c {
            '\u{1b}' => match it.next() {
                Some('[') => for c in it.by_ref() { if ('@'..='~').contains(&c) { break; } },
                Some(']') => while let Some(c) = it.next() { match c { '\u{7}' => break, '\u{1b}' => { it.next(); break } _ => {} } },
                _ => {}
            },
            '\r' => out.push('\n'),
            c if c.is_control() && c != '\n' && c != '\t' => {}
            c => out.push(c),
        }
    }
    out
}
pub fn find_url(s: &str) -> Option<String> {
    let from = s.rfind("https://claude.ai/")?;
    let u: String = s[from..].chars().take_while(|c| !c.is_whitespace() && !"\"'<>│|".contains(*c)).collect();
    // Without something after it, the line may still be on its way.
    (s[from + u.len()..].chars().next().is_some()).then_some(u)
}

async fn codex_stop(a: &Account) {
    let mut c = proc::command(bin(Agent::Codex), &HOME, &env_for(a));
    c.args(["remote-control", "stop"]);
    let _ = tokio::time::timeout(Duration::from_secs(30), proc::run(c, Keep::Tail(2000))).await;
}
/// Codex reports its progress as lines of JSON, which mean nothing to a person.
fn without_progress(s: &str) -> String { s.lines().filter(|l| !l.trim_start().starts_with("{\"")).collect::<Vec<_>>().join("\n").trim().to_string() }

/// Codex says only that "the connection is errored". Why is in its own log, a small database that the
/// `sqlite3` of macOS can read.
async fn codex_reason(a: &Account, since: u64) -> Option<String> {
    let version = |p: &Path| p.file_name()?.to_str()?.strip_prefix("logs_")?.strip_suffix(".sqlite")?.parse::<u32>().ok();
    let log = std::fs::read_dir(accounts::home(a)).ok()?.flatten().map(|d| d.path()).filter(|p| version(p).is_some()).max_by_key(|p| version(p))?;
    let mut c = proc::command("sqlite3", &HOME, &vec![]);
    c.args(["-readonly", "-noheader", "-cmd", ".timeout 1000"]).arg(log).arg(format!("select feedback_log_body from logs where ts >= {since} and level in ('WARN','ERROR') and target like '%remote_control%' and feedback_log_body like '%error=%' order by id desc limit 1"));
    let d = tokio::time::timeout(Duration::from_secs(5), proc::run(c, Keep::Head(8000))).await.ok()?.ok()?;
    if d.code == 0 { explain(&d.out) } else { None }
}
/// What went wrong, out of one line of that log, with what to do about the causes that are known.
fn explain(line: &str) -> Option<String> {
    let from = line.find("error=")? + 6;
    let rest = &line[from..];
    let raw = proc::clip(rest[..[" error_kind=", " reconnect_attempt="].iter().filter_map(|k| rest.find(k)).min().unwrap_or(rest.len())].trim(), 400);
    let s = raw.to_lowercase();
    let known = if s.contains("multi-factor") || s.contains("mfa") {
        tr("OpenAI wants multi-factor authentication (MFA) on your ChatGPT account before you use a remote. Turn it on, then sign in again", "OpenAI ให้เปิดการยืนยันตัวตนหลายขั้น (MFA) ในบัญชี ChatGPT ก่อนใช้รีโมต เปิดแล้วกดล็อกอินใหม่")
    } else if s.contains("409") || s.contains("already online") {
        tr("OpenAI says this computer already has a remote open. It may be the ChatGPT app on this Mac, or an earlier connection that has not run out. If the remote is on in the ChatGPT app, use that one and close this one", "OpenAI บอกว่าเครื่องนี้ต่อรีโมตอยู่แล้ว อาจเป็นแอพ ChatGPT บน Mac หรือการต่อครั้งก่อนที่ยังไม่หมดอายุ ถ้าเปิดรีโมตในแอพ ChatGPT ไว้ ให้ใช้อันนั้นและปิดอันนี้")
    } else if s.contains("requires chatgpt authentication") {
        tr("This account has to be signed in with ChatGPT, not an API key", "บัญชีนี้ต้องล็อกอินด้วย ChatGPT ไม่ใช่ API key")
    } else if s.contains("403") || s.contains("401") {
        tr("OpenAI does not let this account use a remote. Try signing in again. For a team account, an admin may have to allow it first", "OpenAI ไม่ให้บัญชีนี้ใช้รีโมต ลองล็อกอินใหม่ ถ้าเป็นบัญชีของทีม ผู้ดูแลอาจต้องเปิดให้ก่อน")
    } else if s.contains("timed out") || s.contains("dns") || s.contains("connect error") || s.contains("proxy") || s.contains("503") || s.contains("502") {
        tr("Could not reach chatgpt.com. Check the network, VPN and proxy", "ต่อกับ chatgpt.com ไม่ได้ เช็กเน็ต VPN และ proxy")
    } else { tr("Codex could not connect to OpenAI", "Codex ต่อกับ OpenAI ไม่ได้") };
    Some(say!("{known}\nCodex says: {raw}", "{known}\nCodex บอกว่า: {raw}"))
}

/// Asks the background Codex something. `app-server proxy` only passes bytes along, and the
/// other end of its socket speaks WebSocket, so this does the small part of that needed here.
async fn codex_call(a: &Account, method: &str, params: Value) -> Result<Value> { codex_talk(a, async |b| b.ask(method, params).await).await }
type Pipe = BufReader<tokio::process::ChildStdout>;
/// An open line to the background Codex.
struct Back { i: tokio::process::ChildStdin, o: Pipe, n: u64 }
impl Back {
    async fn ask(&mut self, method: &str, params: Value) -> Result<Value> {
        self.n += 1;
        self.i.write_all(&frame(&json!({ "id": self.n, "method": method, "params": params }))?).await?;
        while let Some(mut v) = message(&mut self.o).await? {
            if v["id"] == self.n && v.get("method").is_none() { if v["error"].is_null() { return Ok(v["result"].take()); } anyhow::bail!("{}", v["error"]["message"]); }
        }
        anyhow::bail!("{}", say!("The Codex in the background closed the connection", "ตัว Codex เบื้องหลังปิดการเชื่อมต่อ"))
    }
}
async fn codex_talk<T>(a: &Account, work: impl AsyncFnOnce(&mut Back) -> Result<T>) -> Result<T> {
    let mut c = proc::command(bin(Agent::Codex), &HOME, &env_for(a));
    let mut child = c.args(["app-server", "proxy"]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true).spawn()?;
    let mut b = Back { i: child.stdin.take().context("stdin")?, o: BufReader::new(child.stdout.take().context("stdout")?), n: 0 };
    let talk = async {
        // The key only has to be 16 bytes in base64. Nothing here depends on it being secret.
        b.i.write_all(b"GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: cGVyc29uYWwtaGFybmVzcw==\r\nSec-WebSocket-Version: 13\r\n\r\n").await?;
        let (mut line, mut first) = (String::new(), true);
        loop {
            line.clear();
            if b.o.read_line(&mut line).await? == 0 { anyhow::bail!("{}", say!("The Codex in the background is not running", "ตัว Codex เบื้องหลังไม่ได้วิ่งอยู่")); }
            if first && !line.contains(" 101 ") { anyhow::bail!("{}", say!("The Codex in the background did not accept the connection: {}", "ตัว Codex เบื้องหลังไม่รับการเชื่อมต่อ: {}", line.trim())); }
            first = false;
            if line.trim().is_empty() { break; }
        }
        b.ask("initialize", json!({ "clientInfo": { "name": "interline", "title": "Interline", "version": env!("CARGO_PKG_VERSION") }, "capabilities": { "experimentalApi": true, "requestAttestation": false } })).await?;
        b.i.write_all(&frame(&json!({ "method": "initialized" }))?).await?;
        work(&mut b).await
    };
    let r = tokio::time::timeout(Duration::from_secs(10), talk).await.unwrap_or_else(|_| Err(anyhow::anyhow!("{}", say!("The Codex in the background did not answer", "ตัว Codex เบื้องหลังไม่ตอบ"))));
    let _ = child.kill().await;
    r
}
/// Whether the background Codex runs a session, so that its turns can be reached.
pub async fn reaches(a: &Account, thread: &str) -> bool {
    (!cfg!(unix) || accounts::home(a).join("app-server-control/app-server-control.sock").exists())
        && codex_call(a, "thread/read", json!({ "threadId": thread, "includeTurns": false })).await.is_ok_and(|v| v["thread"]["status"]["type"] == "active")
}
/// Puts a message into the turn that a session is at, where the background Codex runs it. False when it does not, or is at no turn:
/// a session in an app of its own is out of reach. An error means that it is not known whether the message went in.
pub async fn steer(a: &Account, thread: &str, text: &str) -> Result<bool> {
    // Without one running there is nobody to ask.
    if cfg!(unix) && !accounts::home(a).join("app-server-control/app-server-control.sock").exists() { return Ok(false); }
    let mut sent = false;
    let r = codex_talk(a, async |b| {
        if b.ask("thread/read", json!({ "threadId": thread, "includeTurns": false })).await?["thread"]["status"]["type"] != "active" { return Ok(false); }
        let t = b.ask("thread/turns/list", json!({ "threadId": thread, "limit": 1, "sortDirection": "desc", "itemsView": "notLoaded" })).await?["data"][0].take();
        let Some(turn) = t["id"].as_str().filter(|_| t["status"] == "inProgress") else { return Ok(false) };
        sent = true;
        // It says no when that turn is over, or is of a kind that takes nothing.
        match b.ask("turn/steer", json!({ "threadId": thread, "expectedTurnId": turn, "input": [{ "type": "text", "text": text, "text_elements": [] }] })).await {
            Ok(_) => Ok(true),
            Err(e) if e.downcast_ref::<std::io::Error>().is_some() => Err(e),
            Err(_) => { sent = false; Ok(false) }
        }
    }).await;
    if sent { r } else { Ok(r.unwrap_or(false)) }
}
/// One WebSocket text message from a client, which has to be masked.
fn frame(v: &Value) -> Result<Vec<u8>> {
    let (body, mut mask) = (v.to_string().into_bytes(), [0u8; 4]);
    getrandom::fill(&mut mask).map_err(|e| anyhow::anyhow!("{e}"))?;
    let mut f = vec![0x81];
    match body.len() {
        n if n < 126 => f.push(0x80 | n as u8),
        n if n <= 0xffff => { f.push(0x80 | 126); f.extend((n as u16).to_be_bytes()); }
        n => { f.push(0x80 | 127); f.extend((n as u64).to_be_bytes()); }
    }
    f.extend(mask);
    f.extend(body.iter().enumerate().map(|(i, b)| b ^ mask[i % 4]));
    Ok(f)
}
/// The next JSON message from the server, joined if it came in parts. `None` once it closes.
async fn message<R: tokio::io::AsyncRead + Unpin>(o: &mut R) -> Result<Option<Value>> {
    let mut whole = Vec::new();
    loop {
        let mut h = [0u8; 2];
        if o.read_exact(&mut h).await.is_err() { return Ok(None); }
        let n = match h[1] & 0x7f { 126 => u64::from(o.read_u16().await?), 127 => o.read_u64().await?, n => u64::from(n) };
        if n > 1 << 24 { anyhow::bail!("{}", say!("A message from Codex was unusually long", "ข้อความจาก Codex ยาวผิดปกติ")); }
        let mut part = vec![0; n as usize];
        o.read_exact(&mut part).await?;
        match h[0] & 0x0f { 8 => return Ok(None), 0..=2 => whole.extend(part), _ => continue }
        if h[0] & 0x80 != 0 { return Ok(Some(serde_json::from_slice(&whole).unwrap_or_default())); }
    }
}
fn codex_pid(a: &Account) -> Option<u32> {
    let dir = accounts::home(a).join("packages/app-server-daemon").real().ok()?;
    proc::with_program_under(&dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_what_a_terminal_program_prints() {
        let s = plain("\u{1b}[2J\u{1b}[1;32mReady\u{1b}[0m \u{1b}]8;;x\u{7}https://claude.ai/code/session_01AB?m=0\u{1b}]8;;\u{7}\r\nspace");
        assert_eq!(find_url(&s).as_deref(), Some("https://claude.ai/code/session_01AB?m=0"));
        assert_eq!(find_url("https://claude.ai/code/ses"), None, "still arriving");
    }
    #[test]
    fn knows_what_only_the_person_can_fix() {
        assert!(needs_person("Error: You must be logged in to use Remote Control.", Agent::Claude).is_some());
        assert!(needs_person("Workspace not trusted", Agent::Claude).is_some_and(|(n, _)| n == Need::Terminal));
        assert!(needs_person("network unreachable", Agent::Claude).is_none());
    }
    #[test]
    fn says_why_codex_cannot_connect() {
        let line = |e: &str| format!("failed to connect to app-server remote control websocket websocket_url=wss://chatgpt.com/x server_name=vm error={e} error_kind=Other reconnect_attempt=5 has_enrollment=false");
        let mfa = explain(&line("remote control server enrollment failed at `https://chatgpt.com/enroll`: HTTP 403 Forbidden, body: {\"detail\":\"Multi-factor authentication required\"}")).unwrap();
        assert!(mfa.contains("MFA") && !mfa.contains("reconnect_attempt"));
        assert_eq!(needs_person(&mfa, Agent::Codex).unwrap().0, Need::Account);
        let busy = explain(&line("HTTP error: 409 Conflict {\"detail\":\"Remote app server already online\"}")).unwrap();
        assert!(busy.contains("already has a remote open") && needs_person(&busy, Agent::Codex).is_none(), "this one can pass by itself");
        assert_eq!(explain("connected"), None);
        assert_eq!(without_progress("{\"timestampMs\":1}\n{\"stage\":\"pid_write\"}\nError: no"), "Error: no");
    }
    #[tokio::test]
    async fn speaks_enough_websocket() {
        let f = frame(&json!({ "a": "x".repeat(200) })).unwrap();
        assert_eq!((f[0], f[1], f.len()), (0x81, 0x80 | 126, 8 + 208));
        let got = |b: &'static [u8]| async move { let mut b = b; message(&mut b).await.unwrap() };
        assert_eq!(got(b"\x89\x00\x01\x04{\"id\x80\x04\":2}").await, Some(json!({ "id": 2 })), "a ping, then a message in two parts");
        assert_eq!(got(b"\x88\x00").await, None, "closed");
    }
    /// Needs a real Codex whose background program is running:
    /// `CODEX_HOME=... INTERLINE_CODEX_BIN=... cargo test -- --ignored`
    #[tokio::test]
    #[ignore]
    async fn reads_the_real_daemon() {
        let a: Account = serde_json::from_value(json!({ "id": "codex", "label": "Codex", "agent": "codex", "billing": "subscription" })).unwrap();
        let v = codex_call(&a, "remoteControl/status/read", json!({})).await.unwrap();
        assert!(v["status"].is_string(), "{v}");
        let pid = codex_pid(&a).expect("finds the program");
        let args = std::fs::read_to_string(format!("/proc/{pid}/cmdline")).unwrap_or_default();
        assert!(args.is_empty() || args.contains("--listen"), "the server, not its updater: {args}");
    }
}
