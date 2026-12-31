//! Sees the sessions that run on this computer: which are open, whether they work or wait, and what
//! they do at the moment. It only looks while a page is open, and keeps nothing.
//!
//! Which Claude Code sessions are open comes from `claude agents --json`, made for scripts. Codex has
//! no such command, so its sessions are the record files its programs hold open. What a session is
//! doing is read from the end of either CLI's record. Their form is not promised to stay the same, so
//! anything that cannot be read is left out rather than guessed.
use crate::paths::Real;
use crate::lang::tr;
use crate::accounts;
use crate::bridge::Bridge;
use crate::marks::{Needs, asks, trace};
use crate::paths::HOME;
use crate::proc::{self, Keep, headline};
use crate::types::*;
use serde_json::Value;
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

const EVERY: Duration = Duration::from_secs(4);
/// How much of the end of a record is read. One turn can hold long outputs.
const TAIL: u64 = 512 * 1024;

pub async fn watch(b: Arc<Bridge>) {
    let (mut read, mut places) = (Reader::default(), crate::front::Places::default());
    loop {
        b.memory.watched().await;
        let mut found = if b.settings().hide_sessions { vec![] } else { look(&mut read).await };
        places.fill(&mut found).await;
        b.see(found);
        tokio::time::sleep(EVERY).await;
    }
}
/// One look, for when no page is open that would keep looking.
pub async fn once(b: &Bridge) {
    if b.settings().hide_sessions { return; }
    let mut found = look(&mut Reader::default()).await;
    crate::front::Places::default().fill(&mut found).await;
    b.see(found);
}
async fn look(read: &mut Reader) -> Vec<Native> {
    let all = accounts::load().unwrap_or_default();
    let mut out = vec![];
    for a in all.iter().filter(|a| a.agent == Agent::Claude) { out.extend(claude(a, read).await); }
    out.extend(codex(&all, read).await);
    // A CLI may be pointed at the same folder by two accounts.
    let mut seen = std::collections::HashSet::new();
    out.retain(|n: &Native| seen.insert(n.id.clone()));
    read.0.retain(|_, v| std::mem::take(&mut v.used));
    out.sort_by_key(|n| std::cmp::Reverse(n.started_at));
    out
}

async fn claude(a: &Account, read: &mut Reader) -> Vec<Native> {
    let mut c = proc::command(accounts::bin(Agent::Claude), &HOME, &accounts::env_for(a));
    c.args(["agents", "--json"]);
    let Ok(Ok(d)) = tokio::time::timeout(Duration::from_secs(8), proc::run(c, Keep::Head(400_000))).await else { return vec![] };
    let list: Vec<Value> = serde_json::from_str(d.out.trim()).unwrap_or_default();
    list.iter().filter_map(|v| {
        let (id, folder) = (v["sessionId"].as_str()?, v["cwd"].as_str()?);
        let file = find_record(a, id, folder);
        let mut seen = file.as_ref().map(|f| read.last(f, claude_record)).unwrap_or_default();
        seen.title = seen.title.or_else(|| read.name(file.as_ref()?));
        // A subagent has a record of its own beside the session's.
        if let Some(dir) = file.map(|f| f.with_extension("").join("subagents")) {
            for j in seen.jobs.iter_mut().filter(|j| j.kind == JobKind::Agent) { let f = dir.join(format!("agent-{}.jsonl", j.id)); if f.exists() { j.doing = read.last(&f, subagent_record).doing; } }
        }
        let status = v["status"].as_str().or(v["state"].as_str());
        let state = match status { Some("busy" | "working") => NativeState::Working, Some("waiting" | "blocked") => NativeState::Waiting, _ => NativeState::Idle };
        // An unnamed session is called after its folder, which says nothing new.
        let base = Path::new(folder).file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
        let name = v["name"].as_str().filter(|n| !(n.len() == base.len() + 3 && n.to_lowercase().starts_with(&base)) && !n.starts_with(SUMMARY));
        Some(Native {
            id: id.into(), agent: Agent::Claude, account: a.id.clone(), folder: folder.into(), name: name.map(|n| headline(n, 120)).or(seen.title), asked: seen.asked, state, free: status == Some("idle"),
            doing: if state == NativeState::Working { seen.doing } else { None }, waiting: v["waitingFor"].as_str().map(String::from),
            pid: v["pid"].as_u64().map(|p| p as u32), app: None, place: None, started_at: v["startedAt"].as_u64().unwrap_or(0), background: v["kind"] == "background", jobs: seen.jobs,
            needs: seen.last.and_then(|l| l.1).filter(|_| state == NativeState::Idle), said: seen.last.map_or(0, |l| l.0),
        })
    }).collect()
}

async fn codex(all: &[Account], read: &mut Reader) -> Vec<Native> {
    let homes: Vec<(PathBuf, &Account)> = all.iter().filter(|a| a.agent == Agent::Codex).filter_map(|a| Some((accounts::home(a).real().ok()?.join("sessions"), a))).collect();
    if homes.is_empty() { return vec![]; }
    #[cfg(not(windows))]
    let open = {
        // Where macOS keeps it, which a program started at login may not search.
        let lsof = if Path::new("/usr/sbin/lsof").exists() { "/usr/sbin/lsof" } else { "lsof" };
        let mut c = proc::command(lsof, &HOME, &vec![]);
        c.args(["-w", "-n", "-P", "-F", "pn", "-c", "codex"]);
        let Ok(Ok(d)) = tokio::time::timeout(Duration::from_secs(8), proc::run(c, Keep::Head(4_000_000))).await else { return vec![] };
        open_records(&d.out)
    };
    // Windows has no `lsof`. Only what was written to of late is asked about.
    #[cfg(windows)]
    let open = { let dirs: Vec<PathBuf> = homes.iter().map(|(h, _)| h.clone()).collect(); tokio::task::spawn_blocking(move || crate::windows::held(dirs.iter().flat_map(|d| lately(d, 3)))).await.unwrap_or_default() };
    let names: HashMap<PathBuf, HashMap<String, String>> = homes.iter().filter_map(|(h, _)| h.parent()).map(|h| (h.into(), index(h))).collect();
    // Sessions that others started are their work, and are shown with them.
    let mut parts: Vec<(String, Job)> = vec![];
    let mut found: Vec<Native> = open.into_iter().filter_map(|(pid, file)| {
        let (h, a) = homes.iter().find(|(h, _)| file.starts_with(h))?;
        let seen = read.last(&file, codex_record);
        let head = first_line(&file).filter(|v| v["type"] == "session_meta")?;
        let m = &head["payload"];
        let started_at = file.metadata().ok().and_then(|x| x.created().or_else(|_| x.modified()).ok()).and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
        if !m["parent_thread_id"].is_null() || m["thread_source"] == "subagent" {
            if seen.working && let Some(parent) = m["parent_thread_id"].as_str() {
                let asked = seen.asked.unwrap_or_else(|| "sub-agent".into());
                parts.push((parent.into(), Job { who: m["agent_nickname"].as_str().map(String::from), doing: seen.doing, started_at, ..Job::new(m["id"].as_str()?, JobKind::Agent, &asked, "") }));
            }
            return None;
        }
        Some(Native {
            id: m["id"].as_str()?.into(), agent: Agent::Codex, account: a.id.clone(), folder: seen.folder.or_else(|| m["cwd"].as_str().map(String::from))?, name: h.parent().and_then(|h| names.get(h)?.get(m["id"].as_str()?).cloned()), asked: seen.asked,
            state: if seen.working { NativeState::Working } else { NativeState::Idle }, free: false, doing: if seen.working { seen.doing } else { None }, waiting: None,
            pid: Some(pid).filter(|p| *p > 0), app: None, place: None, started_at, background: false, jobs: vec![],
            needs: seen.last.and_then(|l| l.1).filter(|_| !seen.working), said: seen.last.map_or(0, |l| l.0),
        })
    }).collect();
    for (parent, j) in parts { if let Some(n) = found.iter_mut().find(|n| n.id == parent) { n.jobs.push(j); } }
    found
}
/// The name in a record of Claude Code: the person's own before the one it found.
fn given(rows: &[Value]) -> Option<String> {
    let last = |kind: &str, key: &str| rows.iter().rev().find(|r| r["type"] == kind).and_then(|r| r[key].as_str()).and_then(|t| line(t, 120));
    last("custom-title", "customTitle").or_else(|| last("ai-title", "aiTitle"))
}
/// The names that Codex keeps for its threads. The last line about one counts.
fn index(home: &Path) -> HashMap<String, String> {
    let f = home.join("session_index.jsonl");
    let size = f.metadata().map_or(0, |m| m.len());
    tail(&f, size, 4 << 20).unwrap_or_default().iter().filter_map(|r| Some((r["id"].as_str()?.to_string(), line(r["thread_name"].as_str()?, 120)?))).collect()
}
/// The name of a session in the CLI's own app, when it has one.
pub fn title(a: &Account, id: &str, folder: &str) -> Option<String> {
    match a.agent {
        Agent::Claude => { let f = find_record(a, id, folder)?; let size = f.metadata().ok()?.len(); given(&tail(&f, size, TAIL)?) }
        Agent::Codex => index(&accounts::home(a)).remove(id),
        Agent::Agy | Agent::Assistant => None,
    }
}
/// The records below a folder that were written to in the last two days.
#[cfg(windows)]
fn lately(dir: &Path, deep: u8) -> Vec<PathBuf> {
    dir.read_dir().into_iter().flatten().flatten().flat_map(|f| {
        let p = f.path();
        let new = || f.metadata().ok().and_then(|m| m.modified().ok()).is_some_and(|t| t.elapsed().is_ok_and(|e| e < Duration::from_secs(2 * 86_400)));
        if p.is_dir() { if deep > 0 { lately(&p, deep - 1) } else { vec![] } } else if p.extension().is_some_and(|e| e == "jsonl") && new() { vec![p] } else { vec![] }
    }).collect()
}
/// Process and file, out of what `lsof -F pn` prints.
#[cfg_attr(windows, allow(dead_code))]
fn open_records(out: &str) -> Vec<(u32, PathBuf)> {
    let (mut pid, mut found) = (0, vec![]);
    for l in out.lines() {
        if let Some(p) = l.strip_prefix('p') { pid = p.parse().unwrap_or(0); }
        else if let Some(n) = l.strip_prefix('n') && n.ends_with(".jsonl") && n.contains("/rollout-") && !found.iter().any(|(_, f)| f == Path::new(n)) { found.push((pid, PathBuf::from(n))); }
    }
    found
}

/// What the end of a record says.
#[derive(Debug, Default, Clone, PartialEq)]
struct Seen { /** The name it goes by in the CLI's own app. */ title: Option<String>, asked: Option<String>, doing: Option<String>, working: bool, folder: Option<String>, jobs: Vec<Job>, /** Its last words of this turn, and whether they are an error. */ last: Option<(u64, Option<Needs>)> }
struct Read1 { size: u64, seen: Seen, used: bool, /** Whether the whole record was searched for a name. */ searched: bool }
/// Reads a record again only when it has grown.
#[derive(Default)]
struct Reader(HashMap<PathBuf, Read1>);
impl Reader {
    fn last(&mut self, file: &Path, parse: fn(&[Value]) -> Seen) -> Seen {
        let size = file.metadata().map_or(0, |m| m.len());
        if let Some(r) = self.0.get_mut(file) && r.size == size { r.used = true; return r.seen.clone(); }
        let mut seen = tail(file, size, TAIL).map(|t| parse(&t)).unwrap_or_default();
        // A long turn may have pushed the request out of the part that was read.
        if let Some(old) = self.0.get(file) {
            seen.asked = seen.asked.or_else(|| old.seen.asked.clone());
            seen.title = seen.title.or_else(|| old.seen.title.clone());
        }
        let searched = self.0.get(file).is_some_and(|r| r.searched);
        self.0.insert(file.into(), Read1 { size, seen: seen.clone(), used: true, searched });
        seen
    }
    /// A long session may have got its name far above the part that was read. That is looked for once.
    fn name(&mut self, file: &Path) -> Option<String> {
        let r = self.0.get_mut(file)?;
        if r.seen.title.is_none() && r.size > TAIL && !std::mem::replace(&mut r.searched, true) {
            use std::io::BufRead;
            let rows: Vec<Value> = std::io::BufReader::new(std::fs::File::open(file).ok()?).split(b'\n').map_while(Result::ok).filter(|l| l.len() < 4096 && l.windows(6).any(|w| w == b"-title")).filter_map(|l| serde_json::from_slice(&l).ok()).collect();
            r.seen.title = given(&rows);
        }
        r.seen.title.clone()
    }
}
pub fn tail(file: &Path, size: u64, most: u64) -> Option<Vec<Value>> {
    let mut f = std::fs::File::open(file).ok()?;
    let from = size.saturating_sub(most);
    f.seek(SeekFrom::Start(from)).ok()?;
    let mut b = Vec::new();
    f.take(most * 2).read_to_end(&mut b).ok()?;
    let text = String::from_utf8_lossy(&b);
    Some(text.lines().skip(usize::from(from > 0)).filter_map(|l| serde_json::from_str(l).ok()).collect())
}
fn first_line(file: &Path) -> Option<Value> {
    use std::io::BufRead;
    let mut l = String::new();
    std::io::BufReader::new(std::fs::File::open(file).ok()?.take(1 << 20)).read_line(&mut l).ok()?;
    serde_json::from_str(&l).ok()
}
fn find(dir: &Path, depth: usize, is: &dyn Fn(&str) -> bool) -> Option<PathBuf> {
    std::fs::read_dir(dir).ok()?.flatten().find_map(|d| {
        if d.file_name().to_str().is_some_and(is) { return Some(d.path()); }
        if depth > 0 && d.path().is_dir() { find(&d.path(), depth - 1, is) } else { None }
    })
}
/// The CLI's own record of a session.
pub fn find_record(a: &Account, id: &str, folder: &str) -> Option<PathBuf> {
    // Ids are part of a file name here, and come from outside.
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') { return None; }
    match a.agent {
        Agent::Claude => {
            let projects = accounts::home(a).join("projects");
            // The folder's name is the path with everything but letters and digits as a dash.
            let slug: String = folder.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
            Some(projects.join(slug).join(format!("{id}.jsonl"))).filter(|f| f.exists()).or_else(|| find(&projects, 1, &|n| n == format!("{id}.jsonl")))
        }
        Agent::Codex => { let name = |n: &str| n.starts_with("rollout-") && n.ends_with(&format!("{id}.jsonl")); find(&accounts::home(a).join("sessions"), 3, &name).or_else(|| find(&accounts::home(a).join("archived_sessions"), 3, &name)) }
        Agent::Agy | Agent::Assistant => None,
    }
}
fn line(s: &str, max: usize) -> Option<String> { Some(headline(s, max)).filter(|l| !l.is_empty()) }
/// What the person typed. Both CLIs also file their own notes as if the person had said them.
/// Claude Code writes a call down as tags around its name and what came after it.
pub fn called(s: &str) -> Option<String> {
    let part = |tag: &str| s.split_once(&format!("<{tag}>"))?.1.split_once(&format!("</{tag}>")).map(|(t, _)| t.trim().to_string());
    let name = part("command-name").filter(|n| n.starts_with('/'))?;
    Some(format!("{name} {}", part("command-args").unwrap_or_default()).trim_end().to_string())
}
/// How the summary begins that Claude Code goes on from after a conversation got too long.
const SUMMARY: &str = "This session is being continued from a previous conversation";
/// What the person asked for. What another session wrote is not that, though it stands in the same place.
fn wanted(s: &str) -> Option<String> {
    match crate::host::letters::unwrap(s) { Some((from, text)) => typed(&text).filter(|_| from.is_empty()), None => typed(s).filter(|_| !s.trim_start().starts_with(crate::host::letters::NEIGHBOUR.trim_end())) }
}
pub fn typed(s: &str) -> Option<String> {
    let (s, files) = crate::files::apart(s);
    let s = s.trim();
    if s.is_empty() && !files.is_empty() { return Some(tr("Attachments", "ไฟล์แนบ").into()); }
    if let Some(c) = called(s).filter(|_| s.starts_with('<')) { return line(&c, 300); }
    if s.starts_with('<') || s.starts_with(SUMMARY) || s.starts_with("Caveat:") || s.starts_with("[Request interrupted") { None } else { line(s, 300) } }

/// In a subagent's own record every row is marked as a side of another conversation.
fn subagent_record(rows: &[Value]) -> Seen { claude_rows(rows, true) }
fn claude_record(rows: &[Value]) -> Seen { claude_rows(rows, false) }
/// Milliseconds since 1970, out of "2026-12-24T03:00:24.248Z".
pub fn when(v: &Value) -> Option<u64> {
    // Of a fraction only the thousandths count. Without one, what follows the seconds is the zone, which is always zero here.
    let n: Vec<i64> = v.as_str()?.split(|c: char| !c.is_ascii_digit()).enumerate().filter_map(|(i, x)| if i == 6 { x.get(..3).unwrap_or("0") } else { x }.parse().ok()).collect();
    let [y, m, d, h, min, s, ms, ..] = n[..] else { return None };
    // The days since 1970, with years counted from March so that a leap day comes last.
    let (y, m) = if m > 2 { (y, m - 3) } else { (y - 1, m + 9) };
    let days = y * 365 + y / 4 - y / 100 + y / 400 + (m * 153 + 2) / 5 + d - 1 - 719_468;
    u64::try_from((((days * 24 + h) * 60 + min) * 60 + s) * 1000 + ms).ok()
}
fn claude_rows(rows: &[Value], side: bool) -> Seen {
    let mut s = Seen::default();
    // Subagents and commands left running, by the call that started them.
    let mut jobs: Vec<(String, Job)> = vec![];
    let told = |r: &Value| -> Option<String> { let c = &r["content"]; let t = c.as_str().or_else(|| r["message"]["content"].as_str()).or_else(|| r["message"]["content"][0]["text"].as_str())?; Some(t.split_once("<task-notification>")?.1.split_once("<tool-use-id>")?.1.split_once("</tool-use-id>")?.0.into()) };
    if !side { for r in rows.iter().filter(|r| r["isSidechain"] != true) {
        if let Some(call) = told(r) { jobs.retain(|(c, _)| *c != call); }
        for c in r["message"]["content"].as_array().into_iter().flatten() {
            let (id, input) = (c["id"].as_str().unwrap_or_default(), &c["input"]);
            match (c["type"].as_str(), c["name"].as_str()) {
                (Some("tool_use"), Some("Agent" | "Task")) => { let mut j = Job::new(id, JobKind::Agent, input["description"].as_str().unwrap_or("sub-agent"), input["prompt"].as_str().unwrap_or_default()); j.who = input["subagent_type"].as_str().map(String::from); j.started_at = when(&r["timestamp"]).unwrap_or(0); jobs.push((id.into(), j)); }
                (Some("tool_use"), Some("Bash" | "PowerShell")) if input["run_in_background"] == true => { let cmd = input["command"].as_str().unwrap_or_default(); let mut j = Job::new(id, JobKind::Command, input["description"].as_str().unwrap_or(cmd), cmd); j.started_at = when(&r["timestamp"]).unwrap_or(0); jobs.push((id.into(), j)); }
                (Some("tool_result"), _) => {
                    let (call, text) = (c["tool_use_id"].as_str().unwrap_or_default(), c["content"].as_str().or_else(|| c["content"][0]["text"].as_str()).unwrap_or_default());
                    // Only the first answer says that it goes on. Any other is its end.
                    let own = |mark: &str| text.split_once(mark).and_then(|(_, t)| t.split(|c: char| !c.is_ascii_alphanumeric()).next()).map(String::from);
                    match own("agentId: ").filter(|_| text.starts_with("Async agent launched")).or_else(|| own("running in background with ID: ")) { Some(name) => for (_, j) in jobs.iter_mut().filter(|(c, _)| c == call) { j.id.clone_from(&name); }, None => jobs.retain(|(c, _)| c != call) }
                }
                _ => {}
            }
        }
    } }
    s.jobs = jobs.into_iter().map(|(_, j)| j).collect();
    let words = |t: &str, bad: bool| Some((trace(t), if bad { Some(Needs::Error) } else { asks(t).then_some(Needs::Answer) }));
    s.title = given(rows);
    let mut open: Vec<(String, String)> = vec![];
    for r in rows.iter().filter(|r| (side || r["isSidechain"] != true) && r["isMeta"] != true) {
        let content = &r["message"]["content"];
        match r["type"].as_str() {
            Some("user") => {
                // Anything that comes after its words has dealt with them, a stop by the person too.
                s.last = None;
                if let Some(t) = content.as_str().and_then(wanted) { s.asked = Some(t); open.clear(); }
                for c in content.as_array().into_iter().flatten() {
                    if c["type"] == "tool_result" { open.retain(|(id, _)| c["tool_use_id"].as_str() != Some(id)); }
                    if c["type"] == "text" && let Some(t) = c["text"].as_str().and_then(wanted) { s.asked = Some(t); open.clear(); }
                }
            }
            Some("assistant") => for c in content.as_array().into_iter().flatten() {
                if let Some(t) = c["text"].as_str().filter(|_| c["type"] == "text") { s.last = words(t, r["isApiErrorMessage"] == true); }
                if c["type"] != "tool_use" { continue; }
                s.last = None;
                open.push((c["id"].as_str().unwrap_or_default().into(), act(c["name"].as_str().unwrap_or_default(), &c["input"])));
            },
            _ => {}
        }
    }
    s.doing = open.pop().map(|(_, t)| t);
    s
}
fn codex_record(rows: &[Value]) -> Seen {
    let mut s = Seen::default();
    let mut open: Vec<(String, String)> = vec![];
    for r in rows {
        let p = &r["payload"];
        match (r["type"].as_str().unwrap_or_default(), p["type"].as_str().unwrap_or_default()) {
            ("event_msg", "task_started") => { s.working = true; s.last = None; open.clear(); }
            ("event_msg", "task_complete" | "turn_aborted") => { s.working = false; open.clear(); s.last = p["last_agent_message"].as_str().map(|t| (trace(t), asks(t).then_some(Needs::Answer))); }
            ("event_msg", "item_completed") if p["item"]["type"] == "UserMessage" => if let Some(t) = p["item"]["content"].as_array().into_iter().flatten().find_map(|c| wanted(c["text"].as_str()?)) { s.asked = Some(t); },
            ("event_msg", "user_message") => if let Some(t) = p["message"].as_str().and_then(wanted) { s.asked = Some(t); },
            ("turn_context", _) => if let Some(c) = p["cwd"].as_str() { s.folder = Some(c.into()); },
            ("response_item", "function_call" | "custom_tool_call" | "local_shell_call") => {
                let args = p["arguments"].as_str().and_then(|a| serde_json::from_str(a).ok()).unwrap_or_else(|| p["action"].clone());
                let name = match p["namespace"].as_str() { Some(n) => format!("{n}__{}", p["name"].as_str().unwrap_or_default()), None => p["name"].as_str().unwrap_or("shell").into() };
                open.push((p["call_id"].as_str().unwrap_or_default().into(), act(&name, &args)));
                s.working = true; // seen from the middle of a turn
            }
            ("response_item", "function_call_output" | "custom_tool_call_output") => open.retain(|(id, _)| p["call_id"].as_str() != Some(id)),
            _ => {}
        }
    }
    s.doing = open.pop().map(|(_, t)| t);
    s
}
/// One tool call in a few words: a command, or the tool and the file or thing it is used on.
pub fn act(name: &str, input: &Value) -> String {
    let text = |k: &str| input[k].as_str().map(String::from).or_else(|| input[k].as_array().map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" ")));
    if let Some(c) = ["command", "cmd"].iter().find_map(|k| text(k)).and_then(|c| line(&c, 160)) { return c; }
    let short = name.rsplit("__").next().unwrap_or(name);
    let on = ["file_path", "path", "notebook_path", "pattern", "query", "url", "description", "name"].iter().find_map(|k| text(k)).and_then(|t| line(&t, 120));
    let who = match name.strip_prefix("mcp__").and_then(|n| n.split("__").next()) { Some(server) => format!("{server} {short}"), None => short.to_string() };
    match on { Some(o) => format!("{who} {o}"), None => who }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn goes_by_the_name_that_the_cli_keeps() {
        let ai = json!({ "type": "ai-title", "aiTitle": "Refund rounding" });
        assert_eq!(claude_record(std::slice::from_ref(&ai)).title.as_deref(), Some("Refund rounding"));
        assert_eq!(given(&[ai.clone(), json!({ "type": "custom-title", "customTitle": "ห้องคิว" }), ai]).as_deref(), Some("ห้องคิว"));
        let home = std::env::temp_dir().join(format!("interline-index-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(home.join("session_index.jsonl"), "{\"id\":\"a\",\"thread_name\":\"One\"}\n{\"id\":\"a\",\"thread_name\":\"Two\"}\n").unwrap();
        assert_eq!(index(&home).remove("a").as_deref(), Some("Two"));
        std::fs::remove_dir_all(home).unwrap();
    }
    #[test]
    fn a_name_is_the_persons_or_the_clis() {
        let says = |t: &str| json!({ "type": "user", "message": { "content": t } });
        let summary = says("This session is being continued from a previous conversation that ran out of context.");
        let letter = |back| says(&crate::host::letters::wrap("ab1", "Codex in shop", Some("x"), back, false, "look at this"));
        assert_eq!(claude_record(&[says("fix the map"), summary.clone(), letter(true), says("Another Claude session sent a message:\nhi")]).asked.as_deref(), Some("fix the map"));
        assert_eq!(claude_record(&[says(&crate::host::letters::own("ab1", "go on"))]).asked.as_deref(), Some("go on"));
        let file = std::env::temp_dir().join(format!("interline-long-{}.jsonl", std::process::id()));
        let far = format!("{}\n{}\n", json!({ "type": "ai-title", "aiTitle": "Ice map" }), format!("{summary}\n").repeat(9000));
        std::fs::write(&file, &far).unwrap();
        let mut r = Reader::default();
        let seen = r.last(&file, claude_record);
        assert_eq!((seen.title, seen.asked, r.name(&file).as_deref()), (None, None, Some("Ice map")));
        std::fs::write(&file, format!("{far}{}\n", says("next"))).unwrap();
        assert_eq!(r.last(&file, claude_record).title.as_deref(), Some("Ice map"), "and is kept");
        std::fs::remove_file(file).unwrap();
    }
    #[test]
    fn reads_what_claude_is_doing() {
        let mut rows = vec![
            json!({ "type": "user", "message": { "content": "<command-name>/clear</command-name>" } }),
            json!({ "type": "user", "message": { "content": "fix the retry\nplease" } }),
            json!({ "type": "assistant", "message": { "content": [{ "type": "tool_use", "id": "1", "name": "Bash", "input": { "command": "npm test", "description": "Run tests" } }] } }),
            json!({ "type": "assistant", "isSidechain": true, "message": { "content": [{ "type": "tool_use", "id": "9", "name": "Read", "input": {} }] } }),
        ];
        let s = claude_record(&rows);
        assert_eq!((s.asked.as_deref(), s.doing.as_deref()), (Some("fix the retry"), Some("npm test")));
        rows.push(json!({ "type": "user", "message": { "content": [{ "type": "tool_result", "tool_use_id": "1", "content": "ok" }] } }));
        assert_eq!(claude_record(&rows).doing, None);
        rows.push(json!({ "type": "assistant", "message": { "content": [{ "type": "tool_use", "id": "2", "name": "mcp__interline__ask", "input": { "task": "x" } }] } }));
        assert_eq!(claude_record(&rows).doing.as_deref(), Some("interline ask"));
        assert_eq!(claude_record(&[json!({ "type": "something-new" }), json!(3)]), Seen::default(), "a new form is skipped, not guessed at");
    }
    #[test]
    fn sees_what_claude_left_running() {
        let call = |id: &str, name: &str, input: Value| json!({ "type": "assistant", "timestamp": "2026-12-24T03:00:24.248Z", "message": { "content": [{ "type": "tool_use", "id": id, "name": name, "input": input }] } });
        let answer = |id: &str, t: &str| json!({ "type": "user", "message": { "content": [{ "type": "tool_result", "tool_use_id": id, "content": t }] } });
        let mut rows = vec![
            call("1", "Bash", json!({ "command": "npm run dev", "description": "dev server", "run_in_background": true })), answer("1", "Command running in background with ID: b3j8. Output is being written to: /x/b3j8.output."),
            call("2", "Agent", json!({ "description": "look", "prompt": "p", "subagent_type": "Explore" })), answer("2", "Async agent launched successfully. (x)\nagentId: a24 (internal)"),
            call("3", "Agent", json!({ "description": "wait for it" })), call("4", "Bash", json!({ "command": "ls" })),
        ];
        let names = |r: &[Value]| claude_record(r).jobs.iter().map(|j| format!("{} {}", j.id, j.name)).collect::<Vec<_>>();
        assert_eq!(names(&rows), ["b3j8 dev server", "a24 look", "3 wait for it"]);
        assert_eq!(claude_record(&rows).jobs[0].started_at, 1_798_081_224_248);
        rows.push(answer("3", "the report"));
        rows.push(json!({ "type": "queue-operation", "content": "<task-notification>\n<task-id>a24</task-id>\n<tool-use-id>2</tool-use-id>\n<status>completed</status>" }));
        assert_eq!(names(&rows), ["b3j8 dev server"]);
    }
    #[test]
    fn reads_what_codex_is_doing() {
        let e = |t: &str, p: Value| { let mut p = p; p["type"] = json!(t); json!({ "type": if ["function_call", "function_call_output"].contains(&t) { "response_item" } else { "event_msg" }, "payload": p }) };
        let mut rows = vec![
            e("task_started", json!({})),
            e("item_completed", json!({ "item": { "type": "UserMessage", "content": [{ "type": "text", "text": "review it" }] } })),
            e("function_call", json!({ "call_id": "1", "name": "exec_command", "arguments": "{\"cmd\":\"cargo test\"}" })),
        ];
        let s = codex_record(&rows);
        assert_eq!((s.working, s.asked.as_deref(), s.doing.as_deref()), (true, Some("review it"), Some("cargo test")));
        rows.push(e("task_complete", json!({})));
        assert_eq!((codex_record(&rows).working, codex_record(&rows).doing), (false, None));
    }
    #[test]
    fn knows_when_a_session_elsewhere_waits_for_the_person() {
        let (say, ask) = (|t: &str| json!({ "type": "assistant", "message": { "content": [{ "type": "text", "text": t }] } }), json!({ "type": "user", "message": { "content": "go" } }));
        let needs = |r: &[Value]| claude_record(r).last.and_then(|l| l.1);
        assert_eq!(needs(&[ask.clone(), say("Push it?")]), Some(Needs::Answer));
        assert_eq!(needs(&[ask.clone(), say("Done.")]), None);
        assert_eq!(needs(&[say("Push it?"), ask.clone()]), None);
        assert_eq!(needs(&[say("Push it?"), json!({ "type": "user", "message": { "content": "[Request interrupted by user]" } })]), None);
        assert_eq!(needs(&[ask, json!({ "type": "assistant", "isApiErrorMessage": true, "message": { "content": [{ "type": "text", "text": "API Error: 500" }] } })]), Some(Needs::Error));
        let codex = |t: &str| codex_record(&[json!({ "type": "event_msg", "payload": { "type": "task_complete", "last_agent_message": t } })]).last.and_then(|l| l.1);
        assert_eq!((codex("Which one?"), codex("Done.")), (Some(Needs::Answer), None));
    }
    #[test]
    fn finds_open_records() {
        assert_eq!(open_records("p12\nf43\nn/h/.codex/thread-writer-locks/a.lock\nn/h/.codex/sessions/2026/12/23/rollout-x.jsonl\nn/h/.codex/sessions/2026/12/23/rollout-x.jsonl\np13\nn/tmp/other.jsonl\n"), [(12, PathBuf::from("/h/.codex/sessions/2026/12/23/rollout-x.jsonl"))]);
    }
}
