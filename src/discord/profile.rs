//! What stands under the person's name in Discord while their agents work. The Discord app on this computer is told, over the
//! socket that it has for games. It gets the CLIs and how many sessions are at work: no names, no folders, no words.
use crate::bridge::now;
use crate::lang::tr;
use crate::say;
use crate::types::*;
use anyhow::{Result, bail};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

/// The application that the profile belongs to when the person has no bot. None has been made for Interline yet.
pub const APP: &str = "";
const HOME: &str = "https://github.com/jukkraputp/interline";
const PICTURE: &str = "https://raw.githubusercontent.com/jukkraputp/interline/main/docs/icon.png";

trait Pipe: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Pipe for T {}
/// A line to the Discord app, for as long as this is kept. The app forgets what it was told when it is dropped.
pub struct Sign { pipe: Box<dyn Pipe>, told: Value, n: u64 }

#[cfg(unix)]
async fn open() -> Option<Box<dyn Pipe>> {
    let dirs = ["XDG_RUNTIME_DIR", "TMPDIR", "TMP", "TEMP"].iter().filter_map(std::env::var_os).map(std::path::PathBuf::from).chain(["/tmp".into()]);
    for d in dirs { for sub in ["", "app/com.discordapp.Discord", "snap.discord"] { for n in 0..10 {
        if let Ok(s) = tokio::net::UnixStream::connect(d.join(sub).join(format!("discord-ipc-{n}"))).await { return Some(Box::new(s)); }
    } } }
    None
}
#[cfg(windows)]
#[allow(clippy::unused_async)]
async fn open() -> Option<Box<dyn Pipe>> {
    (0..10).find_map(|n| tokio::net::windows::named_pipe::ClientOptions::new().open(format!(r"\\.\pipe\discord-ipc-{n}")).ok()).map(|p| Box::new(p) as Box<dyn Pipe>)
}

impl Sign {
    /// None when the Discord app is not open.
    pub async fn up(app: &str) -> Result<Option<Sign>> {
        let Some(pipe) = open().await else { return Ok(None) };
        let mut s = Sign { pipe, told: Value::Null, n: 0 };
        s.send(0, &json!({ "v": 1, "client_id": app })).await?;
        s.hear().await?;
        Ok(Some(s))
    }
    async fn send(&mut self, op: u32, v: &Value) -> Result<()> {
        let b = v.to_string();
        let mut f = Vec::with_capacity(b.len() + 8);
        f.extend(op.to_le_bytes()); f.extend(u32::try_from(b.len())?.to_le_bytes()); f.extend(b.as_bytes());
        // All in one, as the app wants it.
        tokio::time::timeout(Duration::from_secs(5), self.pipe.write_all(&f)).await??;
        Ok(())
    }
    async fn hear(&mut self) -> Result<Value> {
        loop {
            let (op, v) = tokio::time::timeout(Duration::from_secs(8), async {
                let (op, n) = (self.pipe.read_u32_le().await?, self.pipe.read_u32_le().await?);
                if n > 1 << 20 { bail!("too long"); }
                let mut b = vec![0; n as usize];
                self.pipe.read_exact(&mut b).await?;
                Ok((op, serde_json::from_slice::<Value>(&b).unwrap_or_default()))
            }).await??;
            match op {
                2 => bail!("{}", v["message"].as_str().unwrap_or("closed")),
                3 => self.send(4, &v).await?,
                _ if v["evt"] == "ERROR" => bail!("{}", v["data"]["message"].as_str().unwrap_or("refused")),
                _ => return Ok(v),
            }
        }
    }
    /// Says it anew only when something about it has changed. Null takes it away.
    pub async fn show(&mut self, activity: Value) -> Result<()> {
        if activity == self.told { return Ok(()); }
        self.n += 1;
        self.send(1, &json!({ "cmd": "SET_ACTIVITY", "nonce": self.n.to_string(), "args": { "pid": std::process::id(), "activity": activity } })).await?;
        self.hear().await?;
        self.told = activity;
        Ok(())
    }
}

/// How long the sign stays after the last work.
const REST: u64 = 10 * 60_000;
/// Since when there is work, and when there last was some.
#[derive(Default)]
pub struct Work { since: Option<u64>, last: u64 }
impl Work {
    /// `all` is every open session: its CLI, and whether it is at work.
    pub fn sign(&mut self, all: &[(Agent, bool)]) -> Value {
        let busy = all.iter().filter(|(_, b)| *b).count();
        if busy > 0 { self.last = now(); self.since.get_or_insert_with(now); } else { self.since = None; }
        if now().saturating_sub(self.last) > REST { return Value::Null; }
        let mut names: Vec<&str> = [Agent::Claude, Agent::Codex, Agent::Agy].into_iter().filter(|a| all.iter().any(|(x, _)| x == a)).map(|a| if a == Agent::Claude { "Claude Code" } else { a.name() }).collect();
        if names.is_empty() { names.push("Claude Code"); }
        let state = match busy { 0 => tr("Between two jobs", "พักระหว่างงาน").to_string(), 1 => tr("1 session at work", "ทำงานอยู่ 1 session").into(), n => say!("{n} sessions at work", "ทำงานอยู่ {n} session") };
        let mut v = json!({ "name": "Interline", "type": 0, "details": names.join(" + "), "state": state,
            "assets": { "large_image": PICTURE, "large_text": tr("One bridge for Claude Code and Codex", "สะพานระหว่าง Claude Code กับ Codex") },
            "buttons": [{ "label": tr("Get Interline", "ดู Interline"), "url": HOME }] });
        if let Some(s) = self.since { v["timestamps"] = json!({ "start": s }); }
        v
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn says_how_much_goes_on_and_nothing_else() {
        let mut w = Work::default();
        assert_eq!(w.sign(&[(Agent::Codex, false)]), Value::Null, "nothing has been done yet");
        let v = w.sign(&[(Agent::Codex, true), (Agent::Claude, false), (Agent::Codex, true)]);
        assert_eq!((v["details"].as_str(), v["timestamps"]["start"].is_u64()), (Some("Claude Code + Codex"), true));
        assert_eq!(v["buttons"][0]["url"], HOME); assert!(v["buttons"][0]["label"].as_str().unwrap().encode_utf16().count() <= 32);
        let rest = w.sign(&[(Agent::Codex, false)]); assert!(rest["timestamps"].is_null() && !rest.is_null());
        w.last -= REST + 1000; assert_eq!(w.sign(&[]), Value::Null);
    }
}
