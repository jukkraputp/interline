//! Files that a conversation names: whether they are there, what is in them, and opening them on this computer.
//! Only what lies where agents work can be read from the page, and nothing is ever run by opening it.
use crate::paths::Real;
use crate::lang::tr;
use crate::error::user;
use crate::paths::{at, user_home};
use anyhow::Result;
use serde::Serialize;
use serde_json::Value;
use std::fs::{self, File};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::Duration;

const MOST_TEXT: u64 = 1 << 20;
/// Pictures from tools are copies, so they may go after a while.
const KEPT: Duration = Duration::from_secs(14 * 24 * 3600);
const KEPT_BYTES: u64 = 300 << 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Kind { Image, Video, Text, Folder, Other }
#[derive(Debug, Serialize)]
pub struct Found { pub path: String, pub kind: Kind, pub size: u64 }

/// The type a browser is told, for what it can show.
pub fn media(p: &Path) -> Option<&'static str> {
    Some(match p.extension()?.to_str()?.to_lowercase().as_str() {
        "png" => "image/png", "jpg" | "jpeg" => "image/jpeg", "gif" => "image/gif", "webp" => "image/webp", "avif" => "image/avif", "bmp" => "image/bmp", "ico" => "image/x-icon", "svg" => "image/svg+xml",
        "mp4" | "m4v" => "video/mp4", "webm" => "video/webm", "mov" => "video/quicktime", "ogv" => "video/ogg",
        _ => return None,
    })
}
fn real(p: &Path) -> Option<PathBuf> { p.real().ok() }
/// Where agents put things besides the project: what is only there for a while, and what tools handed over.
fn shared() -> Vec<PathBuf> { [std::env::temp_dir(), "/tmp".into(), at("media"), at(ATTACHED)].iter().filter_map(|p| real(p)).collect() }
/// The file itself, when the page may show it. `folders` are the ones that sessions work in.
fn open_to(p: &Path, folders: &[PathBuf]) -> Option<PathBuf> {
    let p = real(p)?;
    let within = |d: &PathBuf| p.starts_with(d);
    if folders.iter().filter_map(|f| real(f)).any(|f| within(&f)) || shared().iter().any(within) { return Some(p); }
    let own = p.strip_prefix(real(&user_home())?).is_ok_and(personal);
    own.then_some(p)
}
/// A picture may also lie elsewhere in the person's own folder, such as on the desktop, but not among what programs hide there.
/// What Codex draws is the exception.
fn personal(p: &Path) -> bool {
    let has = |f: fn(&str) -> bool| p.components().any(|c| f(&c.as_os_str().to_string_lossy()));
    media(p).is_some() && (!has(|c| c.starts_with('.') || cfg!(windows) && c == "AppData") || has(|c| c == "generated_images"))
}
fn kind(p: &Path) -> Option<(Kind, u64)> {
    let m = p.metadata().ok()?;
    if m.is_dir() { return Some((Kind::Folder, 0)); }
    if !m.is_file() { return None; }
    let k = match media(p) { Some(t) if t.starts_with("image/") => Kind::Image, Some(_) => Kind::Video, None => {
        let mut b = vec![0; 4096];
        let n = File::open(p).ok()?.read(&mut b).ok()?;
        if b[..n].contains(&0) { Kind::Other } else { Kind::Text }
    } };
    Some((k, m.len()))
}
/// Looks up one name out of a conversation. A short one is meant from the session's folder.
pub fn look(folder: &str, name: &str, folders: &[PathBuf]) -> Option<Found> {
    let name = name.strip_prefix("file://").unwrap_or(name);
    // file:///C:/code
    let name = name.strip_prefix('/').filter(|n| cfg!(windows) && n.as_bytes().get(1) == Some(&b':')).unwrap_or(name);
    if name.is_empty() || name.len() > 1000 { return None; }
    let p = match name.strip_prefix("~/").or_else(|| name.strip_prefix("~\\")) { Some(r) => user_home().join(r), None => Path::new(folder).join(name) };
    if !p.is_absolute() { return None; }
    // macOS puts a narrow space before AM and PM in the names of its recordings, which comes back as a plain one.
    let p = if p.exists() { p } else { PathBuf::from(p.to_string_lossy().replace(" AM", "\u{202f}AM").replace(" PM", "\u{202f}PM")) };
    let p = open_to(&p, folders)?;
    let (kind, size) = kind(&p)?;
    Some(Found { path: p.to_string_lossy().into_owned(), kind, size })
}
fn allowed(path: &str, folders: &[PathBuf]) -> Result<PathBuf> { open_to(Path::new(path), folders).ok_or_else(|| user(tr("This file is gone, or is outside the session's folder", "ไม่พบไฟล์นี้แล้ว หรืออยู่นอกโฟลเดอร์ของ session"))) }
/// What is in a text file, and whether the rest was left out.
pub fn read(path: &str, folders: &[PathBuf]) -> Result<(String, bool)> {
    let p = allowed(path, folders)?;
    if !matches!(kind(&p), Some((Kind::Text, _))) { return Err(user(tr("This file is not text", "ไฟล์นี้ไม่ใช่ข้อความ"))); }
    let mut b = vec![];
    File::open(&p)?.take(MOST_TEXT).read_to_end(&mut b)?;
    Ok((String::from_utf8_lossy(&b).into_owned(), p.metadata()?.len() > MOST_TEXT))
}

/// A part of a picture or video. A player asks for one piece after the other.
pub struct Part { pub kind: &'static str, pub from: u64, pub all: u64, pub bytes: Vec<u8>, /** Whether a piece was asked for. */ pub part: bool }
pub fn part(path: &str, range: Option<&str>, folders: &[PathBuf]) -> Result<Part> {
    const PIECE: u64 = 4 << 20;
    const WHOLE: u64 = 200 << 20;
    let p = allowed(path, folders)?;
    let kind = media(&p).ok_or_else(|| user(tr("This file is not a picture or a video", "ไฟล์นี้ไม่ใช่ภาพหรือวิดีโอ")))?;
    let mut f = File::open(&p)?;
    let all = f.metadata()?.len();
    // "bytes=0-", "bytes=100-199", or the last so many as "bytes=-500".
    let asked = range.and_then(|r| r.strip_prefix("bytes=")).and_then(|r| r.split_once('-')).and_then(|(a, b)| if a.is_empty() { Some((all.saturating_sub(b.parse().ok()?), all)) } else { Some((a.parse().ok()?, b.parse::<u64>().map_or(all, |b| b.saturating_add(1)))) });
    let (from, to) = match asked { Some((a, b)) if a < all => (a, b.min(all).clamp(a + 1, a + PIECE)), Some(_) => return Err(user(tr("That part of the file does not exist", "ช่วงของไฟล์ไม่ถูกต้อง"))), None if all > WHOLE => return Err(user(tr("The file is too large. Open it in its app instead", "ไฟล์ใหญ่เกินไป เปิดในแอพแทน"))), None => (0, all) };
    f.seek(SeekFrom::Start(from))?;
    let mut bytes = Vec::with_capacity(usize::try_from(to - from).unwrap_or(0));
    f.take(to - from).read_to_end(&mut bytes)?;
    Ok(Part { kind, from, all, bytes, part: asked.is_some() })
}

/// Editors that take a file and a line as a link: how the link begins, and the name of the app.
const EDITORS: [(&str, &str); 5] = [("cursor", "Cursor"), ("vscode", "Visual Studio Code"), ("windsurf", "Windsurf"), ("zed", "Zed"), ("vscode-insiders", "Visual Studio Code - Insiders")];
pub fn editors() -> Vec<(&'static str, &'static str)> {
    if cfg!(windows) {
        let Some(d) = std::env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join("Programs")) else { return vec![] };
        return [(EDITORS[0], "cursor/Cursor.exe"), (EDITORS[1], "Microsoft VS Code/Code.exe"), (EDITORS[2], "Windsurf/Windsurf.exe")].into_iter().filter(|(_, p)| d.join(p).exists()).map(|(e, _)| e).collect();
    }
    if !cfg!(target_os = "macos") { return vec![]; }
    EDITORS.into_iter().filter(|(_, name)| [PathBuf::from("/Applications"), user_home().join("Applications")].iter().any(|d| d.join(format!("{name}.app")).exists())).collect()
}
/// Opens a file for the person. What could run when it is opened goes to an editor as text, or is only shown in its folder.
pub fn open(path: &str, with: &str, line: Option<u32>, folders: &[PathBuf]) -> Result<bool> {
    let p = allowed(path, folders)?;
    let (kind, _) = kind(&p).ok_or_else(|| user(tr("This file is gone", "ไม่พบไฟล์นี้แล้ว")))?;
    if let Some((scheme, _)) = EDITORS.iter().find(|(s, _)| *s == with) {
        let place = p.to_string_lossy().replace('\\', "/");
        let place: String = if place.starts_with('/') { place } else { format!("/{place}") }.split('/').map(crate::accounts::escaped).collect::<Vec<_>>().join("/");
        return crate::accounts::open_link(&format!("{scheme}://file{place}{}", line.map(|l| format!(":{l}")).unwrap_or_default()));
    }
    if std::env::var_os("INTERLINE_NO_WINDOWS").is_some() { return Ok(false); } // the tests set this
    let folder = p.parent().unwrap_or(&p).to_path_buf();
    let mut c = if cfg!(target_os = "macos") {
        let mut c = std::process::Command::new("open");
        match (with, kind) { ("app", Kind::Image | Kind::Video) => c.arg(&p), ("app", Kind::Text) => c.arg("-t").arg(&p), _ => c.arg("-R").arg(&p) };
        c
    } else if cfg!(windows) { show_in_folder(&p, with == "app" && kind != Kind::Other) }
    else { let mut c = std::process::Command::new("xdg-open"); c.arg(if with == "app" && matches!(kind, Kind::Image | Kind::Video) { &p } else { &folder }); c };
    use std::process::Stdio;
    let mut child = c.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()?;
    std::thread::spawn(move || child.wait());
    Ok(true)
}

/// Explorer wants the quotes around the path alone.
fn show_in_folder(p: &Path, open: bool) -> std::process::Command {
    #[cfg_attr(not(windows), allow(unused_mut))]
    let mut c = std::process::Command::new(if open { "rundll32" } else { "explorer" });
    if open { c.arg("url.dll,FileProtocolHandler").arg(p); return c; }
    #[cfg(windows)] { use std::os::windows::process::CommandExt; c.raw_arg(format!("/select,\"{}\"", p.display())); }
    c
}
/// Pictures that a tool handed over inside its answer, put into files so that the page can show them.
pub fn pictures(answer: &Value) -> Vec<String> {
    let one = |c: &Value| {
        let c = if c["content"].is_object() { &c["content"] } else { c };
        let url = c["image_url"].as_str().or(c["imageUrl"].as_str()).and_then(|u| u.strip_prefix("data:")?.split_once(";base64,"));
        let (kind, data) = url.or_else(|| Some((c["source"]["media_type"].as_str()?, c["source"]["data"].as_str()?))).or_else(|| Some((c["mimeType"].as_str()?, c["data"].as_str()?)))?;
        keep(kind, data)
    };
    answer.as_array().into_iter().flatten().take(20).filter_map(one).collect()
}
fn keep(kind: &str, data: &str) -> Option<String> {
    let end = match kind { "image/png" => "png", "image/jpeg" => "jpg", "image/gif" => "gif", "image/webp" => "webp", _ => return None };
    let mut h = DefaultHasher::new();
    data.hash(&mut h);
    let f = at("media").join(format!("{:016x}.{end}", h.finish()));
    if !f.exists() { fs::create_dir_all(at("media")).ok()?; fs::write(&f, decode(data)?).ok()?; }
    Some(f.to_string_lossy().into_owned())
}
fn decode(s: &str) -> Option<Vec<u8>> {
    let (mut out, mut bits, mut n) = (Vec::with_capacity(s.len() / 4 * 3), 0u32, 0);
    for c in s.bytes().filter(|c| !c.is_ascii_whitespace() && *c != b'=') {
        let v = match c { b'A'..=b'Z' => c - b'A', b'a'..=b'z' => c - b'a' + 26, b'0'..=b'9' => c - b'0' + 52, b'+' | b'-' => 62, b'/' | b'_' => 63, _ => return None };
        bits = bits << 6 | u32::from(v); n += 6;
        if n >= 8 { n -= 8; out.push(u8::try_from(bits >> n & 0xff).ok()?); }
    }
    Some(out)
}
/// What the person put into a message. It stays longer than what tools hand over, for they may come back to it.
pub const ATTACHED: &str = "attached";
/// One file may be this large.
pub const MOST_ATTACHED: u64 = 500 << 20;
const HEAD: &str = "[Attached files]";
/// Where a file of this name is put. What it is called is kept as far as a path that stands in a sentence allows.
pub fn place_for(name: &str) -> Result<PathBuf> {
    let name: String = name.rsplit(['/', '\\']).next().unwrap_or_default().chars().map(|c| if c.is_alphanumeric() || "._-()".contains(c) || ('\u{e31}'..='\u{e4e}').contains(&c) { c } else { '-' }).collect();
    let (stem, end) = name.rsplit_once('.').filter(|(s, e)| !s.is_empty() && e.len() <= 10).map_or((name.as_str(), String::new()), |(s, e)| (s, format!(".{e}")));
    let stem: String = stem.trim_start_matches(['.', '-']).chars().take(60).collect();
    let dir = at(ATTACHED);
    fs::create_dir_all(&dir)?;
    Ok(dir.join(format!("{}-{}{end}", crate::bridge::new_id(), if stem.is_empty() { "file" } else { &stem })))
}
fn attached_here(p: &str) -> Option<PathBuf> { let p = real(Path::new(p))?; (p.is_file() && p.starts_with(real(&at(ATTACHED))?)).then_some(p) }
/// The words with the files that go with them, in the one form that every CLI and its record keep: a list of paths at the end.
pub fn with(text: &str, files: &[String]) -> Result<String> {
    if files.len() > 20 { return Err(user(tr("Up to 20 files can go with a message", "แนบได้ไม่เกิน 20 ไฟล์ต่อข้อความ"))); }
    let all = files.iter().map(|f| attached_here(f).map(|p| format!("- {}", p.to_string_lossy())).ok_or_else(|| user(tr("An attached file is gone. Attach it again", "ไม่พบไฟล์ที่แนบแล้ว แนบใหม่อีกครั้ง")))).collect::<Result<Vec<_>>>()?;
    Ok(if all.is_empty() { text.trim().into() } else { format!("{}\n\n{HEAD}\n{}", text.trim(), all.join("\n")).trim().into() })
}
/// Takes them apart again.
pub fn apart(text: &str) -> (String, Vec<String>) {
    if !text.contains(HEAD) { return (text.into(), vec![]); }
    let (mut words, mut files, mut listing) = (vec![], vec![], false);
    let mut lines = text.lines().peekable();
    while let Some(l) = lines.next() {
        if l == HEAD && lines.peek().and_then(|n| n.strip_prefix("- ")).is_some_and(|p| Path::new(p).is_absolute()) { listing = true; continue; }
        if listing && let Some(p) = l.strip_prefix("- ").filter(|p| Path::new(p).is_absolute()) { files.push(p.to_string()); continue; }
        listing = false;
        words.push(l);
    }
    (words.join("\n").trim().into(), files)
}
/// The pictures of a message that a model can look at itself, with their type and what is in them. Only what the person attached here, and only what is
/// what it says it is: one that a model cannot read would stand in the conversation, and fail every turn after it.
pub fn pictures_in(text: &str) -> Vec<(PathBuf, &'static str, Vec<u8>)> {
    apart(text).1.iter().filter_map(|p| {
        let p = attached_here(p)?;
        if p.metadata().ok()?.len() > 3_700_000 { return None; }
        let b = fs::read(&p).ok()?;
        let kind = match &b[..] { [0x89, b'P', b'N', b'G', ..] => "image/png", [0xff, 0xd8, 0xff, ..] => "image/jpeg", [b'G', b'I', b'F', b'8', ..] => "image/gif", [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => "image/webp", _ => return None };
        Some((p, kind, b))
    }).take(10).collect()
}
pub fn encode(b: &[u8]) -> String {
    const ABC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(b.len().div_ceil(3) * 4);
    for c in b.chunks(3) {
        let n = u32::from(c[0]) << 16 | u32::from(*c.get(1).unwrap_or(&0)) << 8 | u32::from(*c.get(2).unwrap_or(&0));
        for i in 0..4 { out.push(if i <= c.len() { ABC[(n >> (18 - 6 * i) & 63) as usize] as char } else { '=' }); }
    }
    out
}
/// Lets go of the old copies, and of the oldest when they take too much room.
pub fn tidy() { tidy_in("media", KEPT, KEPT_BYTES); tidy_in(ATTACHED, KEPT * 4, KEPT_BYTES * 8); }
fn tidy_in(dir: &str, kept: Duration, bytes: u64) {
    let mut all: Vec<_> = fs::read_dir(at(dir)).into_iter().flatten().flatten().filter_map(|d| { let m = d.metadata().ok()?; Some((m.modified().ok()?, m.len(), d.path())) }).collect();
    all.sort_by_key(|x| std::cmp::Reverse(x.0));
    let mut size = 0;
    for (t, n, p) in all { size += n; if size > bytes || t.elapsed().is_ok_and(|e| e > kept) { let _ = fs::remove_file(p); } }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn takes_attached_files_apart_again() {
        #[cfg(windows)] assert_eq!(apart("see\n\n[Attached files]\n- C:\\a b\\x.png"), ("see".into(), vec!["C:\\a b\\x.png".into()]));
        if cfg!(windows) { return; }
        let t = "look at this\n\n[Attached files]\n- /a/b-1.png\n- /a/c.mov\n\nand this\n\n[Attached files]\n- /a/d.pdf";
        assert_eq!(apart(t), ("look at this\n\n\nand this".into(), vec!["/a/b-1.png".into(), "/a/c.mov".into(), "/a/d.pdf".into()]));
        assert_eq!(apart("[Attached files]\n- /x.png"), (String::new(), vec!["/x.png".into()]));
        for plain in ["hi", "[Attached files]\nnone", "- /a\n- /b"] { assert_eq!(apart(plain), (plain.into(), vec![])); }
        assert!(pictures_in("[Attached files]\n- /etc/hostname").is_empty() && with("x", &["/etc/hostname".into()]).is_err());
        for b in [&b""[..], b"h", b"hi", b"hi!", &[255, 0, 254, 7]] { assert_eq!(decode(&encode(b)).unwrap(), b); }
        assert_eq!(encode(b"hi"), "aGk=");
    }
    #[test]
    fn decodes() { assert_eq!(decode("aGk=").unwrap(), b"hi"); assert_eq!(decode("aGkh\n").unwrap(), b"hi!"); assert_eq!(decode("a*"), None); }
    #[test]
    fn shows_only_what_lies_where_sessions_work() {
        let d = std::env::current_dir().unwrap(); // not in the folder for temporary files, which is always open
        let folders = [d.join("src")];
        assert!(look(&d.to_string_lossy(), "src/files.rs", &folders).is_some_and(|f| f.kind == Kind::Text));
        assert!(look(&d.join("src").to_string_lossy(), "../Cargo.toml", &folders).is_none(), "one step out of the folder");
        assert!(look(&d.to_string_lossy(), "/etc/passwd", &folders).is_none());
        assert!(look(&d.to_string_lossy(), "src/nothing.rs", &folders).is_none());
        assert_eq!(look(&d.to_string_lossy(), "src/host", &folders).unwrap().kind, Kind::Folder);
        assert!(open("/etc/passwd", "app", None, &folders).is_err() && read("/etc/passwd", &folders).is_err() && part("/etc/passwd", None, &folders).is_err());
    }
    #[test]
    fn shows_pictures_of_the_person_but_nothing_hidden() {
        let p = |p: &str| personal(Path::new(p));
        assert!(p("Desktop/a.png") && p("Movies/b.MOV") && p(".codex/generated_images/x/c.png"));
        assert!(!p("Desktop/a.txt") && !p(".ssh/key.png") && !p("Library/.cache/a.png") && !p("Desktop"));
    }
    #[test]
    fn hands_a_video_over_in_pieces() {
        let f = std::env::temp_dir().join(format!("interline-{}.mp4", std::process::id()));
        fs::write(&f, b"0123456789").unwrap();
        let p = |r| part(&f.to_string_lossy(), r, &[]).map(|p| (String::from_utf8(p.bytes).unwrap(), p.from, p.part));
        assert_eq!(p(None).unwrap(), ("0123456789".into(), 0, false)); assert_eq!(p(Some("bytes=2-4")).unwrap(), ("234".into(), 2, true));
        assert_eq!(p(Some("bytes=8-")).unwrap(), ("89".into(), 8, true)); assert_eq!(p(Some("bytes=-3")).unwrap(), ("789".into(), 7, true)); assert!(p(Some("bytes=10-")).is_err());
        fs::remove_file(f).unwrap();
    }
}
