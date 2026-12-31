//! Writes to sessions that are open outside Interline, each through the door that its CLI has for this:
//! `codex queue`, and the inbox that every Claude Code session keeps for messages from its neighbours.
//! What comes of a message is read from the session's own record.
use crate::accounts;
use crate::error::user;
use crate::paths::HOME;
use crate::proc::{self, Keep};
use crate::types::*;
use anyhow::Result;
use serde_json::{Value, json};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// A command line holds only so much.
const MOST: usize = 100_000;

pub fn plain(id: &str) -> bool { !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') && !id.starts_with('-') }
/// One that was killed leaves its note and its inbox behind.
#[cfg(unix)]
fn running(pid: u64) -> bool {
    // Signal 0 only asks. A program of someone else's is there too, but may not be asked.
    i32::try_from(pid).is_ok_and(|p| p > 0 && (unsafe { libc::kill(p, 0) } == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)))
}
#[cfg(not(unix))]
fn running(_: u64) -> bool { true }
/// The inbox of an open Claude Code session. Each notes where it is, by the number of its program.
fn inbox(home: &Path, id: &str) -> Option<PathBuf> {
    std::fs::read_dir(home.join("sessions")).ok()?.flatten().filter(|f| f.path().extension().is_some_and(|e| e == "json")).find_map(|f| {
        let v: Value = serde_json::from_str(&std::fs::read_to_string(f.path()).ok()?).ok()?;
        (v["sessionId"] == id && v["pid"].as_u64().is_none_or(running)).then(|| v["messagingSocketPath"].as_str().map(PathBuf::from)).flatten().filter(|p| p.exists())
    })
}
/// Whether a message can get to it now.
pub fn reachable(a: &Account, id: &str) -> bool {
    match a.agent { Agent::Codex => true, Agent::Claude => cfg!(unix) && inbox(&accounts::home(a), id).is_some(), Agent::Agy | Agent::Assistant => false }
}
/// Hands the text over. Codex reads it when it is free, Claude Code also between two steps of its work.
/// An error means that it did not arrive, and false that this is not known.
pub async fn put(a: &Account, id: &str, text: &str) -> Result<bool> {
    if !plain(id) { return Err(user("That is not the id of a session.")); }
    if text.len() > MOST { return Err(user("The message is too long. Write it to a file and send the path.")); }
    match a.agent {
        Agent::Codex => {
            let mut c = proc::command(accounts::bin(a.agent), &HOME, &accounts::env_for(a));
            c.args(["queue", "--thread", id]).arg(format!("--message={text}"));
            // It may have written the message down and only not said so in time.
            let Ok(d) = tokio::time::timeout(Duration::from_secs(30), proc::run(c, Keep::Head(8000))).await else { return Ok(false) };
            let d = d?;
            if d.code == 0 { return Ok(true); }
            if d.err.contains("unrecognized subcommand") || d.err.contains("unexpected argument") { return Err(user("Codex CLI on this computer is too old to take messages for open sessions. It needs 0.149 or later: codex update")); }
            Err(user(format!("Codex did not take the message: {}", proc::tail(d.err.lines().rfind(|l| !l.trim().is_empty() && !l.starts_with("WARNING")).unwrap_or("it gave no reason"), 600))))
        }
        Agent::Claude => {
            let door = inbox(&accounts::home(a), id).ok_or_else(|| user("That Claude Code session cannot be reached: it is closed, or older than 2.1.224, or messages between sessions are switched off in it."))?;
            knock(&door, &format!("{}\n", json!({ "type": "user", "message": { "role": "user", "content": text } }))).await
        }
        Agent::Agy | Agent::Assistant => Err(user("AGY has no way to take a message from outside.")),
    }
}
#[cfg(unix)]
async fn knock(door: &Path, line: &str) -> Result<bool> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let no = |e: String| user(format!("That Claude Code session did not take the message: {e}"));
    let mut s = match tokio::time::timeout(Duration::from_secs(5), tokio::net::UnixStream::connect(door)).await { Ok(s) => s.map_err(|e| no(e.to_string()))?, Err(_) => return Err(no("it does not answer".into())) };
    let give = async {
        s.write_all(line.as_bytes()).await?;
        s.shutdown().await?;
        // It hangs up once it has read the line.
        let mut rest = [0u8; 256];
        while s.read(&mut rest).await? > 0 {}
        std::io::Result::Ok(())
    };
    // From the first byte on it may have been read, whatever goes wrong after that.
    Ok(matches!(tokio::time::timeout(Duration::from_secs(5), give).await, Ok(Ok(()))))
}
#[cfg(not(unix))]
async fn knock(_: &Path, _: &str) -> Result<bool> { Err(user("Messages to Claude Code sessions outside Interline work on macOS and Linux only.")) }

#[derive(Debug, PartialEq)]
pub enum Heard { Nothing, /** It is in the CLI's own line. */ Lined, Arrived, Answer(String), Broken(String) }
/// What a sender can be told meanwhile. `Quiet` says whether it has been so for long.
pub enum News { Lined, Read, Quiet(bool) }
/// Follows the record of a session from the moment before a message was sent.
struct Ear { agent: Agent, mark: String, at: u64, rest: Vec<u8>, lined: bool, arrived: bool, said: Option<String>, worked: bool, next: bool }
impl Ear {
    fn new(agent: Agent, mark: &str, at: u64) -> Ear { Ear { agent, mark: mark.into(), at, rest: vec![], lined: false, arrived: false, said: None, worked: false, next: false } }
    fn listen(&mut self, file: &Path) -> Heard {
        let mut new = vec![];
        if let Ok(mut f) = std::fs::File::open(file) && f.seek(SeekFrom::Start(self.at)).is_ok() { let _ = f.take(16 << 20).read_to_end(&mut new); }
        self.at += new.len() as u64;
        self.rest.append(&mut new);
        // A line may still be on its way.
        let whole = self.rest.iter().rposition(|b| *b == b'\n').map_or(0, |i| i + 1);
        let lines: Vec<u8> = self.rest.drain(..whole).collect();
        for l in String::from_utf8_lossy(&lines).lines() { match self.line(l) { Heard::Nothing | Heard::Lined | Heard::Arrived => {} end => return end } }
        if self.arrived { Heard::Arrived } else if self.lined { Heard::Lined } else { Heard::Nothing }
    }
    /// What there is to pass on of a turn that ended without last words.
    fn unfinished(&mut self) -> String {
        self.said.take().map_or_else(|| "(It ended without a word.)".into(), |t| format!("(It ended its turn without a closing word. The last it said:)\n\n{t}"))
    }
    fn line(&mut self, l: &str) -> Heard {
        // Claude Code first notes that a message is in line, which is not yet that it was read.
        if !self.arrived { if l.contains(&self.mark) { if l.contains("\"type\":\"queue-operation\"") { self.lined = true; } else { self.arrived = true; } } return Heard::Nothing; }
        let Ok(r) = serde_json::from_str::<Value>(l) else { return Heard::Nothing };
        match self.agent {
            Agent::Codex => match r["payload"]["type"].as_str().filter(|_| r["type"] == "event_msg") {
                Some("task_complete") => return Heard::Answer(r["payload"]["last_agent_message"].as_str().unwrap_or("(It ended without a word.)").into()),
                Some("turn_aborted") => return Heard::Broken("That session was stopped before it was done.".into()),
                _ => {}
            },
            _ if r["isSidechain"] == true => {}
            _ => {
                let m = &r["message"];
                let text = || m["content"].as_array().into_iter().flatten().filter_map(|c| c["text"].as_str()).collect::<Vec<_>>().join("\n");
                if r["type"] == "user" && text().starts_with("[Request interrupted") { return Heard::Broken("The person stopped that session before it was done.".into()); }
                // A turn that ended on a tool leaves no word of it. What the next one says is for somebody else. Its start is
                // a message taken from the line that then stands as one of its own: one taken in amid a turn does not.
                match r["type"].as_str() {
                    Some("queue-operation") if r["operation"] == "dequeue" => self.next = self.worked,
                    Some("user") if std::mem::take(&mut self.next) && !m["content"].as_array().is_some_and(|c| c.iter().any(|b| b["type"] == "tool_result")) => return Heard::Answer(self.unfinished()),
                    Some("assistant") => (self.worked, self.next) = (true, false),
                    _ => {}
                }
                if r["type"] == "assistant" {
                    if r["isApiErrorMessage"] == true { return Heard::Broken(format!("That session could not finish: {}", text())); }
                    if !text().trim().is_empty() { self.said = Some(text()); }
                    // The end of a turn stands on its last words.
                    if m["stop_reason"].as_str().is_some_and(|s| s != "tool_use" && s != "pause_turn") && let Some(t) = self.said.take() { return Heard::Answer(t); }
                }
            }
        }
        Heard::Nothing
    }
}

/// A look at whether a session is known to be idle.
pub type Look = std::pin::Pin<Box<dyn Future<Output = bool> + Send>>;
/// Tells that a turn is over when no row says so: one that ends on a tool call has no last words. The session has to be
/// free on two looks, with nothing new in its record since before the first. A look may be some seconds old, hence the times.
#[derive(Default)]
struct Lull { at: u64, since: Duration, asked: Option<Duration>, free: bool }
impl Lull {
    const QUIET: Duration = Duration::from_secs(5);
    const APART: Duration = Duration::from_secs(10);
    /// Whether it is time to look if the session is free. `at` is how far its record has been read.
    fn due(&mut self, at: u64, t: Duration) -> bool {
        if self.at != at { *self = Lull { at, since: t, ..Lull::default() }; }
        t.saturating_sub(self.since) >= Lull::QUIET && self.asked.is_none_or(|a| t.saturating_sub(a) >= Lull::APART)
    }
    /// Takes in what that look said. True once the turn is over.
    fn over(&mut self, free: bool, t: Duration) -> bool { self.asked = Some(t); std::mem::replace(&mut self.free, free) && free }
}

/// How long the record of a session is now. What comes of a message is behind that.
pub fn end_of(a: &Account, id: &str, folder: &str) -> u64 { crate::sessions::find_record(a, id, folder).and_then(|f| f.metadata().ok()).map_or(0, |m| m.len()) }
/// What the whole record says about a message that was sent some time ago.
pub fn look_back(a: &Account, id: &str, folder: &str, mark: &str) -> Heard {
    let Some(f) = crate::sessions::find_record(a, id, folder) else { return Heard::Nothing };
    let mut ear = Ear::new(a.agent, mark, 0);
    loop {
        let at = ear.at;
        let h = ear.listen(&f);
        if ear.at == at || matches!(h, Heard::Answer(_) | Heard::Broken(_)) { return h; }
    }
}
/// Stays for the answer to a message that was handed over. `mark` stands in the message and nowhere else, and `at` is where the record ended before it.
/// `free` looks whether the session is known to be idle.
pub async fn listen(a: &Account, id: &str, folder: &str, mark: &str, at: u64, news: impl Fn(News), free: impl Fn() -> Look) -> Result<String> {
    let (mut file, mut ear, mut lull, since) = (None, Ear::new(a.agent, mark, at), Lull::default(), tokio::time::Instant::now());
    loop {
        if file.is_none() { file = crate::sessions::find_record(a, id, folder); }
        match file.as_ref().map_or(Heard::Nothing, |f| ear.listen(f)) {
            Heard::Answer(t) => { news(News::Read); return Ok(proc::clip(&t, 45_000)); }
            Heard::Broken(why) => { news(News::Read); return Err(user(why)); }
            Heard::Arrived => {
                news(News::Read);
                // Codex notes the end of every turn.
                if a.agent == Agent::Claude && lull.due(ear.at, since.elapsed()) {
                    let is = free().await;
                    if lull.over(is, since.elapsed()) {
                        // It may have gone on during the look.
                        let read = ear.at;
                        match file.as_ref().map_or(Heard::Nothing, |f| ear.listen(f)) {
                            Heard::Answer(t) => return Ok(proc::clip(&t, 45_000)),
                            Heard::Broken(why) => return Err(user(why)),
                            _ if ear.at == read => return Ok(proc::clip(&ear.unfinished(), 45_000)),
                            _ => {}
                        }
                    }
                }
            }
            h => {
                news(if h == Heard::Lined { News::Lined } else { News::Quiet(since.elapsed() > Duration::from_secs(20)) });
                if a.agent == Agent::Claude && !reachable(a, id) { return Err(user("That session was closed before it was seen to read the message.")); }
            }
        }
        if since.elapsed() > Duration::from_secs(12 * 3600) { return Err(user("That session has not answered for 12 hours.")); }
        tokio::time::sleep(Duration::from_millis(if since.elapsed() < Duration::from_secs(120) { 500 } else { 4000 })).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn hear(e: &mut Ear, rows: &[Value]) -> Vec<Heard> { rows.iter().map(|r| e.line(&r.to_string())).collect() }
    #[test]
    fn hears_the_answer_to_its_own_message_only() {
        let turn = |t: &str| json!({ "type": "event_msg", "payload": { "type": "task_complete", "last_agent_message": t } });
        let mut e = Ear::new(Agent::Codex, "[/Interline ab1]", 0);
        let got = hear(&mut e, &[turn("the one before"), json!({ "type": "response_item", "payload": { "type": "message", "role": "user", "content": [{ "text": "x\n[/Interline ab1]" }] } }), turn("GO")]);
        assert_eq!(got, [Heard::Nothing, Heard::Nothing, Heard::Answer("GO".into())]);
        let says = |t: &str, stop: Value| json!({ "type": "assistant", "message": { "content": [{ "type": "text", "text": t }], "stop_reason": stop } });
        let mut e = Ear::new(Agent::Claude, "[/Interline ab1]", 0);
        let got = hear(&mut e, &[
            json!({ "type": "queue-operation", "content": "[/Interline ab1]" }), says("old", json!("end_turn")), json!({ "type": "user", "isMeta": true, "message": { "content": "[/Interline ab1]" } }),
            says("let me look", json!("tool_use")), json!({ "type": "assistant", "isSidechain": true, "message": { "content": [{ "type": "text", "text": "a part" }], "stop_reason": "end_turn" } }), says("READY", json!("end_turn")),
        ]);
        assert_eq!(got.last(), Some(&Heard::Answer("READY".into()))); assert!(got[..5].iter().all(|h| *h == Heard::Nothing));
    }
    #[test]
    fn a_turn_that_ends_on_a_tool_is_over_once_the_session_stays_free() {
        let s = Duration::from_secs;
        let mut l = Lull::default();
        assert!(!l.due(10, s(100)) && !l.due(10, s(104)) && l.due(10, s(105)), "quiet for a while first");
        assert!(!l.over(true, s(106)), "one look may be old");
        assert!(!l.due(10, s(115)) && l.due(10, s(116)) && l.over(true, s(116)));
        // Anything new in the record, or a look at which it works, starts it over.
        let mut l = Lull::default();
        l.due(10, s(0)); assert!(!l.over(true, s(5)) && !l.due(20, s(15)) && l.due(20, s(20)) && !l.over(true, s(20)));
        assert!(!l.over(false, s(30)) && !l.over(true, s(40)) && l.over(true, s(50)));
        let row = |kind: &str| json!({ "type": "assistant", "message": { "content": [{ "type": kind, "text": "on it" }], "stop_reason": "tool_use" } });
        let mut e = Ear::new(Agent::Claude, "[/Interline ab1]", 0);
        assert!(hear(&mut e, &[json!({ "type": "user", "message": { "content": "[/Interline ab1]" } }), row("text"), json!({ "type": "user", "message": { "content": [{ "type": "tool_result" }] } })]).iter().all(|h| *h == Heard::Nothing));
        assert!(e.unfinished().ends_with("\n\non it")); assert_eq!(e.unfinished(), "(It ended without a word.)");
    }
    #[test]
    fn what_a_later_turn_says_is_not_the_answer() {
        let user = |c: Value| json!({ "type": "user", "message": { "content": c } });
        let says = |t: &str, stop: &str| json!({ "type": "assistant", "message": { "content": [{ "type": "text", "text": t }], "stop_reason": stop } });
        let (mine, result, taken) = (user(json!("[/Interline ab1]")), user(json!([{ "type": "tool_result" }])), json!({ "type": "queue-operation", "operation": "dequeue" }));
        let last = |rows: &[Value]| hear(&mut Ear::new(Agent::Claude, "[/Interline ab1]", 0), rows).into_iter().find(|h| *h != Heard::Nothing);
        let (next, other) = (user(json!("[/Interline cd2]")), says("for cd2", "end_turn"));
        let Some(Heard::Answer(a)) = last(&[taken.clone(), mine.clone(), says("on it", "tool_use"), result.clone(), taken.clone(), next.clone(), other.clone()]) else { panic!("nothing heard") };
        assert!(a.ends_with("\n\non it"), "{a}");
        assert_eq!(last(&[mine.clone(), says("", "tool_use"), result.clone(), taken.clone(), next.clone(), other.clone()]), Some(Heard::Answer("(It ended without a word.)".into())));
        // Taken in amid the turn, before a result or without a row of its own, or together with this one: the turn goes on.
        let done = says("done", "end_turn");
        for amid in [vec![mine.clone(), says("on it", "tool_use"), taken.clone(), result.clone(), done.clone()], vec![mine.clone(), says("on it", "tool_use"), result.clone(), taken.clone(), done.clone()],
            vec![mine.clone(), taken.clone(), next.clone(), done.clone()], vec![mine.clone(), says("on it", "tool_use"), result.clone(), next.clone(), done.clone()]] {
            assert_eq!(last(&amid), Some(Heard::Answer("done".into())));
        }
    }
    #[test]
    fn a_line_that_is_only_half_there_is_waited_for() {
        let f = std::env::temp_dir().join(format!("interline-ear-{}", std::process::id()));
        let end = "{\"type\":\"event_msg\",\"payload\":{\"type\":\"task_complete\",\"last_agent_message\":\"ได้\"}}\n";
        std::fs::write(&f, format!("before\n[/Interline z]\n{}", &end[..40])).unwrap();
        let mut e = Ear::new(Agent::Codex, "[/Interline z]", 7);
        assert_eq!(e.listen(&f), Heard::Arrived);
        std::fs::write(&f, format!("before\n[/Interline z]\n{end}")).unwrap();
        assert_eq!(e.listen(&f), Heard::Answer("ได้".into()));
        std::fs::remove_file(f).unwrap();
    }
    #[test]
    fn takes_only_what_can_be_an_id() { assert!(plain("01a2-b") && !plain("--resume") && !plain("a/b") && !plain("")); }
    #[cfg(unix)]
    #[tokio::test]
    async fn says_only_what_it_knows_about_an_inbox() {
        use tokio::io::AsyncReadExt;
        let door = std::env::temp_dir().join(format!("interline-door-{}", std::process::id()));
        assert!(knock(&door, "x\n").await.is_err(), "nobody is there");
        let l = tokio::net::UnixListener::bind(&door).unwrap();
        let there = tokio::spawn(async move { let (mut a, _) = l.accept().await.unwrap(); let mut t = String::new(); a.read_to_string(&mut t).await.unwrap(); drop(a); let (b, _) = l.accept().await.unwrap(); tokio::time::sleep(Duration::from_secs(8)).await; drop(b); t });
        assert!(knock(&door, "hello\n").await.unwrap());
        assert!(!knock(&door, "hello\n").await.unwrap(), "taken, but never read as far as is known");
        assert_eq!(there.await.unwrap(), "hello\n");
        std::fs::remove_file(door).unwrap();
    }
}
