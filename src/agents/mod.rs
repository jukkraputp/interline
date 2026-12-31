//! One turn of one agent. Every CLI is spoken to in its own machine protocol, never by reading a terminal.
pub mod acp;
mod claude;
mod codex;

use crate::say;
use crate::bridge::Host;
use crate::error::Stopped;
use crate::memory::{Memory, Permit};
use crate::proc;
use crate::types::*;
use anyhow::{Context, Result, bail};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{ChildStdin, Command};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

pub struct Turn {
    pub account: Account,
    pub cwd: PathBuf,
    pub prompt: String,
    /// Rules and role. Added to the CLI's own instructions, never replacing them.
    pub system: String,
    pub system_file: PathBuf,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub access: Access,
    pub schema: Option<Value>,
    /// Session to continue.
    pub resume: Option<String>,
    /// This account has the bridge installed, so it must be switched off for the helper.
    pub has_bridge: bool,
    /// By the instructions of the folder alone, as the session that asks.
    pub plain: bool,
}
#[derive(Default)]
pub struct TurnResult { pub text: String, pub structured: Value, pub usage: Option<Usage> }

/// Nobody watches a helper, so anything that needs a person goes back to the session that asked,
/// where the vendor's own app can ask them.
const REFUSED: &str = "Not available to you as a helper. Do not look for a way around it. Finish what you can, and say in your answer what still has to be run and why.";

pub async fn run(t: Turn, host: Arc<Host>, memory: &Memory, permit: &Permit, stop: &CancellationToken) -> Result<TurnResult> {
    let agent = t.account.agent;
    let (cmd, mut talk): (Command, Box<dyn Talk>) = match agent {
        Agent::Claude => claude::start(&t, host)?,
        Agent::Codex => codex::start(&t, host)?,
        Agent::Agy => acp::start(&t, host),
        Agent::Assistant => return Err(crate::accounts::only_answers()),
    };
    drive(cmd, talk.as_mut(), agent, memory, permit, stop).await
}

/// The CLI's side of a conversation: gets each line it prints, and says when the turn is over.
trait Talk: Send {
    fn begin(&mut self, say: &Say);
    fn line(&mut self, m: Value, say: &Say) -> Result<Option<TurnResult>>;
    /// What to add when the CLI left without a word, if that says something.
    fn unheard(&self) -> Option<&'static str> { None }
}
/// Writes lines to the CLI. Cheap to clone, so an answer can be sent whenever it is ready.
#[derive(Clone)]
pub struct Say(pub mpsc::UnboundedSender<Option<String>>);
impl Say {
    pub fn send(&self, v: &Value) { let _ = self.0.send(Some(v.to_string())); }
    pub fn end(&self) { let _ = self.0.send(None); }
}
pub async fn writer(mut stdin: ChildStdin, mut rx: mpsc::UnboundedReceiver<Option<String>>) {
    while let Some(Some(mut line)) = rx.recv().await {
        line.push('\n');
        if stdin.write_all(line.as_bytes()).await.is_err() || stdin.flush().await.is_err() { return; }
    }
}

async fn drive(mut cmd: Command, talk: &mut dyn Talk, agent: Agent, memory: &Memory, permit: &Permit, stop: &CancellationToken) -> Result<TurnResult> {
    let mut child = match cmd.spawn() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => bail!("{}", say!("The command {} was not found on this computer. Install the {} CLI first", "ไม่พบคำสั่ง {} ในเครื่อง ติดตั้ง {} CLI ก่อน", agent.id(), agent.name())),
        r => r?,
    };
    let limit = memory.track(permit, child.id());
    let (tx, rx) = mpsc::unbounded_channel();
    tokio::spawn(writer(child.stdin.take().context("stdin")?, rx));
    let mut stderr = child.stderr.take().context("stderr")?;
    let errors = tokio::spawn(async move {
        let (mut s, mut buf) = (String::new(), [0u8; 4096]);
        while let Ok(n @ 1..) = stderr.read(&mut buf).await { proc::push_tail(&mut s, &String::from_utf8_lossy(&buf[..n]), 4000); }
        s
    });
    let mut out = BufReader::new(child.stdout.take().context("stdout")?);
    let say = Say(tx);
    let watched = crate::guard::watch(child.id());
    talk.begin(&say);

    let mut buf = Vec::new();
    let turn = loop {
        buf.clear();
        if buf.capacity() > 1 << 20 { buf = Vec::new(); } // one huge line must not be paid for all turn long
        tokio::select! {
            () = stop.cancelled() => break Err(Stopped.into()),
            () = limit.cancelled() => break Err(memory.over_limit(permit)),
            n = read_line(&mut out, &mut buf) => match n {
                Ok(0) | Err(_) => break Ok(None),
                Ok(_) => if let Ok(m) = serde_json::from_slice::<Value>(&buf) {
                    match talk.line(m, &say) { Ok(None) => {} Ok(done) => break Ok(done), Err(e) => break Err(e) }
                }
            }
        }
    };
    let done = match turn {
        Ok(Some(r)) => {
            // Its session is written on the way out, so give it a moment to leave by itself.
            say.end();
            tokio::select! { _ = child.wait() => {}, () = tokio::time::sleep(std::time::Duration::from_secs(5)) => {}, () = stop.cancelled() => {} }
            proc::stop(&mut child).await;
            Ok(r)
        }
        Ok(None) => {
            proc::stop(&mut child).await;
            let code = child.wait().await.ok().and_then(|s| s.code());
            let err = tokio::time::timeout(std::time::Duration::from_secs(1), errors).await.ok().and_then(Result::ok).unwrap_or_default();
            Err(anyhow::anyhow!("{}", say!("{} closed before it was done (exit {})\n{}{}", "{} ปิดตัวก่อนทำเสร็จ (exit {})\n{}{}", agent.name(), code.map_or("?".into(), |c| c.to_string()), talk.unheard().map(|s| format!("{s}\n")).unwrap_or_default(), err.trim())))
        }
        Err(e) => { proc::stop(&mut child).await; Err(e) }
    };
    watched.gone();
    done
}
async fn read_line(r: &mut BufReader<tokio::process::ChildStdout>, buf: &mut Vec<u8>) -> std::io::Result<usize> { r.read_until(b'\n', buf).await }

fn text(v: &Value) -> String { v.as_str().unwrap_or_default().to_string() }
fn relative(path: &str, cwd: &std::path::Path) -> String {
    std::path::Path::new(path).strip_prefix(cwd).ok().filter(|p| !p.as_os_str().is_empty()).map_or_else(|| path.into(), |p| p.to_string_lossy().into_owned())
}
fn signed_out(a: &Account, why: &str) -> anyhow::Error {
    crate::error::user(say!("The account \"{}\" does not work. It may not be signed in. Go to the accounts page and sign in\n{why}", "บัญชี \"{}\" ใช้ไม่ได้ อาจยังไม่ได้ล็อกอิน ไปที่หน้าบัญชีแล้วกดล็อกอิน\n{why}", a.label))
}

/// Codex reports `/bin/bash -lc 'npm test'`. People and allow-lists care about `npm test`.
pub fn unwrap_shell(command: &str) -> String {
    let inner = || -> Option<&str> {
        // "C:\\…\\powershell.exe" -Command 'npm test'
        if let Some((sh, rest)) = command.strip_prefix('"').and_then(|c| c.split_once("\" -Command ")) && sh.rsplit('\\').next().is_some_and(|n| matches!(n.to_lowercase().as_str(), "powershell.exe" | "pwsh.exe")) {
            return rest.strip_prefix('\'')?.strip_suffix('\'').filter(|s| !s.is_empty() && !s.contains('\''));
        }
        let (sh, rest) = command.split_once(' ')?;
        if !matches!(sh.rsplit('/').next()?, "sh" | "bash" | "zsh" | "dash") { return None; }
        let s = rest.trim_start().strip_prefix("-lc ").or_else(|| rest.trim_start().strip_prefix("-c "))?.trim();
        let quoted = |q: char, bad: &[char]| s.len() > 1 && s.starts_with(q) && s.ends_with(q) && !s[1..s.len() - 1].contains(bad);
        if quoted('\'', &['\'']) || quoted('"', &['"', '\\', '$', '`']) { return Some(&s[1..s.len() - 1]); }
        (!s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || "_./:=@-".contains(c))).then_some(s)
    };
    inner().unwrap_or(command).to_string()
}
/// A prefix covers a command only when the command is a single plain one, so `npm test; rm -rf ~` still asks.
pub fn allowed_by_prefix<'a>(command: &str, prefixes: impl IntoIterator<Item = &'a str>) -> bool {
    if command.contains([';', '&', '|', '`', '$', '<', '>', '(', ')', '\n', '\r', '\\']) { return false; }
    prefixes.into_iter().map(str::trim).filter(|p| !p.is_empty()).any(|p| command.strip_prefix(p).is_some_and(|r| r.is_empty() || r.starts_with(' ')))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn prefixes_cover_single_plain_commands_only() {
        assert!(allowed_by_prefix("npm test -- --watch", ["npm test"]));
        for c in ["npm test; rm -rf ~", "npm testing", "npm test && x", "npm test $(x)", "npm test > /etc/x", "rm", "npm test\nrm x"] { assert!(!allowed_by_prefix(c, ["npm test", ""]), "{c}"); }
    }
    #[test]
    fn shell_wrappers_come_off() {
        assert_eq!(unwrap_shell("/bin/bash -lc 'npm test'"), "npm test");
        assert_eq!(unwrap_shell("/bin/zsh -lc ls"), "ls");
        assert_eq!(unwrap_shell("\"C:\\\\windows\\\\v1.0\\\\powershell.exe\" -Command 'npm test'"), "npm test");
        assert_eq!(unwrap_shell("\"C:\\x\\powershell.exe\" -Command 'a' 'b'"), "\"C:\\x\\powershell.exe\" -Command 'a' 'b'");
        for c in ["/bin/bash -lc \"echo $HOME\"", "python -c 'x'", "/bin/bash -lc 'a'\\''b'"] { assert_eq!(unwrap_shell(c), c); }
    }
}
