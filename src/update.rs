//! Looks for a newer Interline and puts it in place: on a Mac the ready-made program of that release, and
//! else one built here with the person's own cargo.
use crate::paths::Real;
use crate::lang::tr;
use crate::say;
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
/// Where the program is kept: with what cargo installs, or where install.sh puts it on a computer without Rust.
fn installed() -> PathBuf {
    #[cfg(windows)] let own = crate::windows::place();
    #[cfg(not(windows))] let own = paths::user_home().join(".local/bin/interline");
    let cargos = cargo_home().join("bin").join(NAME);
    if !cargos.exists() && own.exists() { own } else { cargos }
}
/// The ready-made program of a release, and where releases keep theirs. Made for Macs and Windows.
const FILE: &str = if cfg!(windows) { "interline-windows.tar.gz" } else { "interline-macos.tar.gz" };
const NAME: &str = if cfg!(windows) { "interline.exe" } else { "interline" };
fn downloads() -> Option<String> { std::env::var("INTERLINE_DOWNLOADS").ok().or_else(|| Some(format!("{}/releases/download", repo())).filter(|u| cfg!(any(target_os = "macos", windows)) && u.starts_with("https://github.com/"))) }
async fn tool(dir: &Path, program: &str, args: &[&str], limit: u64) -> Result<proc::Done> {
    let mut c = proc::command(program, dir, &quiet_env());
    c.args(args);
    tokio::time::timeout(Duration::from_secs(limit), proc::run(c, Keep::Tail(2000))).await.map_err(|_| user(tr("GitHub took too long to answer", "GitHub ตอบช้าเกินไป")))?
}
async fn said_version(program: &Path) -> Result<String> {
    let mut c = proc::command(program, &paths::HOME, &quiet_env());
    c.arg("--version");
    Ok(proc::run(c, Keep::Head(200)).await?.out.trim().to_string())
}
/// Where `cargo` is. The app may have been opened without the shell's PATH.
fn cargo() -> Option<PathBuf> { which::which("cargo").ok().or_else(|| Some(cargo_home().join("bin/cargo")).filter(|p| p.exists())) }

fn blocked() -> Option<String> {
    let same = |a: &Path, b: &Path| a.real().ok().zip(b.real().ok()).is_some_and(|(a, b)| a == b);
    if app::bundle().is_none() && !crate::windows::me().is_ok_and(|e| same(&e, &installed())) { return Some(tr("This one was not installed the way the README says, so it cannot update itself", "ตัวนี้ไม่ได้ติดตั้งด้วยวิธีใน README จึงอัปเดตตัวเองไม่ได้").into()); }
    if cargo().is_none() && downloads().is_none() { return Some(tr("cargo was not found on this computer. Install Rust first, for example with brew install rust", "ไม่พบ cargo ในเครื่อง ติดตั้ง Rust ก่อน เช่น brew install rust").into()); }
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
            Ok(Ok(d)) => Err(d.err.lines().last().unwrap_or(tr("git gave an unusual answer", "git ตอบผิดปกติ")).to_string()),
            Ok(Err(e)) => Err(e.to_string()),
            Err(_) => Err(tr("GitHub did not answer", "GitHub ไม่ตอบ").into()),
        };
        match said {
            Ok(out) => { let tagged = newest(&out); let latest = tagged.clone().filter(|v| number(v) > number(VERSION)); self.set(|s| { s.stage = Stage::Idle; s.latest = latest; s.tagged = tagged; s.checked_at = Some(crate::bridge::now()); }); Ok(()) }
            Err(e) => { let e = say!("Could not check for updates: {e}", "เช็กอัปเดตไม่ได้: {e}"); self.set(|s| { s.stage = Stage::Idle; s.detail.clone_from(&e); }); Err(user(e)) }
        }
    }
    /// Starts getting the newest one. It is used from the next start, which the person decides on.
    pub fn install(self: &Arc<Self>) -> Result<()> {
        let s = self.status();
        if s.stage == Stage::Building { return Ok(()); }
        if let Some(b) = blocked() { return Err(user(b)); }
        let to = s.latest.ok_or_else(|| user(tr("This is the latest version", "เป็นเวอร์ชันล่าสุดแล้ว")))?;
        self.set(|s| { s.stage = Stage::Building; s.detail = tr("Looking for the files of the new version", "กำลังดูไฟล์ของเวอร์ชันใหม่").into(); });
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
        match self.fetch(version).await {
            Ok(true) => {}
            // Without a ready-made one, or when it cannot be had, the code itself will do.
            r if cargo().is_some() => { if let Err(e) = r { eprintln!("ready-made {version}: {e:#}"); } self.compile(version).await?; }
            Ok(false) => return Err(user(say!("Version {version} has no ready-made file yet, and there is no Rust on this computer to build it. Try again later", "เวอร์ชัน {version} ยังไม่มีไฟล์สำเร็จรูป และไม่พบ Rust ในเครื่องสำหรับ build เอง ลองใหม่ภายหลัง"))),
            Err(e) => return Err(e),
        }
        let new = installed();
        let says = said_version(&new).await?;
        if says != format!("interline {version}") { return Err(user(say!("What was installed says its version is {says}", "ตัวที่ติดตั้งได้บอกเวอร์ชันว่า {says}"))); }
        // The one without a console is made from it.
        #[cfg(windows)] if new.with_file_name(crate::windows::SILENT).exists() { crate::windows::make_silent(&new)?; }
        for b in [app::bundle(), Some(app::place()).filter(|p| p.exists())].into_iter().flatten().collect::<std::collections::BTreeSet<_>>() { app::install(&new, &b, version)?; }
        Ok(())
    }
    /// Takes the program that the release brings along. False when it brings none.
    async fn fetch(&self, version: &str) -> Result<bool> {
        let Some(from) = downloads() else { return Ok(false) };
        let dir = paths::at("update");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir)?;
        let sum = format!("{FILE}.sha256");
        for (name, limit) in [(sum.as_str(), 30), (FILE, 900)] {
            if name == FILE { self.set(|s| s.detail = tr("Downloading", "กำลังดาวน์โหลด").into()); }
            let d = tool(&dir, "curl", &["-fsSL", "-o", name, &format!("{from}/v{version}/{name}")], limit).await?;
            // 22 is an answer such as 404, and 37 a file that is not there.
            if name == sum && matches!(d.code, 22 | 37) { return Ok(false); }
            if d.code != 0 { return Err(user(say!("The download failed. What you use now is unchanged\n{}", "ดาวน์โหลดไม่สำเร็จ ตัวที่ใช้อยู่ยังเหมือนเดิม\n{}", d.err.trim()))); }
        }
        if !self::same(&dir, &sum).await? { return Err(user(tr("The downloaded file is incomplete or not the one announced. What you use now is unchanged", "ไฟล์ที่ดาวน์โหลดมาไม่ครบหรือไม่ตรงกับที่ประกาศไว้ ตัวที่ใช้อยู่ยังเหมือนเดิม"))); }
        let got = dir.join(NAME);
        if tool(&dir, "tar", &["-xzf", FILE, NAME], 60).await?.code != 0 || said_version(&got).await? != format!("interline {version}") { return Err(user(tr("The downloaded file does not run on this computer. What you use now is unchanged", "ไฟล์ที่ดาวน์โหลดมาเปิดบนเครื่องนี้ไม่ได้ ตัวที่ใช้อยู่ยังเหมือนเดิม"))); }
        // Swapped in whole: one that is running keeps the file it was started from.
        let to = installed();
        let beside = to.with_extension("new");
        if let Some(d) = to.parent() { std::fs::create_dir_all(d)?; }
        std::fs::copy(&got, &beside)?;
        #[cfg(windows)] crate::windows::swap(&beside, &to)?;
        #[cfg(not(windows))] std::fs::rename(&beside, &to)?;
        let _ = std::fs::remove_dir_all(&dir);
        Ok(true)
    }
    /// Builds it with the person's own cargo, which also puts it in place.
    async fn compile(&self, version: &str) -> Result<()> {
        let mut c = proc::command(cargo().context("cargo")?, &paths::HOME, &quiet_env());
        c.args(["install", "--git", &repo(), "--tag", &format!("v{version}"), "--locked", "--force", "interline"]);
        let mut child = c.spawn().map_err(|e| user(say!("Could not start cargo: {e}", "เปิด cargo ไม่ได้: {e}")))?;
        drop(child.stdin.take());
        self.bridge.memory.host("update", &say!("Building Interline {version}", "กำลัง build Interline {version}"), child.id());
        let mut lines = BufReader::new(child.stderr.take().context("stderr")?).lines();
        let mut last = String::new();
        while let Some(l) = lines.next_line().await? {
            proc::push_tail(&mut last, &format!("{l}\n"), 3000);
            let l = l.trim();
            if l.starts_with("Compiling") || l.starts_with("Downloading") || l.starts_with("Updating") { let l = clip(l, 120); self.set(|s| s.detail = l); }
        }
        let done = child.wait().await;
        self.bridge.memory.host("update", "", None);
        if !done?.success() { return Err(user(say!("The build failed. What you use now is unchanged\n{}", "build ไม่สำเร็จ ตัวที่ใช้อยู่ยังเหมือนเดิม\n{}", last.trim()))); }
        Ok(())
    }
}
/// Whether the file is the one that was announced with it.
async fn same(dir: &Path, sum: &str) -> Result<bool> {
    if !cfg!(windows) { return Ok(tool(dir, "shasum", &["-a", "256", "-c", sum], 60).await?.code == 0); }
    let want = std::fs::read_to_string(dir.join(sum))?.split_whitespace().next().unwrap_or_default().to_lowercase();
    let said = tool(dir, "certutil", &["-hashfile", FILE, "SHA256"], 60).await?.out;
    Ok(want.len() == 64 && said.lines().any(|l| l.replace(' ', "").trim().eq_ignore_ascii_case(&want)))
}
/// The program to go on as, after an update in a terminal or at login.
pub fn successor() -> PathBuf {
    // One that was opened without a console goes on without.
    #[cfg(windows)] if let Ok(e) = std::env::current_exe() && e.file_name().is_some_and(|n| n.eq_ignore_ascii_case(crate::windows::SILENT)) { return e; }
    let p = installed(); if p.exists() { p } else { std::env::current_exe().unwrap_or(p) } }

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
