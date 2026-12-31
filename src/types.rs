//! Shapes shared with the web page (`web/src/types.ts`). Keep the two in step.
use crate::marks::Needs;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Agent { Claude, Codex, /** Antigravity. Sessions and helpers only: its remotes, add-ons and settings stay in its own hands. */ Agy, /** Only a model behind an API. No CLI, no tools, no sessions: it answers what it is asked. */ Assistant }
impl Agent {
    pub fn id(self) -> &'static str { match self { Agent::Claude => "claude", Agent::Codex => "codex", Agent::Agy => "agy", Agent::Assistant => "assistant" } }
    pub fn name(self) -> &'static str { match self { Agent::Claude => "Claude", Agent::Codex => "Codex", Agent::Agy => "AGY", Agent::Assistant => "Assistant" } }
    pub fn own_ways(self) -> bool { matches!(self, Agent::Agy | Agent::Assistant) }
    pub fn parse(s: &str) -> Option<Self> { match s { "claude" => Some(Agent::Claude), "codex" => Some(Agent::Codex), "agy" => Some(Agent::Agy), "assistant" => Some(Agent::Assistant), _ => None } }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Access { Read, Write }
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OutputKind { Text, Verdict }
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Source { Personal, Project }

/// One way to do a step: which engine, on which account, at what strength, in what role.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Worker {
    pub agent: Agent,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub account: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub role: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FailRule { pub goto: String, pub max: u32 }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentStep {
    pub id: String,
    pub title: String,
    #[serde(flatten)] pub worker: Worker,
    pub prompt: String,
    pub inputs: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub access: Option<Access>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub output: Option<OutputKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub on_fail: Option<FailRule>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RaceStep { pub id: String, pub title: String, pub prompt: String, pub inputs: Vec<String>, pub workers: Vec<Worker> }
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellStep {
    pub id: String,
    pub title: String,
    pub run: String,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub on_fail: Option<FailRule>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApproveStep {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub on_reject: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Step { Agent(AgentStep), Race(RaceStep), Shell(ShellStep), Approve(ApproveStep) }
impl Step {
    pub fn id(&self) -> &str { match self { Step::Agent(s) => &s.id, Step::Race(s) => &s.id, Step::Shell(s) => &s.id, Step::Approve(s) => &s.id } }
    pub fn title(&self) -> &str { match self { Step::Agent(s) => &s.title, Step::Race(s) => &s.title, Step::Shell(s) => &s.title, Step::Approve(s) => &s.title } }
    pub fn on_fail(&self) -> Option<&FailRule> { match self { Step::Agent(s) => s.on_fail.as_ref(), Step::Shell(s) => s.on_fail.as_ref(), _ => None } }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Pipeline {
    pub id: String,
    pub name: String,
    pub description: String,
    /// Only for when the person asks for it by name. A session never picks it by itself.
    #[serde(default)] pub manual: bool,
    /// The first step is always an agent step. Its session is the orchestrator for the whole run.
    pub steps: Vec<Step>,
    pub source: Source,
}
impl Pipeline {
    /// The step whose session runs the show. Parsing guarantees the first step is an agent step.
    pub fn lead(&self) -> &AgentStep { match &self.steps[0] { Step::Agent(s) => s, _ => unreachable!("checked when the pipeline was read") } }
}

#[derive(Debug, Clone, Serialize)]
pub struct Role { pub id: String, pub name: String, pub description: String, pub access: Access, pub output: OutputKind, pub body: String, pub source: Source }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
/// How an account proves who it is, which also decides who pays.
/// `Api` and `Token` come from a variable in the person's shell. For Codex only the first two exist, both as logins.
pub enum Billing { Subscription, Api, Token, /** Nobody: the model runs on a computer of the person's own. */ Local }
/// A server of the person's own that stands behind an account.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Local { pub url: String, /** What it uses when nothing else is picked. */ pub model: String, /** How much the model can take in, as it is set up in the server. */ #[serde(default)] pub context: Option<u64> }
/// A service that speaks chat completions, as DeepSeek and most others do.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Api { pub url: String, pub model: String, /** What the person wants it for. The sessions read this. */ #[serde(default)] pub about: String }
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Account {
    pub id: String,
    pub agent: Agent,
    #[serde(default)] pub label: String,
    #[serde(default = "subscription")] pub billing: Billing,
    /// None means the login this computer already uses.
    #[serde(default)] pub dir: Option<std::path::PathBuf>,
    /// The shell variable that holds the key or token. None means Claude Code's own name for it.
    #[serde(default, skip_serializing_if = "Option::is_none")] pub var: Option<String>,
    /// Only with `Billing::Local`.
    #[serde(default, skip_serializing_if = "Option::is_none")] pub local: Option<Local>,
    /// Only for `Agent::Assistant`.
    #[serde(default, skip_serializing_if = "Option::is_none")] pub api: Option<Api>,
}
fn subscription() -> Billing { Billing::Subscription }

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Project {
    pub path: String,
    #[serde(default, skip_deserializing)] pub name: String,
    #[serde(default)] pub setup: String,
    #[serde(default)] pub test: String,
    #[serde(default)] pub copy: Vec<String>,
    /// How its Claude remote opens: which account, and where new sessions work.
    #[serde(default, skip_serializing_if = "Option::is_none")] pub account: Option<String>,
    #[serde(default)] pub spawn: Spawn,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Finding { pub severity: String, pub file: String, pub line: Option<i64>, pub issue: String, pub fix: String }
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Verdict { pub pass: bool, pub summary: String, pub findings: Vec<Finding> }
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
pub struct Usage { pub input: u64, pub cached: u64, pub output: u64 }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AskStatus { Queued, Running, Done, Failed, Stopped }

/// What the person wrote on the page to a session that is open elsewhere, until that session has read it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Said { pub id: String, pub to: String, pub text: String, pub at: u64, pub got: Got, /** What it waits for here. */ pub doing: String, /** Why it never will be. */ pub lost: Option<String>, pub media: Vec<String> }
/// How far a message has got. Only what is known is said.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Got { #[default] No, /** The other CLI has it in its own line. */ Handed, /** The other session has read it. */ Yes, Unsure }
/// What is kept of a message, so that its sender can ask about it later.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Post {
    /// Written by someone in the Discord channel whose words the owner lets count like their own.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub lead: bool,
    /// What the sender asked for: into the work that runs, or after it. Without either the session's own setting decides.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steer: Option<bool>,
    /// The sender's id, and the receiver's own in its CLI.
    pub by: String,
    pub native: Option<String>,
    pub title: String,
    pub got: Got,
    /// Whether the sender still stays for the answer, and whether it has heard how this ended.
    pub waits: bool,
    pub told: bool,
    /// When the other session read it, and when its answer came back.
    #[serde(default)] pub read_at: Option<u64>,
    #[serde(default)] pub back_at: Option<u64>,
    /// The name of the person who wrote it, when that was not a session.
    #[serde(default, skip_serializing_if = "Option::is_none")] pub who: Option<String>,
}
/// One job that a session handed to a helper through the bridge.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
    pub id: String,
    /// Account of the session that asked.
    pub from: String,
    /// Which of that account's sessions it was, and which step of its playbook this is.
    #[serde(default)] pub run: Option<String>,
    #[serde(default)] pub step: Option<String>,
    pub agent: Agent,
    pub account: String,
    pub role: Option<String>,
    pub model: Option<String>,
    pub access: Access,
    pub folder: String,
    pub task: String,
    pub status: AskStatus,
    /// What it is doing right now, or why it waits.
    pub activity: String,
    pub output: String,
    pub session: Option<String>,
    /// The session run from here that this was sent to, when it is a message and not a job for a helper.
    #[serde(default)] pub to: Option<String>,
    #[serde(default)] pub post: Option<Post>,
    /// Where an isolated job left its work.
    pub branch: Option<String>,
    pub changed: String,
    /// Commands it was not allowed to run. The session that asked has to do these itself.
    pub blocked: Vec<String>,
    pub usage: Option<Usage>,
    /// Most memory its whole process tree held at once, in MB.
    pub peak_mb: Option<u64>,
    pub started_at: u64,
    pub ended_at: Option<u64>,
}

/// One session the person opened that has the bridge, seen from here: where it works, and the
/// playbook it follows. What it does by itself happens in its own app and is not known here.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String,
    pub from: String,
    pub agent: Agent,
    pub folder: String,
    pub opened_at: u64,
    pub closed_at: Option<u64>,
    /// The CLI's own name for the session, and the process that runs it.
    #[serde(default)] pub native: Option<String>,
    #[serde(default)] pub pid: u32,
    /// Whether it has used the bridge. The others are only shown while they are open.
    pub used: bool,
    pub playbook: Option<Book>,
    /// Steps the session said it was starting, in order.
    pub marks: Vec<Mark>,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NativeState { Working, Waiting, Idle }
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum JobKind { Command, Agent, Other }
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum JobState { Running, Done, Failed, Stopped }
/// Something a session started and did not wait for: a command left running, or a subagent of its own.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: String,
    pub kind: JobKind,
    pub name: String,
    /// The command, or what the subagent was told.
    pub about: String,
    /// The kind of subagent, or the name it goes by.
    pub who: Option<String>,
    pub state: JobState,
    pub doing: Option<String>,
    /// What a subagent has done so far, the latest last.
    pub steps: Vec<String>,
    pub result: String,
    pub tokens: u64,
    pub started_at: u64,
    pub ended_at: Option<u64>,
    pub can_stop: bool,
    /// Where the CLI writes what the command prints.
    #[serde(skip)] pub log: Option<std::path::PathBuf>,
}
impl Job {
    pub fn new(id: &str, kind: JobKind, name: &str, about: &str) -> Job {
        Job { id: id.into(), kind, name: crate::proc::headline(name, 160), about: crate::proc::clip(about, 4000), who: None, state: JobState::Running, doing: None, steps: vec![], result: String::new(), tokens: 0, started_at: crate::bridge::now(), ended_at: None, can_stop: false, log: None }
    }
    pub fn step(&mut self, s: String) { if self.steps.len() >= 40 { self.steps.remove(0); } self.doing = Some(s.clone()); self.steps.push(s); }
    pub fn end(&mut self, state: JobState) { if self.state == JobState::Running { self.ended_at = Some(crate::bridge::now()); } self.state = state; self.doing = None; }
    pub fn running(&self) -> bool { self.state == JobState::Running }
}

/// How a session in the cloud is reached. `env` is the saved environment of Codex that it begins in. `told` is whether it knows how to
/// reach the others, and `linked` whether one of Claude Code has called through this computer yet, so that its answers come back.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Cloud { pub env: String, pub told: bool, pub linked: bool }

/// A session as its own CLI knows it, with the bridge or without. Never stored.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Native {
    pub id: String,
    pub agent: Agent,
    pub account: String,
    pub folder: String,
    pub name: Option<String>,
    /// The first line of the person's latest request.
    pub asked: Option<String>,
    pub state: NativeState,
    /// Its CLI says in so many words that it is idle. `state` is that too when nothing is known.
    #[serde(skip)] pub free: bool,
    pub doing: Option<String>,
    /// What it waits for, in Claude Code's words.
    pub waiting: Option<String>,
    pub pid: Option<u32>,
    /// The app it is open in, when that is known.
    pub app: Option<String>,
    #[serde(skip)] pub place: Option<crate::front::Place>,
    pub started_at: u64,
    pub background: bool,
    /// Why it is the person's turn, and a trace of the words that say so.
    pub needs: Option<Needs>,
    #[serde(skip)] pub said: u64,
    /// Its subagents and the commands it left running, as far as its record tells.
    pub jobs: Vec<Job>,
}
/// How freely a session run from here may act before it asks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode { #[default] Ask, Edit, Auto, Plan, /** Interline says yes to all that it asks for, in place of the person. Questions and plans still wait. */ Free }
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TalkState { Working, Waiting, #[default] Idle }
/// Where the title of a session stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Naming {
    /// It is only the first thing that was asked. The CLI is to find a name.
    Open,
    /// The person gave it, and the CLI has not heard of it yet.
    Mine,
    /// The CLI and Interline have the same.
    Set,
}
/// A message that waits for the turn to end.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Queued { pub id: String, pub text: String }
/// A session run from Interline's own page.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Talk {
    pub id: String,
    pub agent: Agent,
    pub account: String,
    pub folder: String,
    pub title: String,
    pub mode: Mode,
    /// None leaves it to what is set in the CLI.
    #[serde(default)] pub model: Option<String>,
    /// The model the CLI says it runs on.
    #[serde(default)] pub using: Option<String>,
    /// How hard it thinks, and what the CLI says about that. None leaves it to what is set in the CLI.
    #[serde(default)] pub effort: Option<String>,
    #[serde(default)] pub using_effort: Option<String>,
    /// Kept, so that one that was at work when Interline ended can be told from one that was done.
    #[serde(default)] pub state: TalkState,
    /// What the person wrote for after the turn that runs, the next one first.
    #[serde(default)] pub queue: Vec<Queued>,
    /// The accounts it may call helpers on. None leaves that to the settings.
    #[serde(default)] pub helpers: Option<Vec<String>>,
    /// The accounts whose quota it has used through its helpers.
    #[serde(default)] pub helped: Vec<String>,
    /// The CLI's own name for it, once it has one.
    pub native: Option<String>,
    /// The session this is a copy of, until the copy is made with the first message.
    pub fork_from: Option<String>,
    #[serde(skip_deserializing)] pub pending: Vec<Pending>,
    /// The step it is on, and its program while one is running.
    #[serde(skip_deserializing)] pub doing: Option<String>,
    #[serde(skip_deserializing)] pub pid: Option<u32>,
    /// Since when nothing has come from the CLI in the middle of a turn, once that is long enough to wonder.
    #[serde(skip_deserializing)] pub quiet: Option<u64>,
    /// What keeps the CLI from its model, while it tries again.
    #[serde(skip_deserializing)] pub snag: Option<String>,
    #[serde(skip_deserializing)] pub jobs: Vec<Job>,
    /// It was handed to the CLI maker's own app, and goes on there until it is taken back.
    #[serde(default)] pub away: bool,
    /// What the CLI thinks the person will say next.
    #[serde(skip_deserializing)] pub suggestion: Option<String>,
    /// Why it is the person's turn, once it has stopped working.
    #[serde(default)] pub needs: Option<Needs>,
    /// Why the last turn ended early.
    #[serde(default)] pub error: Option<String>,
    /// The quota ran out in the last turn, and this is when it comes back.
    #[serde(default)] pub full: Option<u64>,
    /// Whether it goes on by itself then. None leaves that to the settings.
    #[serde(default)] pub go_on: Option<bool>,
    /// What the person wrote about it for other sessions, and what it says of itself without that.
    #[serde(default)] pub about: String,
    #[serde(default)] pub recent: String,
    /// None is one from before this was kept.
    #[serde(default)] pub naming: Option<Naming>,
    /// The session it stands under, and the one that opened it when that was not the person.
    #[serde(default)] pub parent: Option<String>,
    #[serde(default)] pub opened_by: Option<String>,
    /// It goes by the instructions of its folder alone, and not by those for the whole computer.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")] pub plain: bool,
    /// It runs on the maker's computers and not here.
    #[serde(default, skip_serializing_if = "Option::is_none")] pub cloud: Option<Cloud>,
    /// What it went through so far, for the map on the first page.
    #[serde(default)] pub trail: crate::host::trail::Trail,
    pub created_at: u64,
    pub last_at: u64,
}
/// `id` is what the CLI is given, `full` what it then says it uses.
#[derive(Debug, Clone, Serialize)]
pub struct Model { pub id: String, pub full: String, pub name: String, pub about: String, pub efforts: Vec<Effort>, /** The level it works at when nobody has set one, where the CLI says so. */ pub effort: Option<String> }
/// One level of thinking, in the CLI's own words.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Effort { pub id: String, pub about: String }
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PendingKind { Command, Edit, Helper, Plan, Question, #[default] Tool }
/// Something the session waits for the person to decide.
#[derive(Debug, Clone, Default, Serialize)]
pub struct Pending {
    pub id: String, pub kind: PendingKind, pub title: String, pub detail: String, pub why: String,
    /// What "do not ask again" would cover. None when that cannot be chosen.
    pub always: Option<String>,
    /// What a yes for good would cover, written as in `allowed.rs`.
    pub rule: Option<String>,
    pub questions: Vec<Question>,
}
#[derive(Debug, Clone, Serialize)]
pub struct Question { pub id: String, /** A word or two for what it is about. */ pub head: String, pub text: String, pub many: bool, pub secret: bool, pub options: Vec<Choice> }
#[derive(Debug, Clone, Serialize)]
pub struct Choice { pub label: String, pub about: String, /** What it would look like. */ pub preview: String }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ItemKind { User, Text, Step, Note }
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StepState { Running, Done, Failed }
/// One thing in a conversation, the same for both CLIs.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Item {
    pub id: String, pub at: u64, pub kind: ItemKind,
    /// What was said, or what a step does.
    pub text: String,
    pub tool: String, pub detail: String, pub output: String, pub state: StepState,
    /// Pictures that came with it, as files.
    #[serde(default, skip_serializing_if = "Vec::is_empty")] pub media: Vec<String>,
}
impl Item {
    fn new(id: &str, kind: ItemKind, text: &str) -> Item { Item { id: id.into(), at: crate::bridge::now(), kind, text: text.into(), tool: String::new(), detail: String::new(), output: String::new(), state: StepState::Done, media: vec![] } }
    /// What was said to the session. `detail` is who said it when that was not the person.
    pub fn user(t: &str) -> Item {
        let (from, text) = crate::host::letters::unwrap(t).unwrap_or_else(|| (String::new(), t.into()));
        let (text, media) = crate::files::apart(&text);
        Item { detail: from, media, ..Item::new(&crate::bridge::new_id(), ItemKind::User, &text) }
    }
    pub fn text(id: &str, t: &str) -> Item { Item::new(id, ItemKind::Text, t) }
    pub fn note(id: &str, t: &str) -> Item { Item::new(id, ItemKind::Note, t) }
    pub fn step(id: &str, tool: &str, t: &str) -> Item { Item { tool: tool.into(), state: StepState::Running, ..Item::new(id, ItemKind::Step, t) } }
}
/// The playbook as it was when the session read it, without the prompts.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Book { pub id: String, pub name: String, pub steps: Vec<Step>, pub at: u64 }
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Mark { pub step: String, pub at: u64 }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Spawn { #[default] SameDir, Worktree }
/// A folder, or a whole Codex account, that the vendor's own app may reach.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Remote {
    pub agent: Agent,
    pub account: String,
    /// Claude serves one folder at a time. Codex serves every project of the account.
    #[serde(default)] pub path: Option<String>,
    #[serde(default)] pub spawn: Spawn,
}
impl Remote { pub fn key(&self) -> String { format!("{}:{}:{}", self.agent.id(), self.account, self.path.as_deref().unwrap_or("")) } }
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RemoteState { Starting, On, You, Retrying }
/// Where the person has to go before a remote can open.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Need { Terminal, Account, Update }
#[derive(Debug, Clone, Serialize)]
pub struct RemoteStatus { pub key: String, #[serde(flatten)] pub remote: Remote, pub state: RemoteState, pub detail: String, pub url: Option<String>, pub need: Option<Need> }

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// Which account a helper uses when the session that asks belongs to the other CLI.
    pub accounts: BTreeMap<Agent, String>,
    /// Keep a Mac from sleeping while a remote is on.
    pub keep_awake: bool,
    /// Leave the CLIs' own records of sessions alone.
    pub hide_sessions: bool,
    /// Do not ask GitHub once a day whether there is a newer version.
    pub skip_updates: bool,
    /// Do not have a CLI guess the next message after each turn.
    pub skip_suggestions: bool,
    /// Let every session that ran out of quota go on by itself once it is back.
    pub go_on: bool,
    /// Keep the Mac app out of the menu bar.
    pub hide_bar: bool,
    /// Speak Thai instead of English.
    pub thai: bool,
    /// How long a conversation may get. Not for a local model, whose account has its own size.
    pub context: crate::context::Room,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "t", rename_all = "lowercase")]
pub enum Push<'a> {
    Ask { ask: &'a Ask },
    Run { run: &'a Run },
    Sessions { sessions: &'a [Native] },
    Said { said: &'a [Said] },
    Pins { pins: &'a [String], order: &'a [String], later: &'a [String] },
    Limits { limits: std::collections::BTreeMap<String, crate::limits::Reading> },
    Talk { talk: &'a Talk },
    TalkGone { id: &'a str },
    Item { talk: &'a str, item: &'a Item },
    Words { talk: &'a str, text: &'a str },
    Remotes { remotes: Vec<RemoteStatus> },
    Errands { errands: Vec<crate::errand::Errand> },
    Memory { memory: crate::memory::Snapshot },
    Update { update: crate::update::Status },
    Improve { improve: &'a crate::improve::Book },
    People { people: serde_json::Value },
    Discord { discord: serde_json::Value },
    Library,
}
