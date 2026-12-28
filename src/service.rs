//! Starts Interline when the person logs in to their Mac, so the remotes are there after a restart.
use crate::lang::tr;
use crate::say;
use crate::error::user;
use crate::paths::user_home;
use anyhow::Result;
use std::path::PathBuf;
use std::process::Command;

const NAME: &str = "local.interline";
fn file() -> PathBuf { user_home().join(format!("Library/LaunchAgents/{NAME}.plist")) }
fn xml(s: &str) -> String { s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;") }

fn plist(exe: &str, port: u16, home: Option<&str>, path: &str, log: &str) -> String {
    let mut args = vec![exe.to_string()];
    if let Some(h) = home { args.extend(["--home".into(), h.into()]); }
    args.extend(["--no-open".into(), "--port".into(), port.to_string()]);
    let args: String = args.iter().map(|a| format!("<string>{}</string>", xml(a))).collect();
    // Programs started at login get a bare PATH, which would not find claude, codex or git.
    format!("<?xml version=\"1.0\" encoding=\"UTF-8\"?>
<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">
<plist version=\"1.0\"><dict>
<key>Label</key><string>{NAME}</string>
<key>ProgramArguments</key><array>{args}</array>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>{}</string></dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>StandardOutPath</key><string>{log}</string>
<key>StandardErrorPath</key><string>{log}</string>
</dict></plist>
", xml(path), log = xml(log))
}
fn launchctl(args: &[&str]) -> bool { Command::new("launchctl").args(args).stderr(std::process::Stdio::null()).status().is_ok_and(|s| s.success()) }
fn domain() -> String {
    #[cfg(unix)] { format!("gui/{}", unsafe { libc::getuid() }) }
    #[cfg(not(unix))] { String::new() }
}

pub fn on(port: u16) -> Result<String> {
    #[cfg(windows)] return crate::windows::at_login(true, port);
    #[cfg(not(windows))] on_mac(port)
}
pub fn off() -> Result<String> {
    #[cfg(windows)] return crate::windows::at_login(false, 0);
    #[cfg(not(windows))] off_mac()
}
#[cfg_attr(windows, allow(dead_code))]
fn on_mac(port: u16) -> Result<String> {
    if !cfg!(target_os = "macos") { return Err(user(tr("This command works on macOS and Windows only", "คำสั่งนี้ใช้ได้บน macOS และ Windows เท่านั้น"))); }
    let f = file();
    std::fs::create_dir_all(f.parent().expect("has a parent"))?;
    let home = std::env::var("INTERLINE_HOME").ok();
    std::fs::write(&f, plist(&std::env::current_exe()?.to_string_lossy(), port, home.as_deref(), &std::env::var("PATH").unwrap_or_default(), &crate::paths::at("interline.log").to_string_lossy()))?;
    launchctl(&["bootout", &format!("{}/{NAME}", domain())]);
    if !launchctl(&["bootstrap", &domain(), &f.to_string_lossy()]) { return Err(user(say!("{} was made, but launchctl could not start it. Try logging out and in again", "สร้าง {} แล้ว แต่ launchctl เปิดไม่สำเร็จ ลองล็อกเอาต์แล้วเข้าใหม่", f.display()))); }
    Ok(say!("Interline runs in the background and starts whenever you log in\nSettings page: http://127.0.0.1:{port}\nIf claude or codex moves to another place, run this command again", "Interline เปิดอยู่เบื้องหลัง และจะเปิดเองทุกครั้งที่ล็อกอิน\nหน้าตั้งค่า http://127.0.0.1:{port}\nถ้าย้ายหรืออัปเดต claude, codex ไปที่ใหม่ ให้รันคำสั่งนี้อีกครั้ง"))
}
#[cfg_attr(windows, allow(dead_code))]
fn off_mac() -> Result<String> {
    if !cfg!(target_os = "macos") { return Err(user(tr("This command works on macOS and Windows only", "คำสั่งนี้ใช้ได้บน macOS และ Windows เท่านั้น"))); }
    launchctl(&["bootout", &format!("{}/{NAME}", domain())]);
    match std::fs::remove_file(file()) { Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()), _ => Ok(tr("Interline no longer starts when you log in, and the one in the background is closed", "Interline จะไม่เปิดเองตอนล็อกอินแล้ว และตัวที่วิ่งเบื้องหลังปิดไปแล้ว").into()) }
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_file_is_safe_to_read() {
        let p = super::plist("/a & b/interline", 4517, None, "/usr/bin:/opt/<x>", "/l");
        assert!(p.contains("<string>/a &amp; b/interline</string><string>--no-open</string><string>--port</string><string>4517</string>") && p.contains("/opt/&lt;x&gt;"));
    }
}
