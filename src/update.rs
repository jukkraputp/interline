//! Looks for a newer Interline and builds it with the person's own cargo, from the same place it was
//! installed from. Nothing is fetched ready-made.
use crate::bridge::Bridge;
use crate::error::user;
use crate::proc::{self, Env, Keep, clip};
use crate::types::Push;
use crate::{app, paths};
use anyhow::{Context, Result};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, BufReader};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
const DAY: Duration = Duration::from_secs(24 * 3600);
fn repo() -> String { std::env::var("INTERLINE_REPO").unwrap_or_else(|_| env!("CARGO_PKG_REPOSITORY").into()) }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Stage { #[default] Idle, Checking, Building, Ready, Failed }
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub stage: Stage,
    /// The newest one there is, when it is newer than this.
    pub latest: Option<String>,
    /// The newest one with a tag, whichever that is. None says that there is nothing to compare with yet.
    pub tagged: Option<String>,
    pub checked_at: Option<u64>,
    /// What cargo is on, or what went wrong.
    pub detail: String,
    /// Why this copy cannot replace itself.
    pub blocked: Option<String>,
}
pub struct Updates { bridge: Arc<Bridge>, now: Mutex<Status> }

fn quiet_env() -> Env { vec![("GIT_TERMINAL_PROMPT".into(), Some("0".into())), ("LC_ALL".into(), Some("C".into())), ("CARGO_TERM_COLOR".into(), Some("never".into()))] }
fn number(v: &str) -> Option<[u64; 3]> {
    let mut p = v.trim().trim_start_matches('v').split('.').map(str::parse::<u64>);
    let n = [p.next()?.ok()?, p.next()?.ok()?, p.next()?.ok()?];
    p.next().is_none().then_some(n)
}
/// The highest `v1.2.3` among the lines of `git ls-remote --tags`.
fn newest(listed: &str) -> Option<String> {
    listed.lines().filter_map(|l| l.rsplit('/').next()).filter_map(|t| number(t).map(|n| (n, t))).max().map(|(_, t)| t.trim_start_matches('v').to_string())
}
fn cargo_home() -> PathBuf { std::env::var_os("CARGO_HOME").map_or_else(|| paths::user_home().join(".cargo"), PathBuf::from) }
fn installed() -> PathBuf { cargo_home().join("bin").join(if cfg!(windows) { "interline.exe" } else { "interline" }) }
/// Where `cargo` is. The app may have been opened without the shell's PATH.
fn cargo() -> Option<PathBuf> { which::which("cargo").ok().or_else(|| Some(cargo_home().join("bin/cargo")).filter(|p| p.exists())) }

fn blocked() -> Option<String> {
    let same = |a: &Path, b: &Path| a.canonicalize().ok().zip(b.canonicalize().ok()).is_some_and(|(a, b)| a == b);
    if app::bundle().is_none() && !std::env::current_exe().is_ok_and(|e| same(&e, &installed())) { return Some("ตัวนี้ไม่ได้ติดตั้งด้วย cargo install จึงอัปเดตตัวเองไม่ได้".into()); }
    if cargo().is_none() { return Some("ไม่พบ cargo ในเครื่อง ติดตั้ง Rust ก่อน เช่น brew install rust".into()); }
    None
}

impl Updates {
    pub fn new(bridge: Arc<Bridge>) -> Arc<Updates> { Arc::new(Updates { bridge, now: Mutex::new(Status { blocked: blocked(), ..Status::default() }) }) }
    pub fn status(&self) -> Status { self.now.lock().unwrap().clone() }
    fn set(&self, f: impl FnOnce(&mut Status)) {
        let mut s = self.now.lock().unwrap();
        f(&mut s);
        self.bridge.push(&Push::Update { update: s.clone() });
    }
    /// Once a day, unless the person has turned it off.
    pub async fn watch(self: Arc<Self>) {
        tokio::time::sleep(Duration::from_secs(5)).await;
        loop {
            if !self.bridge.settings().skip_updates { let _ = self.check().await; }
            tokio::time::sleep(DAY).await;
        }
    }
    pub async fn check(&self) -> Result<()> {
        if matches!(self.status().stage, Stage::Building | Stage::Checking | Stage::Ready) { return Ok(()); }
        self.set(|s| { s.stage = Stage::Checking; s.detail.clear(); s.blocked = blocked(); });
        let mut c = proc::command("git", &paths::HOME, &quiet_env());
        c.args(["ls-remote", "--tags", "--refs", &repo(), "v*"]);
        let said = match tokio::time::timeout(Duration::from_secs(20), proc::run(c, Keep::Tail(200_000))).await {
            Ok(Ok(d)) if d.code == 0 => Ok(d.out),
            Ok(Ok(d)) => Err(d.err.lines().last().unwrap_or("git ตอบผิดปกติ").to_string()),
            Ok(Err(e)) => Err(e.to_string()),
            Err(_) => Err("GitHub ไม่ตอบ".into()),
        };
        match said {
            Ok(out) => { let tagged = newest(&out); let latest = tagged.clone().filter(|v| number(v) > number(VERSION)); self.set(|s| { s.stage = Stage::Idle; s.latest = latest; s.tagged = tagged; s.checked_at = Some(crate::bridge::now()); }); Ok(()) }
            Err(e) => { let e = format!("เช็กอัปเดตไม่ได้: {e}"); self.set(|s| { s.stage = Stage::Idle; s.detail.clone_from(&e); }); Err(user(e)) }
        }
    }
    /// Starts building the newest one. It is used from the next start, which the person decides on.
    pub fn install(self: &Arc<Self>) -> Result<()> {
        let s = self.status();
        if s.stage == Stage::Building { return Ok(()); }
        if let Some(b) = blocked() { return Err(user(b)); }
        let to = s.latest.ok_or_else(|| user("เป็นเวอร์ชันล่าสุดแล้ว"))?;
        self.set(|s| { s.stage = Stage::Building; s.detail = "กำลังดาวน์โหลดโค้ด".into(); });
        let me = self.clone();
        tokio::spawn(async move {
            match me.build(&to).await {
                Ok(()) => me.set(|s| { s.stage = Stage::Ready; s.detail.clear(); }),
                Err(e) => me.set(|s| { s.stage = Stage::Failed; s.detail = format!("{e:#}"); }),
            }
        });
        Ok(())
    }
    async fn build(&self, version: &str) -> Result<()> {
        let mut c = proc::command(cargo().context("cargo")?, &paths::HOME, &quiet_env());
        c.args(["install", "--git", &repo(), "--tag", &format!("v{version}"), "--locked", "--force", "interline"]);
        let mut child = c.spawn().map_err(|e| user(format!("เปิด cargo ไม่ได้: {e}")))?;
        drop(child.stdin.take());
        self.bridge.memory.host("update", &format!("กำลัง build Interline {version}"), child.id());
        let mut lines = BufReader::new(child.stderr.take().context("stderr")?).lines();
        let mut last = String::new();
        while let Some(l) = lines.next_line().await? {
            proc::push_tail(&mut last, &format!("{l}\n"), 3000);
            let l = l.trim();
            if l.starts_with("Compiling") || l.starts_with("Downloading") || l.starts_with("Updating") { let l = clip(l, 120); self.set(|s| s.detail = l); }
        }
        let done = child.wait().await;
        self.bridge.memory.host("update", "", None);
        if !done?.success() { return Err(user(format!("build ไม่สำเร็จ ตัวที่ใช้อยู่ยังเหมือนเดิม\n{}", last.trim()))); }
        let new = installed();
        let mut c = proc::command(&new, &paths::HOME, &quiet_env());
        c.arg("--version");
        let says = proc::run(c, Keep::Head(200)).await?.out;
        if says.trim() != format!("interline {version}") { return Err(user(format!("ตัวที่ build ได้บอกเวอร์ชันว่า {}", says.trim()))); }
        for b in [app::bundle(), Some(app::place()).filter(|p| p.exists())].into_iter().flatten().collect::<std::collections::BTreeSet<_>>() { app::install(&new, &b, version)?; }
        Ok(())
    }
}
/// The program to go on as, after an update in a terminal or at login.
pub fn successor() -> PathBuf { let p = installed(); if p.exists() { p } else { std::env::current_exe().unwrap_or(p) } }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn picks_the_highest_version() {
        assert_eq!(newest("a\trefs/tags/v0.9.0\nb\trefs/tags/v0.10.0\nc\trefs/tags/v1.0.0-beta\nd\trefs/tags/vnext\n").as_deref(), Some("0.10.0"));
        assert_eq!(newest(""), None);
        assert!(number("0.10.0") > number("v0.9.9"));
    }
}
