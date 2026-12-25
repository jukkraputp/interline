//! Writes to sessions that are open outside Interline, each through the door that its CLI has for this:
//! `codex queue`, and the inbox that every Claude Code session keeps for messages from its neighbours.
//! What comes of a message is read from the session's own record.
use crate::accounts;
use crate::error::{Stopped, user};
use crate::paths::HOME;
use crate::proc::{self, Keep};
use crate::types::*;
use anyhow::Result;
use serde_json::{Value, json};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

/// A command line holds only so much.
const MOST: usize = 100_000;

fn plain(id: &str) -> bool { !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') && !id.starts_with('-') }
/// The inbox of an open Claude Code session. Each notes where it is, by the number of its program.
fn inbox(home: &Path, id: &str) -> Option<PathBuf> {
    std::fs::read_dir(home.join("sessions")).ok()?.flatten().filter(|f| f.path().extension().is_some_and(|e| e == "json")).find_map(|f| {
        let v: Value = serde_json::from_str(&std::fs::read_to_string(f.path()).ok()?).ok()?;
        (v["sessionId"] == id).then(|| v["messagingSocketPath"].as_str().map(PathBuf::from)).flatten().filter(|p| p.exists())
    })
}
/// Whether a message can get to it now.
pub fn reachable(a: &Account, id: &str) -> bool {
    match a.agent { Agent::Codex => true, Agent::Claude => inbox(&accounts::home(a), id).is_some(), Agent::Agy => false }
}
/// Hands the text over. Codex reads it when it is free, Claude Code also between two steps of its work.
pub async fn put(a: &Account, id: &str, text: &str) -> Result<()> {
    if !plain(id) { return Err(user("That is not the id of a session.")); }
    if text.len() > MOST { return Err(user("The message is too long. Write it to a file and send the path.")); }
    match a.agent {
        Agent::Codex => {
            let mut c = proc::command(accounts::bin(a.agent), &HOME, &accounts::env_for(a));
            c.args(["queue", "--thread", id]).arg(format!("--message={text}"));
            let d = tokio::time::timeout(Duration::from_secs(30), proc::run(c, Keep::Head(8000))).await.map_err(|_| user("Codex did not take the message within 30 seconds."))??;
            if d.code == 0 { return Ok(()); }
            if d.err.contains("unrecognized subcommand") || d.err.contains("unexpected argument") { return Err(user("Codex CLI on this computer is too old to take messages for open sessions. It needs 0.149 or later: codex update")); }
            Err(user(format!("Codex did not take the message: {}", proc::tail(d.err.lines().rfind(|l| !l.trim().is_empty() && !l.starts_with("WARNING")).unwrap_or("it gave no reason"), 600))))
        }
        Agent::Claude => {
            let door = inbox(&accounts::home(a), id).ok_or_else(|| user("That Claude Code session cannot be reached: it is closed, or older than 2.1.224, or messages between sessions are switched off in it."))?;
            knock(&door, &format!("{}\n", json!({ "type": "user", "message": { "role": "user", "content": text } }))).await
        }
        Agent::Agy => Err(user("AGY has no way to take a message from outside.")),
    }
}
#[cfg(unix)]
async fn knock(door: &Path, line: &str) -> Result<()> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let work = async {
        let mut s = tokio::net::UnixStream::connect(door).await?;
        s.write_all(line.as_bytes()).await?;
        s.shutdown().await?;
        // It hangs up once it has read the line.
        let mut rest = [0u8; 256];
        while s.read(&mut rest).await.is_ok_and(|n| n > 0) {}
        std::io::Result::Ok(())
    };
    match tokio::time::timeout(Duration::from_secs(5), work).await { Ok(Err(e)) => Err(user(format!("That Claude Code session did not take the message: {e}"))), _ => Ok(()) }
}
#[cfg(not(unix))]
async fn knock(_: &Path, _: &str) -> Result<()> { Err(user("Messages to Claude Code sessions outside Interline work on macOS and Linux only.")) }

#[derive(Debug, PartialEq)]
enum Heard { Nothing, Arrived, Answer(String), Broken(String) }
/// Follows the record of a session from the moment before a message was sent.
struct Ear { agent: Agent, mark: String, at: u64, rest: Vec<u8>, arrived: bool, said: Option<String> }
impl Ear {
    fn new(agent: Agent, mark: &str, at: u64) -> Ear { Ear { agent, mark: mark.into(), at, rest: vec![], arrived: false, said: None } }
    fn listen(&mut self, file: &Path) -> Heard {
        let mut new = vec![];
        if let Ok(mut f) = std::fs::File::open(file) && f.seek(SeekFrom::Start(self.at)).is_ok() { let _ = f.take(16 << 20).read_to_end(&mut new); }
        self.at += new.len() as u64;
        self.rest.append(&mut new);
        // A line may still be on its way.
        let whole = self.rest.iter().rposition(|b| *b == b'\n').map_or(0, |i| i + 1);
        let lines: Vec<u8> = self.rest.drain(..whole).collect();
        for l in String::from_utf8_lossy(&lines).lines() { match self.line(l) { Heard::Nothing | Heard::Arrived => {} end => return end } }
        if self.arrived { Heard::Arrived } else { Heard::Nothing }
    }
    fn line(&mut self, l: &str) -> Heard {
        // Claude Code first notes that a message is in line, which is not yet that it was read.
        if !self.arrived { self.arrived = l.contains(&self.mark) && !l.contains("\"type\":\"queue-operation\""); return Heard::Nothing; }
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

/// Sends one message to a session outside, and stays for the answer with `wait`. `mark` stands in the text and nowhere else.
#[allow(clippy::too_many_arguments)]
pub async fn letter(a: &Account, id: &str, folder: &str, text: &str, mark: &str, wait: bool, doing: impl Fn(&str), begun: impl FnOnce(), stop: &CancellationToken) -> Result<String> {
    let record = || crate::sessions::find_record(a, id, folder);
    let mut file = record();
    let from = file.as_ref().and_then(|f| f.metadata().ok()).map_or(0, |m| m.len());
    put(a, id, text).await?;
    let (mut ear, mut begun, since) = (Ear::new(a.agent, mark, from), Some(begun), tokio::time::Instant::now());
    loop {
        if file.is_none() { file = record(); }
        match file.as_ref().map_or(Heard::Nothing, |f| ear.listen(f)) {
            Heard::Answer(t) => { if let Some(f) = begun.take() { f(); } return Ok(proc::clip(&t, 45_000)); }
            Heard::Broken(why) => return Err(user(why)),
            Heard::Arrived => { if let Some(f) = begun.take() { f(); } doing("กำลังทำงานใน session นั้น"); }
            Heard::Nothing => {
                doing(if since.elapsed() < Duration::from_secs(20) { "ส่งแล้ว รอ session นั้นอ่าน" } else { "ส่งแล้ว session นั้นยังไม่ว่าง หรือรอคุณอนุญาตให้รับข้อความ" });
                if a.agent == Agent::Claude && !reachable(a, id) { return Err(user("That session was closed before it read the message.")); }
            }
        }
        if since.elapsed() > Duration::from_secs(12 * 3600) { return Err(user("That session has not answered for 12 hours.")); }
        let pause = if since.elapsed() < Duration::from_secs(120) { 500 } else { 4000 };
        tokio::select! { () = stop.cancelled(), if wait => return Err(Stopped.into()), () = stop.cancelled(), if !wait => return Ok(String::new()), () = tokio::time::sleep(Duration::from_millis(pause)) => {} }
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
}
