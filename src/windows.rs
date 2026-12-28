//! What is different on Windows. Interline runs there without a window of its own: the page opens in Edge as an app, and the engine stays behind it.
#![cfg_attr(not(windows), allow(dead_code))]
use std::path::{Path, PathBuf};

/// npm puts a small script before each program. Started through it, the program gets its words by way of cmd.exe, which cannot pass on more than one line.
/// So what the script would start is started instead. The second part is what it hands to node.
pub fn behind(script: &Path, text: &str) -> Option<(PathBuf, Option<PathBuf>)> {
    let dir = script.parent()?;
    let line = text.lines().rfind(|l| l.contains("%*"))?;
    let file = line.split('"').filter_map(|p| p.strip_prefix("%dp0%\\").or_else(|| p.strip_prefix("%~dp0\\"))).next_back()?;
    let file = file.split('\\').filter(|p| !p.is_empty()).fold(dir.to_path_buf(), |d, p| if p == ".." { d.parent().map(Path::to_path_buf).unwrap_or(d) } else { d.join(p) });
    match file.extension().and_then(|e| e.to_str()) {
        Some("exe") => Some((file, None)),
        Some("js" | "mjs" | "cjs") => Some((Some(dir.join("node.exe")).filter(|n| n.exists()).unwrap_or_else(|| "node".into()), Some(file))),
        _ => None,
    }
}
/// `\\?\C:\code` is how Windows spells a path out in full. Most programs do not take it.
pub fn plain(p: PathBuf) -> PathBuf {
    match p.to_str().and_then(|s| s.strip_prefix(r"\\?\")) { Some(s) if s.as_bytes().get(1) == Some(&b':') => s.into(), _ => p }
}
/// The same program, but one that Windows opens without a console: the place in the file that says so is changed.
pub fn windowed(program: &[u8]) -> Option<Vec<u8>> {
    let at = u32::from_le_bytes(program.get(0x3c..0x40)?.try_into().ok()?) as usize;
    if program.get(at..at + 4)? != b"PE\0\0" { return None; }
    let kind = at + 24 + 68;
    if program.get(kind..kind + 2)? != [3, 0] { return None; }
    let mut p = program.to_vec();
    p[kind] = 2;
    Some(p)
}
/// Without a console, this program goes by this name.
pub const SILENT: &str = "interlinew.exe";
/// This program, by the name that has a console, which is the one for others to call.
pub fn me() -> std::io::Result<PathBuf> {
    let e = std::env::current_exe()?;
    Ok(if e.file_name().is_some_and(|n| n.eq_ignore_ascii_case(SILENT)) { Some(e.with_file_name("interline.exe")).filter(|p| p.exists()).unwrap_or(e) } else { e })
}
/// Between single quotes in PowerShell nothing but the quote itself means anything.
fn quoted(s: &str) -> String { format!("'{}'", s.replace('\'', "''")) }
fn shortcut(at: &Path, program: &Path, args: &str, icon: &Path) -> String {
    let q = |p: &Path| quoted(&p.to_string_lossy());
    format!("$s = (New-Object -ComObject WScript.Shell).CreateShortcut({}); $s.TargetPath = {}; $s.Arguments = {}; $s.IconLocation = {}; $s.WorkingDirectory = {}; $s.Description = 'Interline'; $s.Save()", q(at), q(program), quoted(args), q(icon), quoted(&program.parent().unwrap_or(Path::new("")).to_string_lossy()))
}

#[cfg(windows)]
pub use here::*;
#[cfg(windows)]
mod here {
    use super::*;
    use crate::lang::tr;
    use crate::proc::Quiet;
    use crate::say;
    use anyhow::{Context, Result, bail};
    use std::process::{Command, Stdio};

    const ICON: &[u8] = include_bytes!("../assets/Interline.ico");
    fn folder(var: &str) -> Option<PathBuf> { std::env::var_os(var).map(PathBuf::from) }
    /// Where install.ps1 puts the program.
    pub fn place() -> PathBuf { folder("LOCALAPPDATA").unwrap_or_else(crate::paths::user_home).join("Programs/Interline/interline.exe") }
    fn menu() -> Option<PathBuf> { Some(folder("APPDATA")?.join("Microsoft/Windows/Start Menu/Programs/Interline.lnk")) }
    pub fn made() -> bool { menu().is_some_and(|m| m.exists()) }

    /// Puts a file in the place of one that may be running. Windows lets that one be renamed, not overwritten.
    pub fn swap(new: &Path, to: &Path) -> Result<()> {
        let old = to.with_extension(format!("old{}", std::process::id()));
        if to.exists() { let _ = std::fs::remove_file(&old); std::fs::rename(to, &old)?; }
        if let Err(e) = std::fs::rename(new, to) { let _ = std::fs::rename(&old, to); return Err(e.into()); }
        Ok(())
    }
    /// Takes away what `swap` had to leave, once it no longer runs.
    pub fn tidy() {
        let Some(d) = std::env::current_exe().ok().and_then(|e| Some(e.parent()?.to_path_buf())) else { return };
        for f in d.read_dir().into_iter().flatten().flatten() { let p = f.path(); if p.extension().is_some_and(|e| e.to_string_lossy().starts_with("old")) && p.file_stem().is_some_and(|s| s.to_string_lossy().starts_with("interline")) { let _ = std::fs::remove_file(p); } }
    }
    /// Makes the one without a console, beside the program it is made from.
    pub fn make_silent(program: &Path) -> Result<PathBuf> {
        let (to, new) = (program.with_file_name(SILENT), program.with_file_name("interlinew.new"));
        std::fs::write(&new, windowed(&std::fs::read(program)?).context("not a program for Windows")?)?;
        swap(&new, &to)?;
        Ok(to)
    }
    /// Puts Interline in the Start menu, and opens it from there on without a console.
    pub fn make() -> Result<String> {
        let me = me()?;
        let silent = make_silent(&me)?;
        let icon = me.with_file_name("Interline.ico");
        std::fs::write(&icon, ICON)?;
        let link = menu().context("APPDATA")?;
        if let Some(d) = link.parent() { std::fs::create_dir_all(d)?; }
        let ok = Command::new("powershell").args(["-NoProfile", "-NonInteractive", "-Command", &shortcut(&link, &silent, "window", &icon)]).quiet().stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success());
        if !ok || !link.exists() { bail!("{}", tr("Could not put Interline in the Start menu", "เพิ่ม Interline ใน Start menu ไม่ได้")); }
        if std::env::var_os("INTERLINE_NO_WINDOWS").is_none() { Command::new(&silent).arg("window").spawn()?; }
        Ok(tr("Interline is in the Start menu. From now on open it from there", "Interline อยู่ใน Start menu แล้ว เปิดครั้งต่อไปจากตรงนั้นได้เลย").into())
    }

    /// Opens the page: in a window of its own where there is Edge or Chrome, and otherwise in the browser.
    pub fn show(url: &str) {
        if std::env::var_os("INTERLINE_NO_WINDOWS").is_some() { return; }
        let in_ = ["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"].into_iter().filter_map(folder).collect::<Vec<_>>();
        let found = ["Microsoft/Edge/Application/msedge.exe", "Google/Chrome/Application/chrome.exe"].iter().flat_map(|p| in_.iter().map(move |d| d.join(p))).find(|p| p.exists());
        if let Some(b) = found && Command::new(b).arg(format!("--app={url}")).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().is_ok() { return; }
        let _ = crate::accounts::open_link(url);
    }
    #[link(name = "user32")]
    unsafe extern "system" { fn MessageBoxW(window: *const u8, text: *const u16, title: *const u16, kind: u32) -> i32; }
    /// For what goes wrong when there is no console to say it in.
    pub fn tell(text: &str) {
        let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
        // SAFETY: both texts end with a zero and live through the call. No window owns the message.
        unsafe { MessageBoxW(std::ptr::null(), wide(text).as_ptr(), wide("Interline").as_ptr(), 0x10); }
    }

    const RUN: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    fn reg(args: &[&str]) -> bool { Command::new("reg").args(args).quiet().stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success()) }
    pub fn at_login(on: bool, port: u16) -> Result<String> {
        if !on { reg(&["delete", RUN, "/v", "Interline", "/f"]); return Ok(tr("Interline no longer starts when you log in", "Interline จะไม่เปิดเองตอนล็อกอินแล้ว").into()); }
        let silent = make_silent(&me()?)?;
        let line = format!("\"{}\" window --no-open --port {port}", silent.display());
        if !reg(&["add", RUN, "/v", "Interline", "/t", "REG_SZ", "/d", &line, "/f"]) { bail!("{}", tr("Windows did not let Interline start by itself", "Windows ไม่ให้ Interline เปิดเอง")); }
        Ok(say!("Interline starts whenever you log in, at http://127.0.0.1:{port}", "Interline จะเปิดเองทุกครั้งที่ล็อกอิน ที่ http://127.0.0.1:{port}"))
    }
    /// What Codex keeps open among its records. It says nothing about which program that is.
    pub fn held(files: impl Iterator<Item = PathBuf>) -> Vec<(u32, PathBuf)> {
        use std::os::windows::fs::OpenOptionsExt;
        // Asking for a file alone is refused while someone else has it.
        files.filter(|f| std::fs::OpenOptions::new().read(true).share_mode(0).open(f).is_err_and(|e| e.raw_os_error() == Some(32))).map(|f| (0, f)).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn finds_what_a_script_of_npm_starts() {
        let codex = "@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST \"%dp0%\\node.exe\" (\r\n  SET \"_prog=%dp0%\\node.exe\"\r\n) ELSE (\r\n  SET \"_prog=node\"\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & \"%_prog%\"  \"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js\" %*\r\n";
        assert_eq!(behind(Path::new("/npm/codex.cmd"), codex), Some(("node".into(), Some("/npm/node_modules/@openai/codex/bin/codex.js".into()))));
        assert_eq!(behind(Path::new("/npm/claude.cmd"), "@ECHO off\r\n\"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe\"   %*\r\n"), Some(("/npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe".into(), None)));
        assert_eq!(behind(Path::new("/repo/node_modules/.bin/x.cmd"), "@\"%~dp0\\..\\x\\cli.js\" %*"), Some(("node".into(), Some("/repo/node_modules/x/cli.js".into()))));
        assert_eq!(behind(Path::new("/x.cmd"), "echo hi"), None);
    }
    #[test]
    fn spells_paths_the_usual_way() {
        assert_eq!(plain(r"\\?\C:\code\app".into()), PathBuf::from(r"C:\code\app"));
        for p in [r"\\?\UNC\server\share", r"C:\code", "/code"] { assert_eq!(plain(p.into()), PathBuf::from(p)); }
    }
    #[test]
    fn makes_a_program_that_needs_no_console() {
        let mut p = vec![0u8; 400];
        assert!(windowed(&p).is_none() && windowed(b"MZ").is_none());
        p[0x3c] = 0x80; p[0x80..0x84].copy_from_slice(b"PE\0\0"); p[0x80 + 92] = 3;
        let w = windowed(&p).unwrap();
        assert_eq!((w[0x80 + 92], w.iter().zip(&p).filter(|(a, b)| a != b).count()), (2, 1));
    }
    #[test]
    fn what_goes_to_powershell_stays_words() { assert!(shortcut(Path::new("/a/it's.lnk"), Path::new("/p/x.exe"), "window", Path::new("/p/i.ico")).contains("CreateShortcut('/a/it''s.lnk')")); }
}
