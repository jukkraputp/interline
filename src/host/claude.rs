//! A Claude Code session held through its streaming JSON interface.
use crate::lang::tr;
use crate::say;
use super::history::claude_message;
use super::{Answer, Change, Driver};
use crate::accounts::{bin, env_for};
use crate::agents::Say;
use crate::bridge::new_id;
use crate::proc;
use crate::types::*;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use tokio::process::Command;

struct Claude {
    /// When a quota that has just been refused comes back.
    full: Option<u64>,
    asked: HashMap<String, Value>, stopped: bool,
    /// The model it was last known to take, and those asked for since, by request.
    model: Option<String>, wanted: HashMap<String, String>,
    /// The question how hard it thinks, which is the last one asked.
    asked_effort: String,
    /// How it works now, as far as it has said, and what it was asked to change to, by request.
    mode: Mode, asked_mode: Option<(String, Mode)>, /** The rules it was given last. */ allowed: Vec<String>,
    /// Whether it still has to be given a name, what it could be called after, and the question for one that is out.
    nameless: bool, about: String, naming: Option<String>,
    /// What it does beside the conversation, the calls that began its subagents, and the commands of its latest steps.
    jobs: HashMap<String, Job>, waited: HashMap<String, Job>, calls: HashMap<String, String>, commands: std::collections::VecDeque<(String, String)>,
}

fn word(m: Mode) -> &'static str { match m { Mode::Ask => "default", Mode::Edit => "acceptEdits", Mode::Auto => "auto", Mode::Plan => "plan", /* The rest is answered from here. */ Mode::Free => "acceptEdits" } }

fn mode_of(w: &Value) -> Option<Mode> { [Mode::Ask, Mode::Edit, Mode::Auto, Mode::Plan].into_iter().find(|m| w == word(*m)) }

pub fn open(a: &Account, t: &Talk, suggest: bool) -> (Command, Box<dyn Driver>) {
    let mut c = proc::command(bin(Agent::Claude), Path::new(&t.folder), &env_for(a));
    c.args(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--permission-prompt-tool", "stdio", "--permission-mode", word(t.mode)]);
    match (&t.fork_from, &t.native) {
        (Some(n), _) => { c.args(["--resume", n, "--fork-session"]); }
        (None, Some(n)) => { c.args(["--resume", n]); }
        _ => {}
    }
    if let Some(m) = &t.model { c.args(["--model", m]); }
    if let Some(e) = &t.effort { c.args(["--effort", e]); }
    c.args(["--append-system-prompt", super::PAGE]);
    if t.plain { c.arg("--settings").arg(crate::plain::claude(a, Path::new(&t.folder)).to_string()); }
    // What the person attaches can be read without asking them for it.
    c.arg("--add-dir").arg(crate::paths::at(crate::files::ATTACHED));
    c.args(["--prompt-suggestions", if suggest { "true" } else { "false" }]);
    (c, Box::new(Claude { full: None, asked: HashMap::new(), stopped: false, model: t.model.clone(), wanted: HashMap::new(), asked_effort: String::new(), mode: t.mode, asked_mode: None, allowed: vec![], nameless: t.naming == Some(Naming::Open), about: String::new(), naming: None, jobs: HashMap::new(), waited: HashMap::new(), calls: HashMap::new(), commands: Default::default() }))
}
impl Claude {
    /// Claude Code finds the name itself, and keeps it for its own list as well.
    fn find_name(&mut self, say: &Say) {
        if self.naming.is_some() || self.about.is_empty() { return; }
        self.naming = Some(control(say, &json!({ "subtype": "generate_session_title", "description": crate::proc::clip(&self.about, 4000), "persist": true })));
    }
    /// It is asked and not assumed: the environment, or a rule for the whole company, can have the last word.
    fn ask_effort(&mut self, say: &Say) { self.asked_effort = control(say, &json!({ "subtype": "get_settings" })); }
    /// What it says about its subagents and the commands it left running.
    fn job(&mut self, m: &Value) -> Vec<Change> {
        let (id, text) = (m["task_id"].as_str().unwrap_or_default().to_string(), |v: &Value| v.as_str().unwrap_or_default().to_string());
        match m["subtype"].as_str().unwrap_or_default() {
            "task_started" => {
                let kind = match m["task_type"].as_str() { Some("local_bash") => JobKind::Command, Some("local_agent") => JobKind::Agent, _ => JobKind::Other };
                let call = text(&m["tool_use_id"]);
                let about = if m["prompt"].is_string() { text(&m["prompt"]) } else { self.commands.iter().find(|(i, _)| *i == call).map(|(_, c)| c.clone()).unwrap_or_default() };
                let mut j = Job::new(&id, kind, &text(&m["description"]), &about);
                j.who = m["subagent_type"].as_str().map(String::from);
                j.can_stop = true;
                // A command that the session or a subagent waits for is a step of theirs, and shown as one.
                if kind == JobKind::Command && m["is_backgrounded"] != true { self.waited.insert(id, j); return vec![]; }
                if kind == JobKind::Agent { self.calls.insert(call, id.clone()); }
                self.jobs.insert(id, j.clone());
                vec![Change::Job(j)]
            }
            // One that was waited for at first may go on by itself after all.
            "background_tasks_changed" => m["tasks"].as_array().into_iter().flatten().filter_map(|t| { let j = self.waited.remove(t["task_id"].as_str()?)?; self.jobs.insert(j.id.clone(), j.clone()); Some(Change::Job(j)) }).collect(),
            "task_progress" => { let Some(j) = self.jobs.get_mut(&id) else { return vec![] }; j.doing = m["description"].as_str().map(|d| crate::proc::headline(d, 160)); j.tokens = m["usage"]["total_tokens"].as_u64().unwrap_or(j.tokens); vec![Change::Job(j.clone())] }
            "task_updated" | "task_notification" => {
                let over = m["subtype"] == "task_notification";
                if over { self.waited.remove(&id); }
                let Some(j) = self.jobs.get_mut(&id) else { return vec![] };
                match m["patch"]["status"].as_str().or(m["status"].as_str()) { Some("completed") => j.end(JobState::Done), Some("failed") => j.end(JobState::Failed), Some("killed" | "stopped") => j.end(JobState::Stopped), _ => {} }
                if let Some(f) = m["output_file"].as_str().filter(|f| !f.is_empty()) && j.kind == JobKind::Command { j.log = Some(f.into()); }
                if j.kind == JobKind::Agent && let Some(s) = m["summary"].as_str() { j.result = crate::proc::clip(s, 12_000); }
                j.tokens = m["usage"]["total_tokens"].as_u64().unwrap_or(j.tokens);
                let j = j.clone();
                if over { self.jobs.remove(&id); self.calls.retain(|_, x| *x != id); }
                vec![Change::Job(j)]
            }
            _ => vec![],
        }
    }
    /// Remembers commands, finds where a job writes what it prints, and follows what a subagent does.
    fn follow(&mut self, m: &Value) -> Vec<Change> {
        let mut out = vec![];
        let of = m["parent_tool_use_id"].as_str();
        for c in m["message"]["content"].as_array().into_iter().flatten() {
            if c["type"] == "tool_use" {
                if let (Some(id), Some(cmd)) = (c["id"].as_str(), c["input"]["command"].as_str()) { if self.commands.len() >= 50 { self.commands.pop_front(); } self.commands.push_back((id.into(), cmd.into())); }
                if let Some(j) = of.and_then(|o| self.calls.get(o)).and_then(|i| self.jobs.get_mut(i)) { j.step(crate::sessions::act(c["name"].as_str().unwrap_or_default(), &c["input"])); out.push(Change::Job(j.clone())); }
            }
            if of.is_none() && c["type"] == "tool_result" && let Some((id, file)) = written_to(&c["content"]) && let Some(j) = self.jobs.get_mut(&id) { j.log = Some(file.into()); out.push(Change::Job(j.clone())); }
        }
        out
    }
    /// Takes note of the mode it says it is in. Auto is not for every account, model and setting, and then
    /// Claude Code asks instead without a word about it.
    fn works_in(&mut self, w: &Value) -> Vec<Change> {
        let Some(m) = mode_of(w).map(|m| if m == Mode::Edit && self.mode == Mode::Free { Mode::Free } else { m }) else { return vec![] };
        // An answer to a change that is still on its way says more than this does.
        if m == self.mode || self.asked_mode.is_some() { return if self.asked_mode.is_some() { vec![] } else { vec![Change::Mode(m)] }; }
        let from = std::mem::replace(&mut self.mode, m);
        if from == Mode::Auto && m == Mode::Ask { vec![Change::Refused(m, tr("Claude Code does not offer auto to this account, model or setting", "Claude Code ไม่เปิด auto ให้บัญชี โมเดล หรือการตั้งค่านี้").into())] } else { vec![Change::Mode(m)] }
    }
}
fn control(say: &Say, request: &Value) -> String {
    let id = new_id();
    say.send(&json!({ "type": "control_request", "request_id": id, "request": request }));
    id
}

impl Driver for Claude {
    fn begin(&mut self, say: &Say) { self.ask_effort(say); }
    fn send(&mut self, text: &str, say: &Say) {
        let seen = crate::files::pictures_in(text);
        let content = if seen.is_empty() { json!(text) } else { json!(std::iter::once(json!({ "type": "text", "text": text })).chain(seen.iter().map(|(_, kind, b)| json!({ "type": "image", "source": { "type": "base64", "media_type": kind, "data": crate::files::encode(b) } }))).collect::<Vec<_>>()) };
        say.send(&json!({ "type": "user", "message": { "role": "user", "content": content }, "parent_tool_use_id": null, "session_id": "" }));
        // A command says nothing about what the session is for.
        if !text.starts_with('/') { self.about = super::letters::unwrap(text).map_or_else(|| text.into(), |(_, t)| t); self.about = crate::files::apart(&self.about).0; }
        if self.nameless { self.find_name(say); }
    }
    fn name(&mut self, title: &str, say: &Say) {
        (self.nameless, self.naming) = (false, None);
        control(say, &json!({ "subtype": "rename_session", "title": title }));
    }
    fn stop(&mut self, say: &Say) { self.stopped = true; control(say, &json!({ "subtype": "interrupt" })); }
    fn mode(&mut self, m: Mode, say: &Say) { self.asked_mode = Some((control(say, &json!({ "subtype": "set_permission_mode", "mode": word(m) })), m)); }
    fn model(&mut self, m: &str, say: &Say) { let id = control(say, &json!({ "subtype": "set_model", "model": m })); self.wanted.insert(id, m.into()); self.ask_effort(say); }
    fn effort(&mut self, e: Option<&str>, say: &Say) { control(say, &json!({ "subtype": "apply_flag_settings", "settings": { "effortLevel": e } })); self.ask_effort(say); }
    fn allow(&mut self, rules: &[String], say: &Say) {
        let now = crate::allowed::for_claude(rules);
        if now == self.allowed { return; }
        control(say, &json!({ "subtype": "apply_flag_settings", "settings": { "permissions": { "allow": now } } }));
        self.allowed = now;
    }
    fn stop_job(&mut self, id: &str, say: &Say) { control(say, &json!({ "subtype": "stop_task", "task_id": id })); }
    fn answer(&mut self, a: &Answer, say: &Say) {
        let Some(r) = self.asked.remove(&a.id) else { return };
        let mut input = r["input"].clone();
        let response = if !a.yes {
            json!({ "behavior": "deny", "message": if a.note.trim().is_empty() { "The person said no to this. Stop and ask them what to do instead." } else { a.note.trim() } })
        } else {
            if r["tool_name"] == "AskUserQuestion" { input["answers"] = a.answers.iter().map(|(q, v)| (q.clone(), json!(v.join(", ")))).collect::<serde_json::Map<_, _>>().into(); }
            let mut more: Vec<Value> = vec![];
            // Only for as long as this session lasts. Claude Code would also offer to write it to the project's settings.
            if a.always { more.extend(r["permission_suggestions"].as_array().into_iter().flatten().filter(|s| s["type"] == "addRules").cloned().map(|mut s| { s["destination"] = json!("session"); s })); }
            if let Some(m) = a.mode { self.mode = m; more.push(json!({ "type": "setMode", "mode": word(m), "destination": "session" })); }
            let mut ok = json!({ "behavior": "allow", "updatedInput": input });
            if !more.is_empty() { ok["updatedPermissions"] = json!(more); }
            ok
        };
        say.send(&json!({ "type": "control_response", "response": { "subtype": "success", "request_id": a.id, "response": response } }));
    }
    fn line(&mut self, m: Value, _: &Say) -> Vec<Change> {
        let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
        // What a subagent says to itself is its own affair. Its task shows as one step.
        let inner = !m["parent_tool_use_id"].is_null();
        match m["type"].as_str().unwrap_or_default() {
            "system" => match m["subtype"].as_str().unwrap_or_default() {
                "init" => { let mut c = vec![Change::Native(text(&m["session_id"])), Change::Using(text(&m["model"]))]; c.extend(self.works_in(&m["permissionMode"])); c }
                "task_started" | "task_progress" | "task_updated" | "task_notification" | "background_tasks_changed" => self.job(&m),
                "compact_boundary" => vec![Change::Item(Item::note(&new_id(), tr("The earlier conversation was shortened to make room for more work", "ย่อบทสนทนาก่อนหน้าแล้ว เพื่อให้มีที่ทำงานต่อ")))],
                "session_title_changed" => vec![Change::Title(text(&m["title"]))],
                "api_retry" => vec![Change::Snag(format!("{} {} ({}/{})", text(&m["error"]), m["error_status"].as_u64().map_or(String::new(), |s| s.to_string()), m["attempt"], m["max_retries"]))],
                "status" => self.works_in(&m["permissionMode"]),
                // Such as that nothing can check what it does here, so it will be told no instead.
                "informational" if self.mode == Mode::Auto => vec![Change::Item(Item::note(&new_id(), &text(&m["content"])))],
                _ => vec![],
            },
            "stream_event" if !inner && m["event"]["delta"]["type"] == "text_delta" => vec![Change::Words(text(&m["event"]["delta"]["text"]))],
            "assistant" | "user" => { let mut c = if inner { vec![] } else { claude_message(&m, false) }; c.extend(self.follow(&m)); c }
            "control_request" if m["request"]["subtype"] == "can_use_tool" => {
                let (id, r) = (text(&m["request_id"]), m["request"].clone());
                let p = pending(&id, &r);
                self.asked.insert(id, r);
                vec![Change::Ask(p)]
            }
            "control_response" => {
                let r = &m["response"];
                if self.naming.take_if(|id| r["request_id"] == id.as_str()).is_some() {
                    let Some(t) = r["response"]["title"].as_str().filter(|t| !t.trim().is_empty()) else { return vec![] };
                    self.nameless = false;
                    return vec![Change::Title(t.into())];
                }
                if let Some((_, to)) = self.asked_mode.take_if(|(id, _)| r["request_id"] == id.as_str()) {
                    if r["subtype"] == "error" { return vec![Change::Refused(self.mode, text(&r["error"]))]; }
                    self.mode = to;
                    return vec![];
                }
                if r["request_id"] == self.asked_effort.as_str() { return if r["subtype"] == "error" { vec![] } else { vec![Change::Effort(r["response"]["applied"]["effort"].as_str().map(String::from))] }; }
                let Some(wanted) = r["request_id"].as_str().and_then(|i| self.wanted.remove(i)) else { return vec![] };
                if r["subtype"] == "error" { return vec![Change::Kept(self.model.clone(), text(&r["error"]))]; }
                self.model = Some(wanted);
                vec![]
            }
            "rate_limit_event" => { let r = &m["rate_limit_info"]; self.full = (r["status"] == "rejected").then(|| r["resetsAt"].as_u64().unwrap_or(0) * 1000); vec![] }
            "prompt_suggestion" => vec![Change::Suggest(text(&m["suggestion"]))],
            "control_cancel_request" => { let id = text(&m["request_id"]); self.asked.remove(&id); vec![Change::Unask(id)] }
            "result" => {
                self.asked.clear();
                let stopped = std::mem::take(&mut self.stopped);
                let bad = (m["is_error"] == true || m["subtype"] != "success") && !stopped;
                let mut c: Vec<Change> = self.full.take().filter(|_| bad).map(Change::Full).into_iter().collect();
                c.push(Change::Done(bad.then(|| m["result"].as_str().filter(|s| !s.is_empty()).map(String::from).unwrap_or_else(|| {
                    let e: Vec<_> = m["errors"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
                    if e.is_empty() { say!("Claude Code stopped with the status {}", "Claude Code หยุดด้วยสถานะ {}", text(&m["subtype"])) } else { e.join("\n") }
                }))));
                c
            }
            _ => vec![],
        }
    }
}
/// "Command running in background with ID: b3j8. Output is being written to: /tmp/…/b3j8.output. You will…"
fn written_to(v: &Value) -> Option<(String, String)> {
    let t = v.as_str().or_else(|| v[0]["text"].as_str())?;
    let id = t.split_once("running in background with ID: ")?.1.split(['.', ' ', '\n']).next()?;
    let rest = t.split_once("written to: ")?.1;
    let end = rest.find(&format!("{id}.output"))? + id.len() + ".output".len();
    Some((id.into(), rest[..end].into()))
}
fn pending(id: &str, r: &Value) -> Pending {
    let (name, i) = (r["tool_name"].as_str().unwrap_or("tool"), &r["input"]);
    let s = |k: &str| i[k].as_str().unwrap_or_default().to_string();
    let rules: Vec<String> = r["permission_suggestions"].as_array().into_iter().flatten().filter(|s| s["type"] == "addRules").flat_map(|s| s["rules"].as_array().cloned().unwrap_or_default()).map(|x| x["ruleContent"].as_str().or(x["toolName"].as_str()).unwrap_or_default().to_string()).collect();
    let mut p = Pending { id: id.into(), kind: PendingKind::Tool, title: name.into(), detail: String::new(), why: r["decision_reason"].as_str().or(r["description"].as_str()).unwrap_or_default().into(), always: (!rules.is_empty()).then(|| rules.join(", ")), rule: None, questions: vec![] };
    match name {
        "Bash" | "PowerShell" => { p.kind = PendingKind::Command; p.title = s("command"); p.rule = super::run_rule(&p.title); if !s("description").is_empty() { p.why = s("description"); } }
        "Edit" | "Write" | "MultiEdit" | "NotebookEdit" => {
            p.kind = PendingKind::Edit; p.title = if s("file_path").is_empty() { s("notebook_path") } else { s("file_path") };
            p.detail = super::history::change_of(name, i);
        }
        "ExitPlanMode" => { p.kind = PendingKind::Plan; p.title = tr("Plan", "แผน").into(); p.detail = s("plan"); p.always = None; }
        "AskUserQuestion" => { p.kind = PendingKind::Question; p.always = None; p.questions = i["questions"].as_array().into_iter().flatten().map(question).collect(); }
        n if n.starts_with("mcp__interline__ask") => { p.kind = PendingKind::Helper; p.title = s("agent"); p.detail = s("task"); p.why = s("session"); }
        n => { p.rule = n.starts_with("mcp__").then(|| n.into()).filter(|_| !n.starts_with("mcp__interline__")); p.title = n.strip_prefix("mcp__").map_or_else(|| n.to_string(), |x| x.replace("__", " ")); p.detail = super::history::arguments(i); }
    }
    p
}
fn question(q: &Value) -> Question {
    let t = |v: &Value| v.as_str().unwrap_or_default().to_string();
    Question { id: t(&q["question"]), head: t(&q["header"]), text: t(&q["question"]), many: q["multiSelect"] == true, secret: false, options: q["options"].as_array().into_iter().flatten().map(|o| Choice { label: t(&o["label"]), about: t(&o["description"]), preview: t(&o["preview"]) }).collect() }
}
