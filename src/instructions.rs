//! Tells every session about the bridge, through the file each CLI reads at the start: CLAUDE.md or
//! AGENTS.md in the account's own folder. Only the part between the two marks belongs to Interline.
use crate::paths::Real;
use crate::lang::tr;
use crate::say;
use crate::accounts;
use crate::error::user;
use crate::paths::{at, write_atomic};
use crate::types::*;
use anyhow::Result;
use serde::Serialize;
use std::fs;
use std::path::PathBuf;

const START: &str = "<!-- interline:start  Interline keeps this part up to date. Change it on its page, not here. -->";
const START_KEY: &str = "<!-- interline:start";
const END: &str = "<!-- interline:end -->";

pub fn source() -> String { fs::read_to_string(at("instructions.md")).unwrap_or_default() }
pub fn save(text: &str) -> Result<()> {
    if text.contains(START_KEY) || text.contains(END) { return Err(user(tr("This text has the marks interline:start or interline:end, which show where it begins and ends. Take them out first", "ข้อความนี้มีเครื่องหมาย interline:start หรือ interline:end ซึ่งใช้บอกขอบเขต เอาออกก่อน"))); }
    write_atomic(&at("instructions.md"), text)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State { None, Same, Old, Broken }
#[derive(Debug, Serialize)]
pub struct Place { pub account: String, pub file: String, pub state: State }

/// Codex reads AGENTS.override.md in place of AGENTS.md when there is one with something in it.
fn file(a: &Account) -> PathBuf {
    let home = accounts::home(a);
    let f = match a.agent {
        Agent::Claude => home.join("CLAUDE.md"),
        Agent::Codex => Some(home.join("AGENTS.override.md")).filter(|f| fs::read_to_string(f).is_ok_and(|t| !t.trim().is_empty())).unwrap_or_else(|| home.join("AGENTS.md")),
        Agent::Agy | Agent::Assistant => home.join("AGENTS.md"), // never asked for: it only helps
    };
    // Written through a link, such as one into a folder of dotfiles, and not over it.
    f.real().unwrap_or(f)
}
/// Where the part stands in a text. An opened part that is never closed is an error: its end cannot be known.
fn find(text: &str) -> Result<Option<(usize, usize)>, ()> {
    let Some(a) = text.find(START_KEY) else { return if text.contains(END) { Err(()) } else { Ok(None) } };
    let b = text[a..].find(END).ok_or(())? + a + END.len();
    if text[b..].contains(START_KEY) || text[a + 1..b].contains(START_KEY) { return Err(()); }
    Ok(Some((a, b)))
}
fn part(body: &str) -> String { format!("{START}\n{}\n{END}", body.trim()) }
/// The text with the part put in, brought up to date, or taken out. Everything else stays as it is.
fn with(text: &str, body: Option<&str>) -> Result<String, ()> {
    Ok(match (find(text)?, body) {
        (Some((a, b)), Some(body)) => format!("{}{}{}", &text[..a], part(body), &text[b..]),
        (None, Some(body)) if text.trim().is_empty() => part(body) + "\n",
        (None, Some(body)) => format!("{}\n\n{}\n", text.trim_end(), part(body)),
        (Some((a, b)), None) => { let (before, after) = (text[..a].trim_end(), text[b..].trim_start()); [before, after].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n\n") + if after.is_empty() && !before.is_empty() { "\n" } else { "" } }
        (None, None) => text.into(),
    })
}

pub fn places() -> Result<Vec<Place>> {
    let body = source();
    Ok(accounts::load()?.iter().filter(|a| !a.agent.own_ways()).map(|a| {
        let f = file(a);
        let text = fs::read_to_string(&f).unwrap_or_default();
        let state = match find(&text) { Err(()) => State::Broken, Ok(None) => State::None, Ok(Some((x, y))) if text[x..y] == part(&body) => State::Same, Ok(_) => State::Old };
        Place { account: a.id.clone(), file: f.to_string_lossy().into_owned(), state }
    }).collect())
}
/// Brings the part up to date in the files of these accounts, or takes it out of them.
/// Every file is checked before the first is written, so it is all of them or none.
pub fn apply(ids: &[String], on: bool) -> Result<()> {
    let body = source();
    if on && body.trim().is_empty() { return Err(user(tr("There is no text yet. Write it before you update", "ยังไม่มีข้อความ เขียนก่อนแล้วค่อยอัปเดต"))); }
    let mut files: Vec<PathBuf> = accounts::load()?.iter().filter(|a| ids.contains(&a.id) && !a.agent.own_ways()).map(file).collect();
    files.sort();
    files.dedup(); // two accounts may share one file through a link
    let mut todo = vec![];
    for f in files {
        let old = match fs::read_to_string(&f) { Ok(t) => t, Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(), Err(e) => return Err(user(say!("Could not read {}: {e}", "อ่าน {} ไม่ได้: {e}", f.display()))) };
        let new = with(&old, on.then_some(body.as_str())).map_err(|()| user(say!("Interline's marks in {} do not pair up, so no file was changed. Open it and delete the mark that is left", "{} มีเครื่องหมายของ Interline ไม่ครบคู่ จึงไม่ได้แก้ไฟล์ไหนเลย เปิดไฟล์แล้วลบเครื่องหมายที่เหลือก่อน", f.display())))?;
        if new != old { todo.push((f, old, new)); }
    }
    for (f, old, new) in todo {
        if !old.is_empty() {
            let name = f.to_string_lossy().replace(['/', '\\', ':'], "_");
            write_atomic(&at("backups").join(format!("{}-{name}", crate::bridge::now())), &old)?;
        }
        write_atomic(&f, &new)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn changes_only_its_own_part() {
        let mine = "# Me\n\nUse tabs.\n";
        let one = with(mine, Some("a")).unwrap();
        assert!(one.starts_with("# Me\n\nUse tabs.\n\n<!-- interline:start") && one.ends_with("-->\n"));
        assert_eq!(with(&one, Some("a")).unwrap(), one, "a second time changes nothing");
        let more = format!("{one}\nMore of mine.\n");
        let two = with(&more, Some("b")).unwrap();
        assert!(two.contains("\nb\n") && !two.contains("\na\n") && two.ends_with("\nMore of mine.\n"));
        assert_eq!(with(&one, None).unwrap(), mine);
        assert_eq!(with(&two, None).unwrap(), "# Me\n\nUse tabs.\n\nMore of mine.\n");
        assert_eq!(with(&with("", Some("a")).unwrap(), None).unwrap(), "");
        for broken in [format!("{START}\nno end"), format!("text {END}"), format!("{START}\n{START}\n{END}"), format!("{one}{one}")] { assert!(with(&broken, Some("a")).is_err(), "{broken}"); }
    }
}
