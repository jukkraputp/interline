//! Finds the app that a session elsewhere is open in, and brings it to the front: the very tab where
//! that can be asked for, and the app itself otherwise.
use crate::lang::tr;
use crate::say;
use crate::error::user;
use anyhow::Result;
use crate::proc::{self, Keep};
use crate::types::*;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Where a program shows itself: the app's bundle, and the terminal line inside it when it runs in one.
#[derive(Debug, Clone, PartialEq)]
pub struct Place { pub app: PathBuf, pub tty: Option<String> }
impl Place {
    pub fn name(&self) -> String {
        let n = self.app.file_stem().unwrap_or_default().to_string_lossy();
        match &*n { "iTerm2" => "iTerm".into(), "Visual Studio Code" => "VS Code".into(), _ => n.into_owned() }
    }
}
type Row = (u32, String, String);
/// Every program with what started it, its terminal line and its file. `ps` sees those of other users too,
/// and the `login` between Terminal and a shell is one of root's.
async fn table() -> HashMap<u32, Row> {
    let mut c = proc::command("ps", &crate::paths::HOME, &vec![]);
    c.args(["-axww", "-o", "pid=,ppid=,tty=,comm="]);
    match tokio::time::timeout(Duration::from_secs(5), proc::run(c, Keep::Head(4_000_000))).await { Ok(Ok(d)) => rows(&d.out), _ => HashMap::new() }
}
fn rows(out: &str) -> HashMap<u32, Row> {
    out.lines().filter_map(|l| {
        let (pid, l) = l.trim_start().split_once(' ')?;
        let (up, l) = l.trim_start().split_once(' ')?;
        let (tty, file) = l.trim_start().split_once(' ')?;
        Some((pid.parse().ok()?, (up.parse().ok()?, tty.into(), file.trim().into())))
    }).collect()
}
/// The outermost app above a program. An app may hold others, such as the helpers of an editor.
fn place(all: &HashMap<u32, Row>, pid: u32) -> Option<Place> {
    let tty = all.get(&pid).map(|r| r.1.clone()).filter(|t| t.starts_with("tty"));
    let (mut at, mut app) = (pid, None);
    for _ in 0..40 {
        let Some((up, _, file)) = all.get(&at) else { break };
        if let Some((bundle, _)) = file.split_once(".app/") { app = Some(PathBuf::from(format!("{bundle}.app"))); }
        // iTerm keeps its shells under a server that has left the app.
        else if file.contains("/iTermServer") { app = Some("iTerm.app".into()); }
        if *up <= 1 { break; }
        at = *up;
    }
    Some(Place { app: app?, tty })
}
/// Remembers the answers, since a program stays in the app that it was started in.
#[derive(Default)]
pub struct Places(HashMap<(String, u32), Option<Place>>);
impl Places {
    pub async fn fill(&mut self, found: &mut [Native]) {
        let key = |n: &Native| n.pid.map(|p| (n.id.clone(), p));
        if found.iter().any(|n| key(n).is_some_and(|k| !self.0.contains_key(&k))) {
            let all = table().await;
            for n in found.iter() { if let Some(k) = key(n) { let at = place(&all, k.1); self.0.entry(k).or_insert(at); } }
        }
        self.0.retain(|k, _| found.iter().any(|n| key(n).as_ref() == Some(k)));
        for n in found { n.place = key(n).and_then(|k| self.0.get(&k).cloned().flatten()); n.app = n.place.as_ref().map(Place::name); }
    }
}

const TERMINAL: &str = r#"on run argv
  tell application "Terminal"
    repeat with w in windows
      try
        repeat with t in tabs of w
          if tty of t is item 1 of argv then
            set miniaturized of w to false
            set selected of t to true
            set index of w to 1
            activate
            return "found"
          end if
        end repeat
      end try
    end repeat
  end tell
end run"#;
const ITERM: &str = r#"on run argv
  tell application "iTerm"
    repeat with w in windows
      repeat with t in tabs of w
        repeat with s in sessions of t
          if tty of s is item 1 of argv then
            select w
            select t
            select s
            activate
            return "found"
          end if
        end repeat
      end repeat
    end repeat
  end tell
end run"#;
/// What to ask for, best first.
#[derive(Debug, PartialEq)]
enum Way { Link(String), Tab(&'static str, String), Folder, App }
fn ways(agent: Agent, id: &str, p: &Place) -> Vec<Way> {
    let mut all = vec![];
    match (&*p.name(), &p.tty) {
        ("Codex" | "ChatGPT", None) if agent == Agent::Codex => all.push(Way::Link(format!("codex://threads/{}", crate::accounts::escaped(id)))),
        ("Terminal", Some(t)) => all.push(Way::Tab(TERMINAL, format!("/dev/{t}"))),
        ("iTerm", Some(t)) => all.push(Way::Tab(ITERM, format!("/dev/{t}"))),
        // An editor finds its window by the folder. A shell in it may be deeper than the folder that is open, which would open a new window.
        ("VS Code" | "Cursor" | "Windsurf" | "Visual Studio Code - Insiders", None) => all.push(Way::Folder),
        _ => {}
    }
    all.push(Way::App);
    all
}
/// Whether it is the session itself that is in front now, and not only its app.
pub async fn show(n: &Native) -> Result<bool> {
    let p = n.place.as_ref().ok_or_else(|| user(tr("It is not known which app this session is open in", "ไม่รู้ว่า session นี้เปิดอยู่ในแอพไหน")))?;
    if std::env::var_os("INTERLINE_NO_WINDOWS").is_some() { return Ok(false); } // the tests set this
    for w in ways(n.agent, &n.id, p) {
        let (bin, args): (&str, Vec<String>) = match &w {
            Way::Link(l) => ("open", vec![l.clone()]),
            Way::Tab(script, tty) => ("osascript", vec!["-e".into(), script.to_string(), tty.clone()]),
            Way::Folder => ("open", vec!["-a".into(), p.app.to_string_lossy().into(), n.folder.clone()]),
            Way::App => ("open", vec!["-a".into(), p.app.to_string_lossy().into()]),
        };
        let mut c = proc::command(bin, Path::new("/"), &vec![]);
        c.args(args);
        // The first time, macOS asks the person whether Interline may do this.
        let Ok(Ok(d)) = tokio::time::timeout(Duration::from_secs(60), proc::run(c, Keep::Head(4000))).await else { continue };
        if d.code == 0 && (!matches!(w, Way::Tab(..)) || d.out.contains("found")) { return Ok(matches!(w, Way::Link(_) | Way::Tab(..))); }
    }
    Err(user(say!("Could not open {}", "เปิด {} ไม่ได้", p.name())))
}

#[cfg(test)]
mod tests {
    use super::*;
    const PS: &str = "    1     0 ??       /sbin/launchd
  400     1 ??       /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal
  401   400 ttys003  /usr/bin/login
  402   401 ttys003  -zsh
  403   402 ttys003  claude
  500     1 ??       /Applications/Visual Studio Code.app/Contents/MacOS/Electron
  501   500 ??       /Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin)
  502   501 ??       /Users/x/.vscode/extensions/anthropic.claude-code/resources/native-binary/claude
  600     1 ??       /Applications/Claude.app/Contents/MacOS/Claude
  601   600 ??       /Users/x/Library/Application Support/Claude/claude-code/2.1/claude.app/Contents/MacOS/claude
  700     1 ??       /Users/x/Library/Application Support/iTerm2/iTermServer-3.6.0
  701   700 ttys009  -zsh
  702   701 ttys009  codex
  800     1 ??       /Applications/Codex.app/Contents/MacOS/Codex
  801   800 ??       /Applications/Codex.app/Contents/Resources/codex
  900     1 ??       tmux
  901   900 ttys011  claude
";
    fn at(pid: u32) -> Option<Place> { place(&rows(PS), pid) }
    #[test]
    fn finds_the_app_that_a_session_is_open_in() {
        let name = |pid| at(pid).map(|p| (p.name(), p.tty));
        assert_eq!(name(403), Some(("Terminal".into(), Some("ttys003".into()))));
        assert_eq!(name(502), Some(("VS Code".into(), None)));
        assert_eq!(name(601), Some(("Claude".into(), None)));
        assert_eq!(name(702), Some(("iTerm".into(), Some("ttys009".into()))));
        assert_eq!(name(801), Some(("Codex".into(), None)));
        assert_eq!((name(901), name(12345)), (None, None), "one that has no window is not guessed at");
        assert_eq!(at(502).unwrap().app, Path::new("/Applications/Visual Studio Code.app"));
    }
    #[test]
    fn asks_for_the_very_session_where_that_can_be_asked() {
        let go = |agent: Agent, pid| ways(agent, "a-1", &at(pid).unwrap());
        assert_eq!(go(Agent::Codex, 801), [Way::Link("codex://threads/a-1".into()), Way::App]);
        assert_eq!(go(Agent::Claude, 403), [Way::Tab(TERMINAL, "/dev/ttys003".into()), Way::App]);
        assert_eq!(go(Agent::Codex, 702)[0], Way::Tab(ITERM, "/dev/ttys009".into()));
        assert_eq!(go(Agent::Claude, 502), [Way::Folder, Way::App]);
        assert_eq!(go(Agent::Claude, 601), [Way::App]);
    }
}
