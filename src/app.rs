//! Interline as a Mac app. The app is this same program in a bundle, put together on the person's own
//! computer: nothing is downloaded, so macOS has no unknown developer to warn about.
use crate::lang::tr;
use crate::say;
use crate::error::user;
use crate::paths::user_home;
use anyhow::{Context, Result};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::sync::Notify;

const ICON: &[u8] = include_bytes!("../assets/Interline.icns");

/// Asks the running engine to close down. With `AGAIN` the program that asked for it starts anew.
pub static QUIT: Notify = Notify::const_new();
pub static AGAIN: AtomicBool = AtomicBool::new(false);
pub fn start_again() { AGAIN.store(true, Ordering::Relaxed); QUIT.notify_one(); }

pub fn place() -> PathBuf { user_home().join("Applications/Interline.app") }
fn inside(bundle: &Path) -> PathBuf { bundle.join("Contents/MacOS/Interline") }
/// The bundle this program runs from, if it does.
pub fn bundle() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let b = exe.ancestors().nth(3)?.to_path_buf();
    (b.extension()? == "app" && exe == inside(&b)).then_some(b)
}

fn plist(version: &str) -> String {
    let why = tr("Picks the tab of Terminal or iTerm that a session is open in, when you go to that session", "ใช้เลือกแท็บของ Terminal หรือ iTerm ที่ session เปิดอยู่ เมื่อคุณกดไปที่ session นั้น");
    format!("<?xml version=\"1.0\" encoding=\"UTF-8\"?>
<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">
<plist version=\"1.0\"><dict>
<key>CFBundleName</key><string>Interline</string>
<key>CFBundleDisplayName</key><string>Interline</string>
<key>CFBundleIdentifier</key><string>io.github.jukkraputp.interline</string>
<key>CFBundleExecutable</key><string>Interline</string>
<key>CFBundleIconFile</key><string>Interline</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>{version}</string>
<key>CFBundleVersion</key><string>{version}</string>
<key>LSMinimumSystemVersion</key><string>11.0</string>
<key>LSApplicationCategoryType</key><string>public.app-category.developer-tools</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSAppleEventsUsageDescription</key><string>{why}</string>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
")
}
/// Puts the bundle together next to its place and then swaps it in, so a half-made one is never opened.
/// It may replace the one that is running: the program in memory keeps the file it was started from.
pub fn install(exe: &Path, to: &Path, version: &str) -> Result<()> {
    let parent = to.parent().context("no folder")?;
    let (new, old) = (parent.join(".Interline-new.app"), parent.join(".Interline-old.app"));
    for d in [&new, &old] { let _ = fs::remove_dir_all(d); }
    fs::create_dir_all(new.join("Contents/MacOS"))?;
    fs::create_dir_all(new.join("Contents/Resources"))?;
    fs::copy(exe, inside(&new)).with_context(|| say!("Could not copy {}", "คัดลอก {} ไม่ได้", exe.display()))?;
    fs::write(new.join("Contents/Info.plist"), plist(version))?;
    fs::write(new.join("Contents/Resources/Interline.icns"), ICON)?;
    // Seals the bundle for this computer only. Without it the program still runs, so a failure is no reason to stop.
    if cfg!(target_os = "macos") { let _ = Command::new("codesign").args(["--force", "--sign", "-"]).arg(&new).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status(); }
    if to.exists() { fs::rename(to, &old)?; }
    fs::rename(&new, to)?;
    let _ = fs::remove_dir_all(&old);
    Ok(())
}
/// `interline app`: makes the app from this program and opens it.
pub fn make() -> Result<String> {
    #[cfg(windows)] return crate::windows::make();
    #[cfg(not(windows))] make_mac()
}
/// Whether this is it.
pub fn running() -> bool { if cfg!(windows) { std::env::current_exe().is_ok_and(|e| e.file_name().is_some_and(|n| n.eq_ignore_ascii_case(crate::windows::SILENT))) } else { bundle().is_some() } }
/// Whether that was done already.
pub fn made() -> bool {
    #[cfg(windows)] return crate::windows::made();
    #[cfg(not(windows))] place().exists()
}
#[cfg_attr(windows, allow(dead_code))]
fn make_mac() -> Result<String> {
    if !cfg!(target_os = "macos") { return Err(user(tr("The app is for macOS and Windows. On other systems use the page in your browser", "แอพมีเฉพาะบน macOS กับ Windows ระบบอื่นใช้หน้าในเบราว์เซอร์ได้ตามเดิม"))); }
    let to = place();
    install(&std::env::current_exe()?, &to, env!("CARGO_PKG_VERSION"))?;
    let _ = Command::new("open").arg(&to).status();
    Ok(say!("The app is at {}. From now on open it from the Dock, Launchpad or Spotlight", "สร้างแอพไว้ที่ {} แล้ว เปิดครั้งต่อไปจาก Dock, Launchpad หรือ Spotlight ได้เลย", to.display()))
}

/// Opens the bundle again once this process has gone.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn reopen_after_exit(bundle: &Path) {
    let _ = Command::new("/bin/sh").args(["-c", "while kill -0 \"$1\" 2>/dev/null; do sleep 0.2; done; open \"$2\"", "sh", &std::process::id().to_string()]).arg(bundle).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn();
}

/// Asks the Interline on this port something small, without a client library.
fn get(port: u16, path: &str) -> Option<String> {
    use std::io::{Read, Write};
    let limit = Some(std::time::Duration::from_secs(3));
    let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).ok()?;
    s.set_read_timeout(limit).and_then(|()| s.set_write_timeout(limit)).ok()?;
    s.write_all(format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n").as_bytes()).ok()?;
    let mut got = String::new();
    let _ = s.read_to_string(&mut got);
    got.split_once("\r\n\r\n").map(|(_, b)| b.to_string())
}
/// Whether the program that holds this port is Interline.
pub fn answers(port: u16) -> bool { get(port, "/api/version").is_some_and(|b| b.contains("\"name\":\"interline\"")) }
/// How many sessions and helpers are at work there.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn busy(url: &str) -> u64 {
    let ask = || serde_json::from_str::<serde_json::Value>(&get(url.rsplit(':').next()?.parse().ok()?, "/api/version")?).ok()?["busy"].as_u64();
    ask().unwrap_or(0)
}

/// What the menu bar shows. None when the engine does not answer.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn glance(url: &str) -> Option<crate::glance::Glance> { serde_json::from_str(&get(url.rsplit(':').next()?.parse().ok()?, "/api/glance")?).ok() }

/// Programs opened from the Dock get a bare PATH, which would not find claude, codex or git. Nor do they get what says that the
/// CLIs keep their files, and so their login, in another folder than usual.
#[cfg(unix)]
const FOLDERS: [&str; 2] = ["CLAUDE_CONFIG_DIR", "CODEX_HOME"];
#[cfg(unix)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn login_env() -> (String, Vec<(&'static str, String)>) {
    use std::os::unix::process::CommandExt;
    let shell = std::env::var("SHELL").ok().filter(|s| ["zsh", "bash"].contains(&s.rsplit('/').next().unwrap_or(""))).unwrap_or_else(|| "/bin/zsh".into());
    let mut c = Command::new(shell);
    let line = format!("printf '\\ninterline-path %s\\n' \"$PATH\"; {}", FOLDERS.map(|v| format!("printf '\\ninterline-{v} %s\\n' \"${{{v}-}}\"")).join("; "));
    c.args(["-lic", &line]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    // SAFETY: setsid is safe between fork and exec. The person's startup files may expect a terminal to take over.
    unsafe { c.pre_exec(|| { libc::setsid(); Ok(()) }); }
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || { let _ = tx.send(c.output().ok().map(|o| String::from_utf8_lossy(&o.stdout).into_owned())); });
    let said = rx.recv_timeout(std::time::Duration::from_secs(10)).ok().flatten().unwrap_or_default();
    let from_shell = said.lines().find_map(|l| l.strip_prefix("interline-path ")).unwrap_or_default().to_string();
    let home = user_home();
    let usual = [home.join(".local/bin"), home.join(".cargo/bin"), "/opt/homebrew/bin".into(), "/usr/local/bin".into()].map(|p| p.to_string_lossy().into_owned());
    let mut all: Vec<&str> = vec![];
    let now = std::env::var("PATH").unwrap_or_default();
    for p in from_shell.split(':').chain(now.split(':')).chain(usual.iter().map(String::as_str)) { if !p.is_empty() && !all.contains(&p) { all.push(p); } }
    let folders = folders_in(&said).into_iter().filter(|(v, _)| std::env::var_os(v).is_none()).collect();
    (all.join(":"), folders)
}

/// Those that the shell sets and that are there.
#[cfg(unix)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn folders_in(said: &str) -> Vec<(&'static str, String)> {
    FOLDERS.iter().filter_map(|v| Some((*v, said.lines().find_map(|l| l.strip_prefix(&format!("interline-{v} ")))?.trim().to_string()))).filter(|(_, d)| Path::new(d).is_absolute() && Path::new(d).is_dir()).collect()
}

#[cfg(target_os = "macos")]
#[path = "window.rs"]
mod window;

/// The app itself: the engine on a thread of its own, and the window on the first one, where macOS wants it.
#[cfg(target_os = "macos")]
pub fn run(bundle: &Path) -> Result<()> {
    let (path, folders) = login_env();
    // SAFETY: the one thread that `login_env` leaves behind waits for a program and does not read the environment.
    unsafe {
        std::env::set_var("PATH", path);
        for (v, d) in folders { std::env::set_var(v, d); }
        if std::env::var_os("LANG").is_none() { std::env::set_var("LANG", "en_US.UTF-8"); }
    }
    crate::paths::ensure_home()?;
    let port = 4517;
    // One that was started at login, or in a terminal, is used as it is.
    if answers(port) { window::open(format!("http://127.0.0.1:{port}"), None, || {}) }
    let (tell, told) = std::sync::mpsc::channel();
    let engine = std::thread::spawn(move || -> Result<()> {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().max_blocking_threads(4).build()?;
        let up = tell.clone();
        let r = rt.block_on(async move {
            // Another program may be on the usual port. Any free one will do for a window.
            let l = match tokio::net::TcpListener::bind(("127.0.0.1", port)).await { Ok(l) => l, Err(_) => tokio::net::TcpListener::bind(("127.0.0.1", 0)).await? };
            crate::serve_on(l, move |url| { let _ = up.send(Ok(url.to_string())); }).await
        });
        if let Err(e) = &r { let _ = tell.send(Err(format!("{e:#}"))); }
        r
    });
    let url = match told.recv() { Ok(Ok(url)) => url, Ok(Err(e)) => { window::say(tr("Interline could not open", "Interline เปิดไม่ได้"), &e); anyhow::bail!(e) } Err(e) => anyhow::bail!(e) };
    let bundle = bundle.to_path_buf();
    window::open(url, Some(engine), move || if AGAIN.load(Ordering::Relaxed) { reopen_after_exit(&bundle); })
}
#[cfg(not(target_os = "macos"))]
pub fn run(_: &Path) -> Result<()> { Err(user(tr("The app is for macOS only", "แอพมีเฉพาะบน macOS"))) }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn makes_a_bundle_and_replaces_the_one_before() {
        let dir = std::env::temp_dir().join(format!("interline-app-{}", std::process::id()));
        let (exe, app) = (dir.join("interline"), dir.join("Apps/Interline.app"));
        fs::create_dir_all(&dir).unwrap();
        for v in ["1.0.0", "1.1.0"] {
            fs::write(&exe, v).unwrap();
            install(&exe, &app, v).unwrap();
            assert_eq!(fs::read_to_string(inside(&app)).unwrap(), v);
            assert!(fs::read_to_string(app.join("Contents/Info.plist")).unwrap().contains(&format!("<string>{v}</string>")));
        }
        assert_eq!(fs::read_dir(dir.join("Apps")).unwrap().count(), 1, "nothing is left behind");
        fs::remove_dir_all(&dir).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn takes_the_folders_that_the_shell_sets() {
        assert_eq!(folders_in("hello\ninterline-path /bin\n\ninterline-CLAUDE_CONFIG_DIR /tmp\n\ninterline-CODEX_HOME \n"), [("CLAUDE_CONFIG_DIR", "/tmp".to_string())]);
        assert!(folders_in("interline-CLAUDE_CONFIG_DIR /not/there\ninterline-CODEX_HOME ~/x\n").is_empty());
    }
    #[cfg(unix)]
    #[test]
    fn finds_programs_where_the_shell_does() { let (p, _) = login_env(); assert!(p.contains("/usr/bin") && p.contains("/opt/homebrew/bin"), "{p}"); }
}
