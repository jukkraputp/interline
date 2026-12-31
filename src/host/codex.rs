//! A Codex session held through `codex app-server`.
use crate::lang::tr;
use crate::say;
use super::{Answer, Change, Driver, history};
use crate::accounts::{bin, env_for};
use crate::agents::{Say, unwrap_shell};
use crate::bridge::new_id;
use crate::proc;
use crate::types::*;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::Path;
use tokio::process::Command;

struct Codex {
    /// When the quota that is used up comes back.
    full: Option<u64>,
    folder: String, mode: Mode, model: Option<String>, effort: Option<String>, open: (&'static str, Value),
    thread: Option<String>, turn: Option<String>,
    /// Messages that wait for the thread, or for a turn that would not take them.
    queue: VecDeque<String>,
    next: u64, sent: HashMap<u64, Sent>, asked: HashMap<String, (Value, String, Value)>,
    /// Shown already when the person sent them, so Codex's echo is left out.
    said: HashSet<String>, last_error: String,
    /// Commands that have not ended: what they are, and the process to stop. They become jobs once the session goes on without them.
    open_commands: HashMap<String, Job>, processes: HashMap<String, String>, stopping: HashSet<String>,
    /// Its subagents by their thread, and the turn each is in.
    agents: HashMap<String, Job>, turns: HashMap<String, String>,
    /// Whether to guess the next message, and the question that is out about it.
    suggest: bool, guessing: Option<u64>,
    /// Whether it still has to be given a name, the question for one that is out, and the last turn that ended, which it can be asked beside.
    nameless: bool, naming: Option<u64>, ended: Value,
    /// While Codex's own review runs.
    reviewing: bool,
    /// What the turn was started with, and what a new thread needs, for when this one cannot be used by the account that is signed in now.
    last: String, account: Account, fresh: Value, carried: bool,
    /// It has been taken out of the archive once.
    fetched: bool,
}
enum Sent { Init, Thread, Fetched, Anew(Vec<Value>), Carried(String), Turn, Steer(String), Guess, Name, Other }
/// Its own apps find a name in the same way: they ask a model, and then set it.
const NAME: &str = "Name this conversation, so that the person can find it again in a long list. Give what it is about as a noun phrase of two to six words, in the language the person writes in. Keep names of files, functions and products as they are. Do not begin with a verb, and leave out words such as task or request. Answer with the name alone, on one line, without quotes or a full stop.";
/// Codex can answer a question beside a thread without it becoming part of it. It has no words of its own for this one.
const GUESS: &str = "Predict the next message this person will send you, the way they would type it: in the language they write in, in their own style, at most 12 words. If you asked them something or offered choices, give the answer they would most likely pick. If the work is done and one next step is obvious, such as running the tests or committing, give that. Never suggest something risky they have not asked for, thanks, or a question about you. Answer with that message alone, without quotes. If nothing is obvious, or something has just gone wrong, answer NONE.";

pub fn open(a: &Account, t: &Talk, suggest: bool) -> anyhow::Result<(Command, Box<dyn Driver>)> {
    let mut c = proc::command(bin(Agent::Codex), Path::new(&t.folder), &env_for(a));
    if t.plain { crate::plain::codex(a, &mut c)?; }
    c.arg("app-server");
    // What it may touch goes with each turn. Asked for here, it would mark the folder as trusted in the person's settings.
    let mut p = json!({ "cwd": t.folder, "sandbox": "read-only", "approvalPolicy": "on-request", "approvalsReviewer": "user" });
    if let Some(m) = &t.model { p["model"] = json!(m); }
    // This takes the place of what the person has in the settings of Codex, so that goes along.
    let own = std::fs::read_to_string(crate::accounts::home(a).join("config.toml")).ok().and_then(|t| t.parse::<toml_edit::DocumentMut>().ok()).and_then(|d| Some(d.get("developer_instructions")?.as_str()?.trim().to_string())).filter(|o| !t.plain && !o.is_empty());
    p["developerInstructions"] = json!(own.map_or_else(|| super::PAGE.to_string(), |o| format!("{o}\n\n{}", super::PAGE)));
    if a.local.is_none() { p["config"] = crate::context::now().config(); }
    let fresh = p.clone();
    let method = match (&t.fork_from, &t.native) {
        (Some(n), _) => { p["threadId"] = json!(n); "thread/fork" }
        (None, Some(n)) => { p["threadId"] = json!(n); "thread/resume" }
        _ => "thread/start",
    };
    Ok((c, Box::new(Codex { nameless: t.naming == Some(Naming::Open), naming: None, ended: Value::Null, full: None, folder: t.folder.clone(), mode: t.mode, model: t.model.clone(), effort: t.effort.clone(), open: (method, p), thread: None, turn: None, queue: VecDeque::new(), next: 0, sent: HashMap::new(), asked: HashMap::new(), said: HashSet::new(), last_error: String::new(), open_commands: HashMap::new(), processes: HashMap::new(), stopping: HashSet::new(), agents: HashMap::new(), turns: HashMap::new(), suggest, guessing: None, reviewing: false, last: String::new(), account: a.clone(), fresh, carried: false, fetched: false })))
}
fn text(v: &Value) -> String { v.as_str().unwrap_or_default().to_string() }
fn input(t: &str) -> Value { json!(std::iter::once(json!({ "type": "text", "text": t, "text_elements": [] })).chain(crate::files::pictures_in(t).iter().map(|(p, ..)| json!({ "type": "localImage", "path": p }))).collect::<Vec<_>>()) }

fn subagent(thread: &str) -> Job { Job { can_stop: true, ..Job::new(thread, JobKind::Agent, "sub-agent", "") } }

impl Codex {
    fn ask(&mut self, say: &Say, what: Sent, method: &str, params: &Value) {
        self.next += 1;
        self.sent.insert(self.next, what);
        say.send(&json!({ "id": self.next, "method": method, "params": params }));
    }
    fn go(&mut self, say: &Say) {
        let Some(thread) = self.thread.clone() else { return };
        if self.turn.is_some() || self.queue.is_empty() { return; }
        for id in [self.guessing.take(), self.naming.take()].into_iter().flatten() { self.ask(say, Sent::Other, "thread/sample/cancel", &json!({ "requestId": id })); }
        // The CLI's own commands are calls of their own here, so each takes a turn for itself.
        if let Some((method, more)) = self.queue.front().and_then(|t| command(t)) {
            self.last = self.queue.pop_front().unwrap_or_default();
            self.turn = Some(String::new());
            let mut p = json!({ "threadId": thread });
            if let (Value::Object(p), Value::Object(more)) = (&mut p, more) { p.extend(more); }
            return self.ask(say, Sent::Turn, method, &p);
        }
        let ends = self.queue.iter().position(|t| command(t).is_some()).unwrap_or(self.queue.len());
        let t = self.queue.drain(..ends).collect::<Vec<_>>().join("\n\n");
        self.said.insert(t.clone());
        self.last.clone_from(&t);
        self.turn = Some(String::new()); // its id comes with the answer
        let policy = match self.mode { Mode::Edit | Mode::Auto | Mode::Free => json!({ "type": "workspaceWrite", "writableRoots": [], "networkAccess": false, "excludeTmpdirEnvVar": false, "excludeSlashTmp": false }), _ => json!({ "type": "readOnly", "networkAccess": false }) };
        let approval = if self.mode == Mode::Plan { "never" } else { "on-request" };
        // Said every time: left out, Codex may choose the reviewer itself, and "ask first" has to mean the person.
        let reviewer = if self.mode == Mode::Auto { "auto_review" } else { "user" };
        let t = if self.mode == Mode::Plan { format!("{t}\n\n(Plan only: look around and answer with a plan. Do not change anything yet.)") } else { t };
        self.said.insert(t.clone());
        let mut p = json!({ "threadId": thread, "input": input(&t), "sandboxPolicy": policy, "approvalPolicy": approval, "approvalsReviewer": reviewer });
        if let Some(m) = &self.model { p["model"] = json!(m); }
        if let Some(e) = &self.effort { p["effort"] = json!(e); }
        self.ask(say, Sent::Turn, "turn/start", &p);
    }
    /// The conversation goes on in a new thread, with all of it that can be read, and the message is sent again there. The old thread stays as it was.
    fn carry_over(&mut self, say: &Say) -> Vec<Change> {
        self.carried = true;
        let old = self.thread.take().unwrap_or_default();
        let items = history::carried(&self.account, &old, &self.folder);
        self.queue.push_front(std::mem::take(&mut self.last));
        self.last_error.clear();
        let fresh = self.fresh.clone();
        self.ask(say, Sent::Anew(items), "thread/start", &fresh);
        vec![Change::Item(Item::note(&new_id(), tr("The account signed in now cannot open what the earlier account thought, so the conversation goes on in a new Codex session", "บัญชีที่ล็อกอินอยู่ตอนนี้เปิดบันทึกการคิดของบัญชีเดิมไม่ได้ จึงพาบทสนทนามาทำต่อใน session ใหม่ของ Codex")))]
    }
    /// Asks what the person may say next, once there is something to go on from.
    /// Asks for a name first where there is none, and then for what may come next.
    fn after(&mut self, turn: Value, say: &Say) {
        self.ended = turn;
        if !self.nameless || !self.find_name(say) { let t = self.ended.clone(); self.wonder(&t, say); }
    }
    fn find_name(&mut self, say: &Say) -> bool {
        let Some(th) = self.thread.clone().filter(|_| self.naming.is_none() && self.turn.is_none() && self.ended["status"] == "completed") else { return false };
        self.ask(say, Sent::Name, "thread/sample", &json!({ "threadId": th, "expectedTurnId": self.ended["id"], "prompt": NAME, "effort": "low" }));
        self.naming = Some(self.next);
        true
    }
    fn wonder(&mut self, turn: &Value, say: &Say) {
        let Some(th) = self.thread.clone().filter(|_| self.suggest && turn["status"] == "completed") else { return };
        self.ask(say, Sent::Guess, "thread/sample", &json!({ "threadId": th, "expectedTurnId": turn["id"], "prompt": GUESS, "effort": "low" }));
        self.guessing = Some(self.next);
    }
    fn answered(&mut self, id: u64, m: &Value, say: &Say) -> Vec<Change> {
        let failed = m["error"]["message"].as_str().map(String::from);
        match self.sent.remove(&id) {
            Some(Sent::Init) => {
                say.send(&json!({ "method": "initialized" }));
                let (method, p) = self.open.clone();
                self.ask(say, Sent::Thread, method, &p);
                vec![]
            }
            Some(Sent::Thread) => {
                if let Some(e) = failed {
                    // The person put it away in Codex, and now goes on with it here.
                    if e.contains("is archived") && !std::mem::replace(&mut self.fetched, true) { let p = json!({ "threadId": self.open.1["threadId"] }); self.ask(say, Sent::Fetched, "thread/unarchive", &p); return vec![]; }
                    return vec![Change::Done(Some(if e.contains("active writer") { tr("This session is also open in Codex somewhere else. Close it there, then go on here", "session นี้เปิดอยู่ใน Codex ที่อื่นด้วย ปิดตรงนั้นก่อน แล้วสั่งต่อที่นี่ได้เลย").into() } else { e }))];
                }
                let t = text(&m["result"]["thread"]["id"]);
                self.thread = Some(t.clone());
                self.go(say);
                let mut c = vec![Change::Native(t)];
                if let Some(n) = m["result"]["thread"]["name"].as_str().filter(|n| !n.is_empty()) { self.nameless = false; c.push(Change::Title(n.into())); }
                c.extend([Change::Using(text(&m["result"]["model"])), Change::Effort(m["result"]["reasoningEffort"].as_str().filter(|_| self.effort.is_none()).map(String::from))]);
                c
            }
            Some(Sent::Fetched) => {
                if let Some(e) = failed { return vec![Change::Done(Some(e))]; }
                let (method, p) = self.open.clone();
                self.ask(say, Sent::Thread, method, &p);
                vec![Change::Item(Item::note(&new_id(), tr("This session was archived in Codex. It is back because you went on with it", "session นี้ถูก archive ไว้ใน Codex เอากลับมาแล้วเพราะคุณสั่งต่อ")))]
            }
            Some(Sent::Anew(items)) => {
                if let Some(e) = failed { return vec![Change::Done(Some(e))]; }
                let t = text(&m["result"]["thread"]["id"]);
                if items.is_empty() { self.thread = Some(t.clone()); self.go(say); } else { self.ask(say, Sent::Carried(t.clone()), "thread/inject_items", &json!({ "threadId": t, "items": items })); }
                vec![Change::Native(t)]
            }
            Some(Sent::Carried(t)) => {
                self.thread = Some(t);
                self.go(say);
                failed.map(|e| Change::Item(Item::note(&new_id(), &say!("The earlier conversation could not be brought along, so Codex does not remember what came before: {e}", "พาบทสนทนาเดิมมาไม่ได้ Codex จึงจำเรื่องก่อนหน้านี้ไม่ได้: {e}")))).into_iter().collect()
            }
            Some(Sent::Name) => {
                // One that was called off, because the person went on or gave a name, is of no use any more.
                if self.naming.take_if(|n| *n == id).is_none() { return vec![]; }
                let mut c = vec![];
                if let Some(t) = m["result"]["text"].as_str().map(|t| crate::proc::headline(t.trim().trim_matches(['"', '“', '”', '`', '*', '.']), 80)).filter(|t| !t.is_empty()) {
                    self.name(&t, say);
                    c.push(Change::Title(t));
                }
                let t = self.ended.clone();
                self.wonder(&t, say);
                c
            }
            Some(Sent::Guess) => { self.guessing = None; m["result"]["text"].as_str().map(|t| Change::Suggest(t.into())).into_iter().collect() }
            Some(Sent::Turn) => match failed {
                Some(e) => { self.turn = None; vec![Change::Done(Some(e))] }
                None => { if let (Some(t), Some(id)) = (&mut self.turn, m["result"]["turn"]["id"].as_str()) { *t = id.into(); } vec![] }
            },
            // The turn was over before the message reached it.
            Some(Sent::Steer(t)) => { if failed.is_some() { self.queue.push_back(t); self.go(say); } vec![] }
            _ => vec![],
        }
    }
    /// The session went on, so what still runs is no longer waited for.
    fn left_running(&mut self) -> Vec<Change> { self.open_commands.values_mut().filter(|j| !j.can_stop).map(|j| { j.can_stop = true; Change::Job(j.clone()) }).collect() }
    /// Keeps track of commands and of the subagents this session starts.
    fn beside(&mut self, i: &Value, ended: bool) -> Vec<Change> {
        let id = text(&i["id"]);
        match i["type"].as_str().unwrap_or_default() {
            "commandExecution" if !ended => {
                let c = unwrap_shell(&text(&i["command"]));
                self.open_commands.insert(id.clone(), Job::new(&id, JobKind::Command, &c, &c)); // may be stopped once it is a job
                if let Some(p) = i["processId"].as_str() { self.processes.insert(id, p.into()); }
                vec![]
            }
            "commandExecution" => {
                self.processes.remove(&id);
                let Some(mut j) = self.open_commands.remove(&id).filter(|j| j.can_stop) else { return vec![] };
                j.end(if i["status"] == "completed" { JobState::Done } else if self.stopping.remove(&id) { JobState::Stopped } else { JobState::Failed });
                vec![Change::Printed(id, String::new()), Change::Job(j)]
            }
            "collabAgentToolCall" if ended => i["receiverThreadIds"].as_array().into_iter().flatten().filter_map(Value::as_str).filter_map(|t| {
                if i["tool"] == "closeAgent" { let j = self.agents.get_mut(t)?; if j.running() { j.end(JobState::Stopped); return Some(Change::Job(j.clone())); } return None; }
                if i["tool"] != "spawnAgent" { return None; }
                let p = text(&i["prompt"]);
                let j = self.agents.entry(t.into()).or_insert_with(|| subagent(t));
                (j.name, j.about) = (crate::proc::headline(&p, 160), crate::proc::clip(&p, 4000));
                Some(Change::Job(j.clone()))
            }).collect(),
            "agentMessage" | "reasoning" => self.left_running(),
            _ => vec![],
        }
    }
    /// What a subagent does is told in the same stream, under its own thread. None of it is said in this conversation.
    fn elsewhere(&mut self, thread: &str, method: &str, p: &Value) -> Vec<Change> {
        if method == "turn/started" { self.turns.insert(thread.into(), text(&p["turn"]["id"])); }
        // Its first words can come before the call that started it has ended.
        let j = self.agents.entry(thread.into()).or_insert_with(|| subagent(thread));
        let i = &p["item"];
        match (method, i["type"].as_str().unwrap_or_default()) {
            ("turn/started", _) => { j.state = JobState::Running; j.ended_at = None; }
            ("turn/completed", _) => { self.turns.remove(thread); j.end(match p["turn"]["status"].as_str() { Some("failed") => JobState::Failed, Some("interrupted") => JobState::Stopped, _ => JobState::Done }); }
            ("item/started", "commandExecution") => j.step(crate::proc::headline(&unwrap_shell(&text(&i["command"])), 160)),
            ("item/started", "mcpToolCall") => j.step(format!("{} {}", text(&i["server"]), text(&i["tool"]))),
            ("item/completed", "fileChange") => j.step(say!("Edit {}", "แก้ {}", paths(i, &self.folder))),
            ("item/completed", "agentMessage") => j.result = crate::proc::clip(&text(&i["text"]), 12_000),
            ("thread/tokenUsage/updated", _) => j.tokens = p["tokenUsage"]["total"]["totalTokens"].as_u64().unwrap_or(j.tokens),
            _ => return vec![],
        }
        vec![Change::Job(j.clone())]
    }
    fn item(&mut self, i: &Value, ended: bool) -> Vec<Change> {
        let id = text(&i["id"]);
        let step = |tool: &str, title: String, detail: String| Item { detail, ..Item::step(&id, tool, &title) };
        let begun = match i["type"].as_str().unwrap_or_default() {
            "enteredReviewMode" if !ended => { self.reviewing = true; return vec![Change::Item(Item::note(&id, tr("Reviewing the changes", "กำลังรีวิวสิ่งที่แก้")))]; }
            "exitedReviewMode" if ended => { self.reviewing = false; return vec![]; }
            // The reviewer's instructions and its raw findings. The review itself comes once it is over.
            "userMessage" | "agentMessage" if self.reviewing => return vec![],
            "userMessage" => {
                let t = i["content"].as_array().into_iter().flatten().filter_map(|c| c["text"].as_str()).collect::<Vec<_>>().join("\n");
                return if !ended || self.said.contains(&t) || t.trim().is_empty() { vec![] } else { vec![Change::Item(Item { id, ..Item::user(&t) })] };
            }
            "agentMessage" => { let t = text(&i["text"]); return if ended && !t.trim().is_empty() { vec![Change::Item(Item::text(&id, &t))] } else { vec![] }; }
            "commandExecution" => step("command", unwrap_shell(&text(&i["command"])), String::new()),
            "fileChange" => step("edit", paths(i, &self.folder), diffs(i)),
            "mcpToolCall" if i["server"] == "interline" && i["tool"] == "ask" => step("ask", text(&i["arguments"]["task"]), text(&i["arguments"]["agent"])),
            "mcpToolCall" => step("tool", format!("{} {}", text(&i["server"]), text(&i["tool"])), super::history::arguments(&i["arguments"])),
            "imageGeneration" => Item { media: i["savedPath"].as_str().map(String::from).into_iter().collect(), ..step("image", text(&i["revisedPrompt"]), String::new()) },
            "imageView" => { let p = text(&i["path"]); Item { media: vec![p.clone()], ..step("read", p, String::new()) } }
            "webSearch" => step("tool", say!("Searching the web for {}", "ค้นเว็บ {}", text(&i["query"])), String::new()),
            "contextCompaction" if ended => return vec![Change::Item(Item::note(&id, tr("The earlier conversation was shortened to make room for more work", "ย่อบทสนทนาก่อนหน้าแล้ว เพื่อให้มีที่ทำงานต่อ")))],
            _ => return vec![],
        };
        if !ended { return vec![Change::Item(begun)]; }
        let out = i["aggregatedOutput"].as_str().map(String::from).or_else(|| i["error"]["message"].as_str().map(String::from))
            .unwrap_or_else(|| i["result"]["content"].as_array().into_iter().flatten().filter_map(|c| c["text"].as_str()).collect::<Vec<_>>().join("\n"));
        let ok = !matches!(i["status"].as_str(), Some("failed" | "declined")) && i["exitCode"].as_i64().unwrap_or(0) == 0;
        // Its first line may have been missed, when it was over at once.
        let media = [&i["result"]["content"], &i["contentItems"]].into_iter().flat_map(crate::files::pictures).collect::<Vec<_>>();
        let begun = if media.is_empty() { begun } else { Item { media, ..begun } };
        vec![Change::Item(begun), Change::Ended(id, out, ok)]
    }
    fn asked(&mut self, m: &Value, say: &Say) -> Vec<Change> {
        let (method, p) = (text(&m["method"]), &m["params"]);
        let id = m["id"].to_string();
        let mut q = Pending { id: id.clone(), kind: PendingKind::Tool, title: String::new(), detail: String::new(), why: text(&p["reason"]), always: None, rule: None, questions: vec![] };
        if p["threadId"].as_str().is_some_and(|t| Some(t) != self.thread.as_deref()) { q.why = say!("A sub-agent asks {}", "sub-agent ขอ {}", q.why).trim().into(); }
        match method.as_str() {
            "item/commandExecution/requestApproval" => { q.kind = PendingKind::Command; q.title = unwrap_shell(&text(&p["command"])); q.rule = super::run_rule(&q.title); q.always = Some(tr("commands like this one", "คำสั่งแบบเดียวกัน").into()); }
            "item/fileChange/requestApproval" => { q.kind = PendingKind::Edit; q.title = tr("files", "แก้ไฟล์").into(); q.detail = p["itemId"].as_str().and_then(|i| self.asked.get(i)).map(|(_, _, d)| text(d)).unwrap_or_default(); q.always = Some(tr("these files", "ไฟล์ชุดนี้").into()); }
            "item/permissions/requestApproval" => { q.title = tr("more access", "ขอสิทธิ์เพิ่ม").into(); q.detail = super::history::arguments(&p["permissions"]); }
            "item/tool/requestUserInput" => {
                q.kind = PendingKind::Question;
                q.questions = p["questions"].as_array().into_iter().flatten().map(|x| Question { id: text(&x["id"]), head: text(&x["header"]), text: text(&x["question"]), many: false, secret: x["isSecret"] == true, options: x["options"].as_array().into_iter().flatten().map(|o| Choice { label: text(&o["label"]), about: text(&o["description"]), preview: String::new() }).collect() }).collect();
            }
            "mcpServer/elicitation/request" if p["mode"] != "url" && p["requestedSchema"]["properties"].as_object().is_none_or(serde_json::Map::is_empty) => { q.title = text(&p["serverName"]); q.rule = (!q.title.is_empty()).then(|| format!("mcp__{}", q.title)); q.why = text(&p["message"]); }
            _ => { say.send(&json!({ "id": m["id"], "error": { "code": -32601, "message": "Interline cannot answer this kind of request." } })); return vec![]; }
        }
        self.asked.insert(id, (m["id"].clone(), method, p.clone()));
        vec![Change::Ask(q)]
    }
}
impl Driver for Codex {
    fn begin(&mut self, say: &Say) {
        self.ask(say, Sent::Init, "initialize", &json!({ "clientInfo": { "name": "interline", "title": "Interline", "version": env!("CARGO_PKG_VERSION") }, "capabilities": { "experimentalApi": true, "requestAttestation": false } }));
    }
    fn send(&mut self, t: &str, say: &Say) {
        match (&self.thread, &self.turn) {
            (Some(th), Some(tu)) if !tu.is_empty() && command(t).is_none() => { let p = json!({ "threadId": th, "expectedTurnId": tu, "input": input(t) }); self.said.insert(t.into()); self.ask(say, Sent::Steer(t.into()), "turn/steer", &p); }
            _ => { self.queue.push_back(t.into()); self.go(say); }
        }
    }
    fn stop(&mut self, say: &Say) {
        if let (Some(th), Some(tu)) = (&self.thread, &self.turn) { let p = json!({ "threadId": th, "turnId": tu }); self.ask(say, Sent::Other, "turn/interrupt", &p); }
    }
    // These go with the next turn.
    fn mode(&mut self, m: Mode, _: &Say) { self.mode = m; }
    fn model(&mut self, m: &str, _: &Say) { self.model = Some(m.into()); }
    fn effort(&mut self, e: Option<&str>, _: &Say) { self.effort = e.map(String::from); }
    fn name(&mut self, title: &str, say: &Say) {
        (self.nameless, self.naming) = (false, None);
        if let Some(th) = self.thread.clone() { self.ask(say, Sent::Other, "thread/name/set", &json!({ "threadId": th, "name": title })); }
    }
    fn stop_job(&mut self, id: &str, say: &Say) {
        if let Some(t) = self.turns.get(id) { let p = json!({ "threadId": id, "turnId": t }); self.ask(say, Sent::Other, "turn/interrupt", &p); }
        else if let (Some(p), Some(th)) = (self.processes.get(id), &self.thread) { let p = json!({ "threadId": th, "processId": p }); self.stopping.insert(id.into()); self.ask(say, Sent::Other, "thread/backgroundTerminals/terminate", &p); }
    }
    fn answer(&mut self, a: &Answer, say: &Say) {
        let Some((id, method, p)) = self.asked.remove(&a.id) else { return };
        let r = match method.as_str() {
            "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => json!({ "decision": if !a.yes { "decline" } else if a.always { "acceptForSession" } else { "accept" } }),
            "item/permissions/requestApproval" => json!({ "permissions": if a.yes { p["permissions"].clone() } else { json!({}) }, "scope": "turn" }),
            "item/tool/requestUserInput" => json!({ "answers": a.answers.iter().map(|(k, v)| (k.clone(), json!({ "answers": v }))).collect::<serde_json::Map<_, _>>() }),
            _ => if a.yes { json!({ "action": "accept", "content": {} }) } else { json!({ "action": "decline" }) },
        };
        say.send(&json!({ "id": id, "result": r }));
        if !a.yes && !a.note.trim().is_empty() { self.send(a.note.trim(), say); }
    }
    fn line(&mut self, m: Value, say: &Say) -> Vec<Change> {
        let p = &m["params"];
        if let (Some(t), Some(method), true, Some(own)) = (p["threadId"].as_str(), m["method"].as_str(), m["id"].is_null(), &self.thread) && t != own { return self.elsewhere(t, method, p); }
        match (m["method"].as_str(), m["id"].as_u64()) {
            (Some(_), _) if !m["id"].is_null() => self.asked(&m, say),
            (Some("item/commandExecution/outputDelta"), _) => vec![Change::Printed(text(&p["itemId"]), text(&p["delta"]))],
            (None, Some(id)) => self.answered(id, &m, say),
            (Some("item/started"), _) => {
                // Kept so that a request to change files can show the change.
                if p["item"]["type"] == "fileChange" { self.asked.insert(text(&p["item"]["id"]), (Value::Null, String::new(), json!(diffs(&p["item"])))); }
                let mut c = self.beside(&p["item"], false); c.extend(self.item(&p["item"], false)); c
            }
            (Some("item/completed"), _) => { self.asked.remove(p["item"]["id"].as_str().unwrap_or("")); let mut c = self.beside(&p["item"], true); c.extend(self.item(&p["item"], true)); c }
            (Some("item/agentMessage/delta"), _) => vec![Change::Words(text(&p["delta"]))],
            (Some("serverRequest/resolved"), _) => { let id = p["requestId"].to_string(); self.asked.remove(&id); vec![Change::Unask(id)] }
            (Some("item/autoApprovalReview/completed"), _) if p["review"]["status"] != "approved" => vec![Change::Item(Item::note(&new_id(), &if p["review"]["status"] == "denied" { say!("Codex's reviewer did not allow it. {}", "ตัวตรวจของ Codex ไม่ให้ทำ {}", text(&p["review"]["rationale"])) } else { tr("Codex's reviewer did not answer, so it was not done", "ตัวตรวจของ Codex ไม่ตอบ จึงไม่ได้ทำ").into() }))],
            (Some("thread/name/updated"), _) => p["threadName"].as_str().map(|n| Change::Title(n.into())).into_iter().collect(),
            (Some("guardianWarning"), _) => vec![Change::Item(Item::note(&new_id(), &text(&p["message"])))],
            (Some("error"), _) if p["willRetry"] == true => vec![Change::Snag(format!("{} {}", text(&p["error"]["message"]), text(&p["error"]["additionalDetails"])))],
            (Some("error"), _) => { self.last_error = text(&p["error"]["message"]); vec![] }
            // Compacting does not say in its answer which turn it is.
            (Some("turn/started"), _) => { if self.turn.as_deref() == Some("") { self.turn = Some(text(&p["turn"]["id"])); } vec![] }
            (Some("account/rateLimits/updated"), _) => {
                // The last of the windows that are used up is the one to wait for.
                self.full = ["primary", "secondary"].iter().map(|k| &p["rateLimits"][*k]).filter(|w| w["usedPercent"].as_f64().is_some_and(|u| u >= 100.0)).filter_map(|w| w["resetsAt"].as_u64()).max().map(|t| t * 1000);
                vec![]
            }
            (Some("turn/completed"), _) => {
                self.reviewing = false;
                self.turn = None;
                let t = &p["turn"];
                let why = (t["status"] == "failed").then(|| [text(&t["error"]["message"]), std::mem::take(&mut self.last_error), tr("Codex stopped midway", "Codex หยุดกลางทาง").into()].into_iter().find(|s| !s.is_empty()).unwrap_or_default());
                if !self.carried && why.as_deref().is_some_and(sealed) { let mut c = self.left_running(); c.extend(self.carry_over(say)); return c; }
                let more = !self.queue.is_empty();
                self.go(say);
                let mut c = self.left_running();
                if t["error"]["codexErrorInfo"] == "usageLimitExceeded" { c.push(Change::Full(self.full.unwrap_or(0))); }
                if !more { c.push(Change::Done(why)); self.after(t.clone(), say); }
                c
            }
            _ => vec![],
        }
    }
}
/// Reasoning is locked to the account it was made on, and OpenAI turns the whole conversation away when another one sends it.
fn sealed(why: &str) -> bool { let w = why.to_lowercase(); w.contains("invalid_encrypted_content") || w.contains("encrypted content") && w.contains("could not be verified") }
/// Codex takes these as calls, not as words. Anything else that begins with a slash is just said.
fn command(t: &str) -> Option<(&'static str, Value)> {
    let (name, rest) = t.trim().split_once(char::is_whitespace).unwrap_or((t.trim(), ""));
    match (name, rest.trim()) {
        ("/compact", _) => Some(("thread/compact/start", json!({}))),
        ("/review", "") => Some(("review/start", json!({ "target": { "type": "uncommittedChanges" } }))),
        ("/review", about) => Some(("review/start", json!({ "target": { "type": "custom", "instructions": format!("Review the uncommitted changes. {about}") } }))),
        _ => None,
    }
}
fn paths(i: &Value, folder: &str) -> String {
    i["changes"].as_array().into_iter().flatten().filter_map(|c| c["path"].as_str()).map(|p| Path::new(p).strip_prefix(folder).map_or_else(|_| p.to_string(), |r| r.to_string_lossy().into_owned())).collect::<Vec<_>>().join(", ")
}
fn diffs(i: &Value) -> String { i["changes"].as_array().into_iter().flatten().filter_map(|c| c["diff"].as_str()).collect::<Vec<_>>().join("\n") }
