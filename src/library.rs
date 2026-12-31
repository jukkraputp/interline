//! Reads and writes the person's own files: pipelines, roles, rules and projects.
use crate::lang::tr;
use crate::say;
use crate::error::{user, user_as};
use crate::paths::{at, write_atomic};
use crate::types::*;
use anyhow::Result;
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

fn id_ok(id: &str) -> bool {
    (1..=41).contains(&id.len()) && !id.starts_with('-') && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}
pub fn check_id(id: &str) -> Result<&str> {
    if id_ok(id) { Ok(id) } else { Err(user(say!("The file name \"{id}\" can have only a-z 0-9 and -, and up to 41 characters", "ชื่อไฟล์ \"{id}\" ใช้ได้เฉพาะ a-z 0-9 และ - ยาวไม่เกิน 41 ตัว"))) }
}

fn text(v: &Value) -> String {
    match v { Value::String(s) => s.clone(), Value::Number(n) => n.to_string(), _ => String::new() }
}
fn opt(v: &Value) -> Option<String> { let s = text(v); let s = s.trim(); (!s.is_empty()).then(|| s.to_string()) }
fn list(v: &Value) -> Vec<String> { v.as_array().into_iter().flatten().map(text).filter(|s| !s.is_empty()).collect() }

fn worker(raw: &Value, place: &str) -> Result<Worker> {
    let agent = Agent::parse(&text(&raw["agent"])).ok_or_else(|| user(say!("{place}: agent has to be claude, codex, agy or assistant", "{place}: agent ต้องเป็น claude, codex, agy หรือ assistant")))?;
    Ok(Worker { agent, account: opt(&raw["account"]), model: opt(&raw["model"]), effort: opt(&raw["effort"]), role: opt(&raw["role"]) })
}
fn fail_rule(raw: &Value, place: &str) -> Result<Option<FailRule>> {
    let r = &raw["onFail"];
    if r.is_null() { return Ok(None); }
    let goto = opt(&r["goto"]).ok_or_else(|| user(say!("{place}: onFail needs a goto", "{place}: onFail ต้องบอก goto")))?;
    let max = if r["max"].is_null() { Some(3) } else { r["max"].as_u64() };
    match max { Some(m @ 1..=10) => Ok(Some(FailRule { goto, max: m as u32 })), _ => Err(user(say!("{place}: onFail.max has to be a number from 1 to 10", "{place}: onFail.max ต้องเป็นเลข 1 ถึง 10"))) }
}

pub fn parse_pipeline(id: &str, source_text: &str, source: Source) -> Result<Pipeline> {
    let doc: Value = serde_yaml_ng::from_str(source_text).map_err(|e| user(say!("The YAML is not written correctly: {e}", "YAML ผิดรูปแบบ: {e}")))?;
    let raw = doc["steps"].as_array().filter(|a| !a.is_empty()).ok_or_else(|| user(tr("A pipeline needs at least 1 step", "pipeline ต้องมีอย่างน้อย 1 step")))?;
    let mut steps = Vec::with_capacity(raw.len());
    for (i, s) in raw.iter().enumerate() {
        let sid = text(&s["id"]);
        let place = if sid.is_empty() { format!("step {}", i + 1) } else { format!("step {} ({sid})", i + 1) };
        if !id_ok(&sid) || sid == "diff" || sid == "setup" { return Err(user(say!("{place}: an id can have only a-z 0-9 and -, and cannot be diff or setup", "{place}: id ใช้ได้เฉพาะ a-z 0-9 และ - และห้ามชื่อ diff หรือ setup"))); }
        let title = opt(&s["title"]).unwrap_or_else(|| sid.clone());
        let (prompt, inputs, on_fail) = (text(&s["prompt"]), list(&s["inputs"]), fail_rule(s, &place)?);
        steps.push(match s["kind"].as_str() {
            Some("agent") => {
                let access = match &s["access"] { Value::Null => None, Value::String(a) if a == "read" => Some(Access::Read), Value::String(a) if a == "write" => Some(Access::Write), _ => return Err(user(say!("{place}: access has to be read or write", "{place}: access ต้องเป็น read หรือ write"))) };
                let output = match &s["output"] { Value::Null => None, Value::String(o) if o == "text" => Some(OutputKind::Text), Value::String(o) if o == "verdict" => Some(OutputKind::Verdict), _ => return Err(user(say!("{place}: output has to be text or verdict", "{place}: output ต้องเป็น text หรือ verdict"))) };
                let w = worker(s, &place)?;
                if w.agent == Agent::Assistant && access == Some(Access::Write) { return Err(user(say!("{place}: an API assistant only answers, so its access cannot be write", "{place}: ผู้ช่วยแบบ API ตอบได้อย่างเดียว ตั้ง access เป็น write ไม่ได้"))); }
                Step::Agent(AgentStep { id: sid, title, worker: w, prompt, inputs, access, output, on_fail })
            }
            Some("race") => {
                let workers = s["workers"].as_array().into_iter().flatten().enumerate().map(|(n, w)| worker(w, &say!("{place} worker {}", "{place} คนที่ {}", n + 1))).collect::<Result<Vec<_>>>()?;
                if workers.iter().any(|w| w.agent == Agent::Assistant) { return Err(user(say!("{place}: an API assistant cannot change files, so it cannot take part in a race", "{place}: ผู้ช่วยแบบ API แก้ไฟล์ไม่ได้ เลยแข่งไม่ได้"))); }
                if !(2..=4).contains(&workers.len()) { return Err(user(say!("{place}: a race has 2 to 4 workers", "{place}: แข่งได้ 2 ถึง 4 ตัว"))); }
                Step::Race(RaceStep { id: sid, title, prompt, inputs, workers })
            }
            Some("shell") => {
                let run = opt(&s["run"]).ok_or_else(|| user(say!("{place}: run needs a command", "{place}: ต้องมีคำสั่งใน run")))?;
                Step::Shell(ShellStep { id: sid, title, run, on_fail })
            }
            Some("approve") => Step::Approve(ApproveStep { id: sid, title, on_reject: opt(&s["onReject"]) }),
            _ => return Err(user(say!("{place}: kind has to be agent, race, shell or approve", "{place}: kind ต้องเป็น agent, race, shell หรือ approve"))),
        });
    }
    match &steps[0] {
        Step::Agent(s) if s.worker.agent == Agent::Assistant => return Err(user(say!("{}: the first step is the orchestrator, which an API assistant cannot be", "{}: step แรกเป็น orchestrator ใช้ผู้ช่วยแบบ API ไม่ได้", s.id))),
        Step::Agent(s) if s.output != Some(OutputKind::Verdict) => {}
        Step::Agent(s) => return Err(user(say!("{}: the first step is the orchestrator, so its output cannot be verdict", "{}: step แรกเป็น orchestrator จึงให้ output เป็น verdict ไม่ได้", s.id))),
        _ => return Err(user(tr("The first step has to be of kind: agent, because it is the orchestrator of the whole run", "step แรกต้องเป็น kind: agent เพราะจะเป็น orchestrator ของทั้ง run"))),
    }
    for (i, s) in steps.iter().enumerate() {
        if steps[..i].iter().any(|t| t.id() == s.id()) { return Err(user(say!("Two steps have the same id: {}", "มี step ที่ id ซ้ำกัน: {}", s.id()))); }
        let earlier = |target: &str, what: &str| if steps[..i].iter().any(|t| t.id() == target) { Ok(()) } else { Err(user(say!("{}: {what} has to point to an earlier step. There is no \"{target}\"", "{}: {what} ต้องชี้ไป step ก่อนหน้า ไม่พบ \"{target}\"", s.id()))) };
        if let Step::Agent(AgentStep { inputs, .. }) | Step::Race(RaceStep { inputs, .. }) = s {
            for n in inputs.iter().filter(|n| *n != "diff") { earlier(n, "inputs")?; }
        }
        if let Some(r) = s.on_fail() { earlier(&r.goto, "onFail.goto")?; }
        if let Step::Approve(ApproveStep { on_reject: Some(t), .. }) = s { earlier(t, "onReject")?; }
    }
    Ok(Pipeline { id: id.into(), name: opt(&doc["name"]).unwrap_or_else(|| id.into()), description: text(&doc["description"]), manual: doc["manual"] == true, steps, source })
}

pub fn parse_role(id: &str, source_text: &str, source: Source) -> Result<Role> {
    let norm = source_text.replace("\r\n", "\n");
    let (head, body) = match norm.strip_prefix("---\n").and_then(|r| r.split_once("\n---")) {
        Some((h, b)) => (serde_yaml_ng::from_str::<Value>(h).map_err(|e| user(say!("The top of the role is not written correctly: {e}", "ส่วนหัวของบทบาทผิดรูปแบบ: {e}")))?, b),
        None => (Value::Null, norm.as_str()),
    };
    Ok(Role {
        id: id.into(), source, name: opt(&head["name"]).unwrap_or_else(|| id.into()), description: text(&head["description"]),
        access: if head["access"] == "write" { Access::Write } else { Access::Read },
        output: if head["output"] == "verdict" { OutputKind::Verdict } else { OutputKind::Text },
        body: body.trim().into(),
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind { Pipelines, Roles }
impl Kind {
    fn dir(self) -> &'static str { match self { Kind::Pipelines => "pipelines", Kind::Roles => "roles" } }
    fn ext(self) -> &'static str { match self { Kind::Pipelines => "yaml", Kind::Roles => "md" } }
    fn file(self, id: &str) -> Result<PathBuf> { Ok(at(self.dir()).join(format!("{}.{}", check_id(id)?, self.ext()))) }
}

#[derive(Debug, Serialize)]
pub struct Broken { kind: Kind, id: String, source: Source, error: String }
#[derive(Debug, Default, Serialize)]
pub struct Library { pub pipelines: Vec<Pipeline>, pub roles: Vec<Role>, pub broken: Vec<Broken> }

/// Everything usable for a project. A project file wins over a personal file with the same id.
pub fn load(project: Option<&Path>) -> Library {
    let mut lib = Library::default();
    lib.pipelines = load_kind(Kind::Pipelines, project, parse_pipeline, &mut lib.broken);
    lib.roles = load_kind(Kind::Roles, project, parse_role, &mut lib.broken);
    lib
}
fn load_kind<T>(kind: Kind, project: Option<&Path>, parse: fn(&str, &str, Source) -> Result<T>, broken: &mut Vec<Broken>) -> Vec<T> {
    let mut out = BTreeMap::new();
    let dirs = [Some((at(kind.dir()), Source::Personal)), project.map(|p| (p.join(".interline").join(kind.dir()), Source::Project))];
    for (dir, source) in dirs.into_iter().flatten() {
        for f in fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()) {
            let Some(id) = f.file_stem().and_then(|s| s.to_str()).filter(|s| id_ok(s) && f.extension().is_some_and(|e| e == kind.ext())) else { continue };
            match fs::read_to_string(&f).map_err(Into::into).and_then(|t| parse(id, &t, source)) {
                Ok(v) => { out.insert(id.to_string(), v); }
                Err(e) => broken.push(Broken { kind, id: id.into(), source, error: e.to_string() }),
            }
        }
    }
    out.into_values().collect()
}
pub fn read_source(kind: Kind, id: &str) -> Result<String> { fs::read_to_string(kind.file(id)?).map_err(|_| user_as(404, tr("This file was not found", "ไม่พบไฟล์นี้"))) }
pub fn save_source(kind: Kind, id: &str, body: &str) -> Result<()> {
    let file = kind.file(id)?;
    match kind { Kind::Pipelines => { parse_pipeline(id, body, Source::Personal)?; } Kind::Roles => { parse_role(id, body, Source::Personal)?; } }
    fs::create_dir_all(at(kind.dir()))?;
    write_atomic(&file, body)
}
pub fn remove_source(kind: Kind, id: &str) -> Result<()> {
    match fs::remove_file(kind.file(id)?) { Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()), _ => Ok(()) }
}

fn without_comments(s: &str) -> String {
    let mut out = String::new();
    let mut rest = s;
    while let Some((before, after)) = rest.split_once("<!--") { out += before; rest = after.split_once("-->").map_or("", |x| x.1); }
    out + rest
}
pub fn load_rules(project: &Path) -> String {
    [at("rules.md"), project.join(".interline/rules.md")].iter().filter_map(|f| fs::read_to_string(f).ok())
        .map(|t| without_comments(&t).trim().to_string()).filter(|t| !t.is_empty()).collect::<Vec<_>>().join("\n\n")
}

pub fn load_projects() -> Vec<Project> {
    let all: Vec<Project> = fs::read_to_string(at("projects.yaml")).ok().and_then(|t| serde_yaml_ng::from_str(&t).ok()).unwrap_or_default();
    all.into_iter().map(|mut p| { p.name = base_name(&p.path); p }).collect()
}
pub fn base_name(path: &str) -> String { Path::new(path).file_name().map_or_else(|| path.into(), |n| n.to_string_lossy().into_owned()) }
pub fn save_project(p: Project) -> Result<()> {
    let mut all = vec![p];
    all.extend(load_projects().into_iter().filter(|x| x.path != all[0].path).collect::<Vec<_>>());
    write_atomic(&at("projects.yaml"), &serde_yaml_ng::to_string(&all)?)
}
pub fn remove_project(path: &str) -> Result<()> {
    write_atomic(&at("projects.yaml"), &serde_yaml_ng::to_string(&load_projects().into_iter().filter(|x| x.path != path).collect::<Vec<_>>())?)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn bad(y: &str, want: &str) {
        let e = parse_pipeline("x", y, Source::Personal).unwrap_err().to_string();
        assert!(e.contains(want), "{e}");
    }
    #[test]
    fn pipelines_are_checked_before_use() {
        bad("steps: []", "at least 1");
        bad("steps: [{id: a, kind: shell, run: ls}]", "orchestrator");
        bad("steps: [{id: a, kind: agent, agent: gemini}]", "claude, codex, agy or assistant");
        bad("steps: [{id: a, kind: agent, agent: claude, output: verdict}]", "cannot be verdict");
        bad("steps: [{id: a, kind: agent, agent: claude}, {id: b, kind: agent, agent: codex, inputs: [c]}]", "There is no \"c\"");
        bad("steps: [{id: a, kind: agent, agent: claude}, {id: b, kind: shell, run: ls, onFail: {goto: b}}]", "an earlier step");
        bad("steps: [{id: a, kind: agent, agent: claude}, {id: a, kind: approve}]", "the same id");
        bad("steps: [{id: a, kind: agent, agent: claude}, {id: b, kind: race, workers: [{agent: codex}]}]", "2 to 4");
    }
    #[test]
    fn a_pipeline_survives_storage() {
        let p = parse_pipeline("f", include_str!("../defaults/pipelines/feature.yaml"), Source::Personal).unwrap();
        let back: Pipeline = serde_json::from_str(&serde_json::to_string(&p).unwrap()).unwrap();
        assert_eq!(back.steps.len(), 5);
        assert_eq!(back.lead().worker.agent, Agent::Claude);
        assert_eq!(back.steps[4].on_fail().unwrap().goto, "code");
    }
    #[test]
    fn roles_and_comments() {
        let r = parse_role("r", include_str!("../defaults/roles/code-reviewer.md"), Source::Personal).unwrap();
        assert!(r.output == OutputKind::Verdict && r.access == Access::Read && r.body.starts_with("You review"));
        assert_eq!(without_comments("a<!-- x -->b"), "ab");
    }
}
