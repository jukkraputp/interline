//! Accounts are folders. Each CLI keeps its own login inside the folder we point it at.
//! An account can also use a key or token from the person's shell. That one is handed to the CLI and
//! held in memory at most. Nothing here writes a key or token to a file, or shows one.
//! The key of an assistant can also lie in the system's password store, see `keys.rs`.
use crate::paths::Real;
use crate::lang::tr;
use crate::say;
use crate::error::user;
use crate::kit::connectors;
use crate::library::check_id;
use crate::paths::{HOME, at, user_home, write_atomic};
use crate::proc::{self, Quiet, Env, Keep};
use crate::types::*;
use anyhow::Result;
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeSet, HashMap};
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};
use std::{env, fs};

pub fn load() -> Result<Vec<Account>> {
    let Ok(text) = fs::read_to_string(at("accounts.yaml")) else { return Ok(vec![]) };
    let mut all: Vec<Account> = serde_yaml_ng::from_str::<Option<Vec<Account>>>(&text).map_err(|e| user(say!("accounts.yaml cannot be read: {e}", "accounts.yaml ผิดรูปแบบ: {e}")))?.unwrap_or_default();
    for a in &mut all {
        if a.label.is_empty() { a.label = a.id.clone(); }
        // The names Interline gives by itself are in the person's language. Theirs stay as they wrote them.
        let own = a.agent.name().split(' ').next().unwrap_or_default();
        if [format!("{own} ในเครื่อง"), format!("{own} (default)")].contains(&a.label) { a.label = say!("{own} (default)", "{own} ในเครื่อง"); }
    }
    Ok(all)
}
fn save(list: &[Account]) -> Result<()> { write_atomic(&at("accounts.yaml"), &serde_yaml_ng::to_string(list)?) }

pub fn get(id: &str) -> Result<Account> { load()?.into_iter().find(|a| a.id == id).ok_or_else(|| user(say!("There is no account \"{id}\"", "ไม่พบบัญชี \"{id}\""))) }
/// An account whose add-ons, remote and bridge can be managed here.
pub fn full(id: &str) -> Result<Account> { let a = get(id)?; if a.agent == Agent::Assistant { Err(only_answers()) } else if a.agent.own_ways() { Err(not_for_agy()) } else { Ok(a) } }
pub fn only_answers() -> anyhow::Error { user(tr("An API assistant only answers sessions that ask it. It has no sessions, add-ons or remotes of its own", "ผู้ช่วยแบบ API มีไว้ตอบ session ที่เรียกมันเท่านั้น ไม่มี session ส่วนเสริม หรือรีโมตของตัวเอง")) }
pub fn not_for_agy() -> anyhow::Error { user(tr("This does not work with AGY yet. Set it in agy itself", "ส่วนนี้ยังไม่รองรับ AGY ตั้งค่าใน agy เอง")) }
pub fn get_for(id: &str, agent: Agent) -> Result<Account> {
    let a = get(id)?;
    if a.agent == agent { Ok(a) } else { Err(user(say!("The account \"{}\" is for {} and cannot be used with {}", "บัญชี \"{}\" เป็นของ {} ใช้กับ {} ไม่ได้", a.label, a.agent.name(), agent.name()))) }
}

pub fn add(agent: Agent, label: &str, billing: Billing, local: Option<Local>) -> Result<Account> {
    if agent == Agent::Assistant { return Err(only_answers()); }
    let label = label.trim();
    if agent == Agent::Codex && billing == Billing::Token { return Err(user(tr("An OAuth token works with Claude Code only", "OAuth token ใช้ได้กับ Claude Code เท่านั้น"))); }
    if label.is_empty() { return Err(user(tr("Give the account a name first", "ตั้งชื่อบัญชีก่อน"))); }
    if (billing == Billing::Local) != local.is_some() { return Err(user(tr("Pick a server and a model first", "เลือก server และโมเดลก่อน"))); }
    let local = local.map(checked).transpose()?;
    let mut list = load()?;
    if agent == Agent::Agy {
        // It keeps its login in the system's keyring, one for the whole computer.
        if billing != Billing::Subscription { return Err(user(tr("AGY works only with a Google account sign-in", "AGY ใช้ได้กับการล็อกอินด้วยบัญชี Google เท่านั้น"))); }
        if list.iter().any(|a| a.agent == agent) { return Err(user(tr("AGY is already added. There can be one on each computer", "เพิ่ม AGY ไว้แล้ว ใช้ได้บัญชีเดียวต่อเครื่อง"))); }
        let account = Account { id: agent.id().into(), agent, label: label.into(), billing, dir: None, var: None, local: None, api: None };
        list.push(account.clone());
        save(&list)?;
        return Ok(account);
    }
    let mut slug: String = label.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    slug = slug.split('-').filter(|s| !s.is_empty()).collect::<Vec<_>>().join("-").chars().take(24).collect();
    let base = if slug.is_empty() { agent.id().to_string() } else { format!("{}-{}", agent.id(), slug.trim_end_matches('-')) };
    let id = (1..).map(|n| if n == 1 { base.clone() } else { format!("{base}-{n}") })
        .find(|id| !list.iter().any(|a| a.id == *id) && !at("accounts").join(id).exists()).expect("some number is free");
    let dir = at("accounts").join(check_id(&id)?);
    fs::create_dir_all(&dir)?;
    // Keeps two Codex logins from sharing one entry in the system keyring.
    if agent == Agent::Codex { fs::write(dir.join("config.toml"), "cli_auth_credentials_store = \"file\"\n")?; }
    if let (Agent::Codex, Some(l)) = (agent, &local) { crate::local::write(&dir, l)?; }
    #[cfg(unix)]
    { use std::os::unix::fs::PermissionsExt; fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))?; }
    let account = Account { id, agent, label: label.into(), billing, dir: Some(dir), var: None, local, api: None };
    list.push(account.clone());
    save(&list)?;
    Ok(account)
}
/// What the person fills in for an assistant. The key goes to the system's own store, and only the name of a variable is ever written down.
#[derive(serde::Deserialize)]
pub struct Assistant { pub label: String, pub url: String, pub model: String, #[serde(default)] pub about: String, #[serde(default)] pub key: Option<String>, #[serde(default)] pub var: Option<String> }
/// Adds one, or changes the one with this id. Without a key or a variable it keeps the one it has.
pub async fn set_assistant(id: Option<&str>, n: Assistant) -> Result<Account> {
    let clean = |s: &str, max: usize| s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(max).collect::<String>();
    let (label, model) = (clean(&n.label, 60), n.model.trim().to_string());
    if label.is_empty() { return Err(user(tr("Give the assistant a name first", "ตั้งชื่อผู้ช่วยก่อน"))); }
    if model.is_empty() || model.len() > 200 || model.chars().any(char::is_control) { return Err(user(tr("Pick a model first", "เลือกโมเดลก่อน"))); }
    let api = Api { url: crate::assistant::address(&n.url)?, model, about: clean(&n.about, 300) };
    let (key, var) = (n.key.as_deref().map(str::trim).filter(|k| !k.is_empty()), n.var.as_deref().map(str::trim).filter(|v| !v.is_empty()));
    if var.is_some_and(|v| !is_name(v)) { return Err(user(tr("Enter the name of a variable, such as DEEPSEEK_API_KEY, not the key itself. A name has only English letters, digits and _", "ใส่ชื่อตัวแปร เช่น DEEPSEEK_API_KEY ไม่ใช่ตัว key ชื่อใช้ได้เฉพาะตัวอักษรอังกฤษ ตัวเลข และ _"))); }
    if let Some(k) = key { crate::keys::checked(k)?; }
    let list = load()?;
    let old = id.map(|id| list.iter().find(|a| a.id == id && a.agent == Agent::Assistant).cloned().ok_or_else(|| user(say!("There is no assistant \"{id}\"", "ไม่พบผู้ช่วย \"{id}\"")))).transpose()?;
    let id = old.as_ref().map_or_else(|| free_name(&label, &list), |a| a.id.clone());
    // A key is for the one service that it was given for.
    if old.as_ref().and_then(|a| a.api.as_ref()).is_some_and(|p| host_of(&p.url) != host_of(&api.url)) && key.is_none() && var.is_none() { return Err(user(tr("This is another service, so it needs a key of its own", "เปลี่ยนเป็นบริการอื่นแล้ว ต้องใส่ key ของบริการนั้น"))); }
    if let Some(k) = key { crate::keys::put(&id, k).await?; }
    let var = if key.is_some() { None } else { var.map(String::from).or_else(|| old.as_ref().and_then(|a| a.var.clone())) };
    let account = Account { id: id.clone(), agent: Agent::Assistant, label, billing: Billing::Api, dir: None, var, local: None, api: Some(api) };
    // Read again: keeping a key may have taken a while.
    let mut list = load()?;
    match list.iter_mut().find(|a| a.id == id) { Some(a) => *a = account.clone(), None => list.push(account.clone()) }
    save(&list)?;
    recheck(&id);
    Ok(account)
}
fn host_of(url: &str) -> &str { url.split("://").nth(1).unwrap_or_default().split('/').next().unwrap_or_default() }
/// Agents name it by this, so it is close to what the person calls it, and never the name of a CLI.
fn free_name(label: &str, list: &[Account]) -> String {
    let slug: String = label.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    let slug = slug.split('-').filter(|s| !s.is_empty()).collect::<Vec<_>>().join("-").chars().take(24).collect::<String>();
    let base = match slug.trim_end_matches('-') { "" => "assistant".to_string(), s if Agent::parse(s).is_some() && s != "assistant" => format!("assistant-{s}"), s => s.to_string() };
    (1..).map(|n| if n == 1 { base.clone() } else { format!("{base}-{n}") }).find(|id| !list.iter().any(|a| a.id == *id)).expect("some number is free")
}
/// Takes the account off the list. Its folder, and the login in it, stays on disk.
pub fn remove(id: &str) -> Result<()> { save(&load()?.into_iter().filter(|a| a.id != id).collect::<Vec<_>>()) }

fn checked(l: Local) -> Result<Local> {
    let model = l.model.trim().to_string();
    if model.is_empty() || model.len() > 200 || model.chars().any(char::is_control) { return Err(user(tr("Pick a model first", "เลือกโมเดลก่อน"))); }
    if l.context.is_some_and(|c| !(32_000..=10_000_000).contains(&c)) { return Err(user(tr("The context has to be between 32,000 and 10,000,000 tokens", "context ต้องอยู่ระหว่าง 32,000 ถึง 10,000,000 token"))); }
    Ok(Local { url: crate::local::address(&l.url)?, model, context: l.context })
}
/// Points an account with a model of the person's own at another server or model.
pub fn set_local(id: &str, l: Local) -> Result<Account> {
    let mut list = load()?;
    let a = list.iter_mut().find(|a| a.id == id).ok_or_else(|| user(say!("There is no account \"{id}\"", "ไม่พบบัญชี \"{id}\"")))?;
    let (Billing::Local, Some(dir)) = (a.billing, &a.dir) else { return Err(user(tr("This account does not use a local model", "บัญชีนี้ไม่ได้ใช้โมเดลในเครื่อง"))) };
    let l = checked(l)?;
    if a.agent == Agent::Codex { crate::local::write(dir, &l)?; }
    a.local = Some(l);
    let a = a.clone();
    save(&list)?;
    recheck(id);
    Ok(a)
}

/// Changes how a Claude account signs in. Its stored login, if any, stays where it is.
pub fn set_auth(id: &str, billing: Billing, var: Option<&str>) -> Result<Account> {
    let mut list = load()?;
    let a = list.iter_mut().find(|a| a.id == id).ok_or_else(|| user(say!("There is no account \"{id}\"", "ไม่พบบัญชี \"{id}\"")))?;
    if a.agent != Agent::Claude || a.billing == Billing::Local || billing == Billing::Local { return Err(user(tr("Only a Claude account that does not use a local model lets you pick how to sign in", "เลือกวิธีล็อกอินได้เฉพาะบัญชี Claude ที่ไม่ได้ใช้โมเดลในเครื่อง"))); }
    let var = var.map(str::trim).filter(|v| !v.is_empty());
    if var.is_some_and(|v| !is_name(v)) { return Err(user(tr("Enter the name of a variable, such as ANTHROPIC_API_KEY, not the key itself. A name has only English letters, digits and _", "ใส่ชื่อตัวแปร เช่น ANTHROPIC_API_KEY ไม่ใช่ตัว key ชื่อใช้ได้เฉพาะตัวอักษรอังกฤษ ตัวเลข และ _"))); }
    a.billing = billing;
    a.var = var.filter(|v| Some(*v) != usual(billing)).map(String::from);
    let a = a.clone();
    save(&list)?;
    recheck(id);
    Ok(a)
}

/// Every variable that decides who a Claude session belongs to, the strongest first.
const CLAUDE_KEYS: [&str; 3] = ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"];
/// The variable Claude Code reads for this way of signing in.
fn usual(b: Billing) -> Option<&'static str> { match b { Billing::Subscription | Billing::Local => None, Billing::Api => Some("ANTHROPIC_API_KEY"), Billing::Token => Some("CLAUDE_CODE_OAUTH_TOKEN") } }
/// The variable in the person's shell that this account takes its key or token from.
fn var_of(a: &Account) -> Option<&str> { match a.agent { Agent::Claude => a.var.as_deref().or(usual(a.billing)), Agent::Assistant => a.var.as_deref(), _ => None } }
pub fn from_shell(var: &str) -> Option<String> { secret(var) }
/// Also keeps a pasted key out: real ones contain a dash.
pub fn is_name(v: &str) -> bool { v.len() <= 80 && v.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') && v.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') }

/// Values read from the person's login shell, for when this program was not started from it.
static SHELL: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(Mutex::default);
fn secret(var: &str) -> Option<String> { env::var(var).ok().filter(|v| !v.is_empty()).or_else(|| SHELL.lock().unwrap().get(var).cloned()) }

/// Shell variables that each account's connectors ask for, as of the last look.
static WANTED: LazyLock<Mutex<HashMap<String, BTreeSet<String>>>> = LazyLock::new(Mutex::default);
/// Those of them that could not be found anywhere.
pub fn missing(a: &Account) -> Vec<String> { WANTED.lock().unwrap().get(&a.id).into_iter().flatten().filter(|v| secret(v).is_none()).cloned().collect() }
/// Never one of these: they decide which account a session is billed to.
fn is_login(v: &str) -> bool { CLAUDE_KEYS.contains(&v) || ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN"].contains(&v) }

/// Looks in the login shell for variables that accounts and their connectors need and this program was not given.
/// A program started at login gets none of what `~/.zshrc` sets.
pub async fn read_shell(accounts: &[Account]) {
    for a in accounts { WANTED.lock().unwrap().insert(a.id.clone(), connectors::variables(a).into_iter().filter(|v| !is_login(v)).collect()); }
    if !cfg!(unix) { return; }
    let wanted: BTreeSet<String> = accounts.iter().flat_map(|a| WANTED.lock().unwrap().get(&a.id).cloned().unwrap_or_default()).collect();
    let missing: BTreeSet<&str> = accounts.iter().filter_map(var_of).chain(wanted.iter().map(String::as_str)).filter(|v| is_name(v) && env::var(v).map_or(true, |x| x.is_empty())).collect();
    if missing.is_empty() { return; }
    let shell = env::var("SHELL").ok().filter(|s| ["zsh", "bash"].contains(&s.rsplit('/').next().unwrap_or(""))).unwrap_or_else(|| if cfg!(target_os = "macos") { "/bin/zsh".into() } else { "/bin/bash".into() });
    let mark = format!("interline-{}", std::process::id()); // the person's own startup files may print things too
    let line = missing.iter().map(|v| format!("printf '\\n{mark} {v} %s\\n' \"${{{v}-}}\"")).collect::<Vec<_>>().join("; ");
    let mut c = tokio::process::Command::new(shell);
    c.args(["-lic", &line]).current_dir(user_home()).kill_on_drop(true).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
    // SAFETY: setsid is safe to call between fork and exec. An interactive shell would otherwise try
    // to take over the terminal this program runs in.
    #[cfg(unix)]
    unsafe { c.pre_exec(|| { libc::setsid(); Ok(()) }); }
    let Ok(Ok(d)) = tokio::time::timeout(Duration::from_secs(8), proc::run(c, Keep::Tail(64_000))).await else { return };
    let mut known = SHELL.lock().unwrap();
    for v in missing { known.remove(v); }
    for l in d.out.lines() {
        if let Some((v, x)) = l.strip_prefix(mark.as_str()).and_then(|l| l.trim_start().split_once(' ')) && !x.trim().is_empty() { known.insert(v.into(), x.trim().into()); }
    }
}

/// One variable, also when it was only set in the shell just now.
pub async fn look_up(var: &str) -> Result<Option<String>> {
    if !is_name(var) { return Err(user(tr("Enter the name of a variable, such as DEEPSEEK_API_KEY, not the key itself", "ใส่ชื่อตัวแปร เช่น DEEPSEEK_API_KEY ไม่ใช่ตัว key"))); }
    let a = Account { id: String::new(), agent: Agent::Assistant, label: String::new(), billing: Billing::Api, dir: None, var: Some(var.into()), local: None, api: None };
    read_shell(&[a]).await;
    secret(var).map(Some).ok_or_else(|| user(say!("{var} was not found in your shell", "ไม่เจอ {var} ใน shell")))
}

/// What to change in the environment so the CLI uses this account and no other.
pub fn env_for(a: &Account) -> Env {
    // Set when Interline was started from inside a Claude Code session.
    let mut e: Env = vec![("INTERLINE_HELPER".into(), None)];
    e.extend(["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SSE_PORT", "CLAUDE_CODE_SESSION_ID"].iter().map(|k| (k.to_string(), None)));
    for v in WANTED.lock().unwrap().get(&a.id).into_iter().flatten() { if env::var(v).map_or(true, |x| x.is_empty()) && let Some(x) = secret(v) { e.push((v.clone(), Some(x))); } }
    match a.agent {
        Agent::Claude => {
            // Any of these left in the shell would win over what the person chose for the account.
            e.extend(CLAUDE_KEYS.iter().map(|k| (k.to_string(), None)));
            if let (Some(name), Some(v)) = (usual(a.billing), var_of(a).and_then(secret)) { e.push((name.into(), Some(v))); }
            if let Some(l) = &a.local { e.extend(crate::local::env(l)); } else { e.extend(crate::context::now().env()); }
            if let Some(dir) = &a.dir { e.push(("CLAUDE_CONFIG_DIR".into(), Some(dir.to_string_lossy().into_owned()))); }
        }
        Agent::Codex => if let Some(dir) = &a.dir {
            e.extend(["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN"].iter().map(|k| (k.to_string(), None)));
            e.push(("CODEX_HOME".into(), Some(dir.to_string_lossy().into_owned())));
        },
        Agent::Agy | Agent::Assistant => {}
    }
    e
}
pub fn bin(agent: Agent) -> String {
    let (var, name) = match agent { Agent::Claude => ("INTERLINE_CLAUDE_BIN", "claude"), Agent::Codex => ("INTERLINE_CODEX_BIN", "codex"), Agent::Agy => ("INTERLINE_AGY_BIN", "agy"), Agent::Assistant => return String::new() };
    env::var(var).unwrap_or_else(|_| name.into())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status { pub id: String, pub installed: bool, pub logged_in: bool, pub detail: String, pub bridge: bool, /** Codex runs the hook that hands messages to a session at work. */ pub hook: bool,
    /// The CLI is from before it could sign in from a command.
    pub old: bool,
    /// The folder the login is read from.
    pub home: String,
    /// What stops this account from being used as it was set up.
    pub problem: String,
    /// Whether the shell has the key or token it needs. None when it needs none.
    pub key_found: Option<bool> }

pub async fn status(a: &Account) -> Status {
    let var = var_of(a);
    if var.is_some() { read_shell(std::slice::from_ref(a)).await; }
    let mut s = Status { id: a.id.clone(), installed: true, logged_in: false, detail: String::new(), bridge: bridge_installed(a), hook: crate::heed::installed(a), home: home(a).to_string_lossy().into_owned(), old: false, problem: String::new(), key_found: var.map(|v| secret(v).is_some()) };
    if let Some(p) = &a.api {
        s.problem = crate::assistant::trouble(a).await.unwrap_or_default();
        s.key_found = Some(crate::assistant::key(a).await.is_some());
        s.logged_in = s.problem.is_empty();
        s.detail = say!("{} at {}", "{} ที่ {}", p.model, host_of(&p.url));
        return s;
    }
    if let Some(l) = &a.local {
        // There is no login. It works when the CLI is here and the server answers with the model.
        s.installed = which::which(bin(a.agent)).is_ok();
        s.problem = if s.installed { crate::local::trouble(a).await.unwrap_or_default() } else { say!("The command {} was not found on this computer", "ไม่พบคำสั่ง {}", bin(a.agent)) };
        s.logged_in = s.problem.is_empty();
        s.detail = say!("{} at {}", "{} ที่ {}", l.model, l.url);
        return s;
    }
    let mut cmd = proc::command(bin(a.agent), &HOME, &env_for(a));
    cmd.args(match a.agent { Agent::Claude => ["auth", "status"], Agent::Codex => ["login", "status"], Agent::Agy => ["login", "--status"], Agent::Assistant => return s });
    match tokio::time::timeout(Duration::from_secs(20), proc::run(cmd, Keep::Head(8000))).await {
        Err(_) => s.detail = tr("The CLI did not answer within 20 seconds", "CLI ไม่ตอบภายใน 20 วินาที").into(),
        Ok(Err(e)) => {
            s.installed = e.downcast_ref::<std::io::Error>().is_none_or(|e| e.kind() != std::io::ErrorKind::NotFound);
            s.detail = if s.installed { e.to_string() } else { say!("The command {} was not found on this computer", "ไม่พบคำสั่ง {}", bin(a.agent)) };
        }
        Ok(Ok(d)) if a.agent == Agent::Codex => {
            s.logged_in = d.code == 0;
            if s.logged_in { s.detail = format!("{}\n{}", d.out, d.err).lines().map(str::trim).find(|l| l.to_lowercase().contains("logged in")).unwrap_or("").into(); }
        }
        Ok(Ok(d)) if a.agent == Agent::Agy => {
            let said = format!("{}\n{}", d.out, d.err).to_lowercase();
            s.old = d.code != 0 && ["unexpected argument", "unknown command", "unknown flag"].iter().any(|w| said.contains(w));
            s.problem = if s.old { tr("The agy on this computer is too old to have the sign-in that Interline uses. It has to be 1.5.28 or later", "agy ในเครื่องนี้เก่าเกินไป ยังไม่มีคำสั่งล็อกอินที่ Interline ใช้ ต้องเป็นรุ่น 1.5.28 ขึ้นไป").into() } else { agy_problem(a).unwrap_or_default() };
            s.logged_in = d.code == 0 && s.problem.is_empty();
        }
        Ok(Ok(d)) => {
            let v: Value = d.out.find('{').zip(d.out.rfind('}')).and_then(|(i, j)| serde_json::from_str(&d.out[i..=j]).ok()).unwrap_or_default();
            let how = v["authMethod"].as_str().unwrap_or("none");
            s.problem = mismatch(a, s.key_found, how, v["apiKeySource"].as_str().unwrap_or("")).unwrap_or_default();
            s.logged_in = v["loggedIn"] == true && s.problem.is_empty();
            s.detail = ["email", "subscriptionType"].iter().filter_map(|k| v[*k].as_str()).filter(|x| !x.is_empty() && *x != "none").collect::<Vec<_>>().join(", ");
        }
    }
    s
}

/// Has AGY bring itself up to date, as its own command does.
pub async fn update_agy(a: &Account) -> Result<()> {
    if a.agent != Agent::Agy { return Err(user(tr("Only AGY can be updated here", "อัปเดตจากที่นี่ได้เฉพาะ AGY"))); }
    let mut c = proc::command(bin(a.agent), &HOME, &env_for(a));
    c.arg("update");
    let d = tokio::time::timeout(Duration::from_secs(300), proc::run(c, Keep::Tail(4000))).await.map_err(|_| user(tr("agy did not finish updating in 5 minutes. Try running agy update in a terminal", "agy อัปเดตไม่เสร็จใน 5 นาที ลองรัน agy update ใน terminal")))??;
    recheck(&a.id);
    if d.code != 0 { return Err(user(say!("Could not update agy. Try running agy update in a terminal\n{}", "อัปเดต agy ไม่ได้ ลองรัน agy update ใน terminal\n{}", proc::tail(format!("{}{}", d.out, d.err).trim(), 600)))); }
    if status(a).await.old { return Err(user(tr("agy update finished, but the version is still old. There may be more than one agy on this computer. Try installing it again from Antigravity's website", "agy update เสร็จแล้วแต่ยังเป็นรุ่นเก่าอยู่ ในเครื่องอาจมี agy มากกว่าหนึ่งตัว ลองติดตั้งใหม่จากหน้าเว็บของ Antigravity"))); }
    Ok(())
}
/// A setting that takes away the one thing that keeps a helper in its folder: that AGY asks before it runs a command.
fn agy_problem(a: &Account) -> Option<String> { agy_asks(&fs::read_to_string(home(a).join("settings.json")).unwrap_or_default()) }
fn agy_asks(settings: &str) -> Option<String> {
    let v: Value = serde_json::from_str(settings).ok()?;
    (v["toolPermission"] == "always-proceed").then(|| tr("toolPermission in AGY is set to always-proceed, so it runs every command without asking. Change it with /config in agy before you use it with Interline", "AGY ตั้ง toolPermission เป็น always-proceed ไว้ จึงรันทุกคำสั่งโดยไม่ถาม เปลี่ยนเป็นค่าอื่นด้วย /config ใน agy ก่อน ถึงจะใช้กับ Interline ได้").into())
}

/// Why the way Claude Code signs in is not the way the person chose. It would go on without a word,
/// on someone else's bill.
/// Where a variable is set for good. On Windows a program sees that only when it is opened anew.
const SET: &str = if cfg!(windows) { "Windows Settings (Environment Variables, then reopen Interline)" } else { "~/.zshrc" };
fn mismatch(a: &Account, key_found: Option<bool>, how: &str, source: &str) -> Option<String> {
    let var = var_of(a).unwrap_or("");
    let from = match source { "" => how.to_string(), "ANTHROPIC_API_KEY" => tr("ANTHROPIC_API_KEY in Claude Code's settings.json", "ANTHROPIC_API_KEY ใน settings.json ของ Claude Code").into(), "apiKeyHelper" => tr("apiKeyHelper in Claude Code's settings.json", "apiKeyHelper ใน settings.json ของ Claude Code").into(), "/login managed key" => tr("the API key signed in through Console", "API key ที่ล็อกอินไว้ผ่าน Console").into(), s => s.into() };
    match (a.billing, how) {
        (Billing::Local, _) => None,
        (Billing::Subscription, "claude.ai" | "none") => None,
        (Billing::Subscription, _) => Some(say!("Set to Subscription, but Claude Code still uses {from}", "ตั้งไว้เป็น Subscription แต่ Claude Code ยังใช้ {from}")),
        (Billing::Api, "claude.ai" | "oauth_token" | "none") => Some(say!("{var} was not found in your shell. Set it in {SET}, then check the status again", "ไม่เจอ {var} ใน shell ตั้งใน {SET} แล้วกดเช็กสถานะ")),
        (Billing::Api, _) => None,
        (Billing::Token, _) if key_found != Some(true) => Some(say!("{var} was not found in your shell. Run claude setup-token, set what it gives you in {SET}, then check the status again", "ไม่เจอ {var} ใน shell รัน claude setup-token แล้วตั้งค่าที่ได้ใน {SET} จากนั้นกดเช็กสถานะ")),
        (Billing::Token, "oauth_token") => None,
        (Billing::Token, _) => Some(say!("Set to OAuth token, but Claude Code still uses {from}", "ตั้งไว้เป็น OAuth token แต่ Claude Code ยังใช้ {from}")),
    }
}
/// Accounts that were fine a moment ago, so a run of helpers does not ask the CLI every time.
static CHECKED: LazyLock<Mutex<HashMap<String, Instant>>> = LazyLock::new(Mutex::default);
pub fn recheck(id: &str) { CHECKED.lock().unwrap().remove(id); }
/// Refuses an account that would sign in, and so be billed, in another way than the person chose.
pub async fn ready(a: &Account) -> Result<()> {
    let refuse = |why: &str| Err(user(format!("The {} account \"{}\" is not set up. Tell the person to open the accounts page of Interline: {why}", a.agent.name(), a.label)));
    // Read every time: what was fine a minute ago would otherwise hide a change.
    if a.agent == Agent::Agy && let Some(why) = agy_problem(a) { return refuse(&why); }
    if a.agent == Agent::Codex && a.local.is_none() || CHECKED.lock().unwrap().get(&a.id).is_some_and(|t| t.elapsed() < Duration::from_secs(300)) { return Ok(()); }
    let s = status(a).await;
    if !s.problem.is_empty() { return refuse(&s.problem); }
    if s.logged_in { CHECKED.lock().unwrap().insert(a.id.clone(), Instant::now()); }
    Ok(())
}

pub fn login_args(a: &Account) -> &'static [&'static str] {
    match (a.agent, a.billing) {
        (_, Billing::Local) => &[],
        (Agent::Claude, Billing::Subscription) => &["auth", "login", "--claudeai"],
        (Agent::Claude, Billing::Api) => &["auth", "login", "--console"],
        (Agent::Claude, Billing::Token) => &["setup-token"],
        (Agent::Codex, Billing::Subscription | Billing::Token) => &["login"],
        (Agent::Codex, Billing::Api) => &["login", "--with-api-key"],
        (Agent::Agy, _) => &["login"],
        (Agent::Assistant, _) => &[],
    }
}
/// On Windows a percent sign in a script means a variable, even between quotes.
fn quote(s: &str) -> String { if cfg!(windows) { format!("\"{}\"", s.replace('%', "%%")) } else { format!("'{}'", s.replace('\'', "'\\''")) } }
/// A line that runs this program again in a terminal.
pub fn own_command(args: &[&str]) -> String {
    let exe = crate::windows::me().map_or_else(|_| "interline".into(), |p| p.to_string_lossy().into_owned());
    let mut all = vec![quote(&exe)];
    if let Ok(h) = env::var("INTERLINE_HOME") { all.extend(["--home".into(), quote(&h)]); }
    all.extend(args.iter().map(|a| quote(a)));
    all.join(" ")
}
/// Hands a link to the program that this computer opens it with. An error means that there is none.
pub fn open_link(link: &str) -> Result<bool> {
    if env::var_os("INTERLINE_NO_WINDOWS").is_some() { return Ok(false); } // the tests set this
    let (bin, first): (&str, &[&str]) = if cfg!(target_os = "macos") { ("open", &[]) } else if cfg!(windows) { ("rundll32", &["url.dll,FileProtocolHandler"]) } else { ("xdg-open", &[]) };
    let ok = std::process::Command::new(bin).args(first).arg(link).quiet().stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status().is_ok_and(|s| s.success());
    if ok { Ok(true) } else { Err(user(tr("Could not open the app. Check that it is installed", "เปิดแอพไม่ได้ ดูว่าติดตั้งแอพไว้แล้วหรือยัง"))) }
}
/// Everything but plain letters and digits as %XX.
pub fn escaped(s: &str) -> String { s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect() }
/// Opens a terminal window on this computer and runs a line in it.
pub fn open_terminal(line: &str) -> Result<bool> {
    if env::var_os("INTERLINE_NO_WINDOWS").is_some() { return Ok(false); } // the tests set this
    let script = |name: &str, body: String| -> Result<String> {
        let f = at(name);
        fs::write(&f, body)?;
        #[cfg(unix)]
        { use std::os::unix::fs::PermissionsExt; fs::set_permissions(&f, fs::Permissions::from_mode(0o700))?; }
        Ok(f.to_string_lossy().into_owned())
    };
    let tries: Vec<(&str, Vec<String>)> = if cfg!(target_os = "macos") { vec![("open", vec![script("open.command", format!("#!/bin/sh\n{line}\n"))?])] }
    else if cfg!(windows) { vec![("cmd", vec!["/c".into(), "start".into(), String::new(), script("open.cmd", format!("@echo off\r\nchcp 65001 >nul\r\n{line}\r\npause\r\n"))?])] }
    else {
        let sh = |pre: &str| vec![pre.to_string(), "sh".into(), "-c".into(), line.to_string()];
        vec![("x-terminal-emulator", sh("-e")), ("gnome-terminal", sh("--")), ("konsole", sh("-e")), ("xterm", sh("-e"))]
    };
    use std::process::{Command, Stdio};
    for (bin, args) in tries {
        if let Ok(mut c) = Command::new(bin).args(args).quiet().stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn() {
            std::thread::spawn(move || c.wait());
            return Ok(true);
        }
    }
    Ok(false)
}

/// Where the CLI keeps its files for this account.
pub fn home(a: &Account) -> PathBuf {
    let (var, name) = match a.agent { Agent::Claude => ("CLAUDE_CONFIG_DIR", ".claude"), Agent::Codex => ("CODEX_HOME", ".codex"), Agent::Agy => return user_home().join(".gemini/antigravity-cli"), Agent::Assistant => return at("assistants") };
    a.dir.clone().or_else(|| env::var_os(var).map(PathBuf::from)).unwrap_or_else(|| user_home().join(name))
}
/// Which login the CLI has for this account right now, where it says so in a file. Only for telling that it is another one than before.
pub fn signed_in(a: &Account) -> Option<String> {
    // A program that runs also keeps the server it began with. `a` may be from before the change.
    if a.api.is_some() { return None; }
    if a.local.is_some() { return get(&a.id).ok()?.local.map(|l| format!("{} {} {:?}", l.url, l.model, l.context)); }
    let read = |p: PathBuf| fs::read_to_string(p).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok());
    match a.agent {
        Agent::Claude if a.billing == Billing::Subscription => { let v = read(claude_config(a))?; let o = &v["oauthAccount"]; Some(format!("{} {}", o["accountUuid"].as_str()?, o["organizationUuid"].as_str().unwrap_or(""))) }
        Agent::Codex => {
            let v = read(home(a).join("auth.json"))?;
            if let Some(id) = v["tokens"]["account_id"].as_str() { return Some(id.into()); }
            // A key is never kept, not even in memory: only a number that comes from it.
            use std::hash::{DefaultHasher, Hash, Hasher};
            let mut h = DefaultHasher::new();
            v["OPENAI_API_KEY"].as_str()?.hash(&mut h);
            Some(h.finish().to_string())
        }
        _ => None,
    }
}
/// Whether the person has signed in to another account since. Not knowing is not a change.
pub fn switched(before: Option<&String>, now: Option<&String>) -> bool { before.zip(now).is_some_and(|(a, b)| a != b) }
/// Claude keeps its server list inside a folder it was pointed at, and next to its usual one otherwise.
pub fn claude_config(a: &Account) -> PathBuf {
    if a.dir.is_some() || env::var_os("CLAUDE_CONFIG_DIR").is_some() { home(a).join(".claude.json") } else { user_home().join(".claude.json") }
}
pub fn codex_config(a: &Account) -> PathBuf { home(a).join("config.toml") }

/// The command each CLI starts to reach the bridge.
pub fn bridge_command(a: &Account) -> Vec<String> {
    let mut c = vec![crate::windows::me().map_or_else(|_| "interline".into(), |p| p.to_string_lossy().into_owned())];
    if let Ok(h) = env::var("INTERLINE_HOME") { c.extend(["--home".into(), h]); }
    c.extend(["mcp".into(), "--from".into(), a.id.clone()]);
    c
}
/// Folders this account's CLI remembers working in.
pub fn worked_in(a: &Account) -> Vec<PathBuf> {
    match a.agent {
        Agent::Claude => fs::read_to_string(claude_config(a)).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok())
            .and_then(|v| Some(v["projects"].as_object()?.keys().map(PathBuf::from).collect())).unwrap_or_default(),
        Agent::Codex => fs::read_to_string(codex_config(a)).ok().and_then(|t| t.parse::<toml_edit::DocumentMut>().ok())
            .and_then(|d| Some(d.get("projects")?.as_table_like()?.iter().map(|(k, _)| PathBuf::from(k)).collect())).unwrap_or_default(),
        Agent::Agy | Agent::Assistant => vec![],
    }
}
/// True when the account's CLI has this very program as its bridge.
pub fn bridge_installed(a: &Account) -> bool {
    let want = bridge_command(a);
    match a.agent {
        Agent::Claude => fs::read_to_string(claude_config(a)).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).is_some_and(|v| {
            let s = &v["mcpServers"]["interline"];
            std::iter::once(&s["command"]).chain(s["args"].as_array().into_iter().flatten()).filter_map(Value::as_str).eq(want.iter().map(String::as_str))
        }),
        Agent::Codex => fs::read_to_string(codex_config(a)).ok().and_then(|t| t.parse::<toml_edit::DocumentMut>().ok()).is_some_and(|d| {
            let Some(s) = d.get("mcp_servers").and_then(|m| m.get("interline")) else { return false };
            let args = s.get("args").and_then(|a| a.as_array()).into_iter().flatten().filter_map(|v| v.as_str());
            s.get("command").and_then(|c| c.as_str()).into_iter().chain(args).eq(want.iter().map(String::as_str))
        }),
        Agent::Agy | Agent::Assistant => false,
    }
}
/// Adds the bridge to the CLI's own settings for this account, or takes it out. Nothing else in them changes.
pub async fn set_bridge(a: &Account, on: bool) -> Result<()> {
    let line = bridge_command(a);
    match a.agent {
        Agent::Claude => {
            let run = async |args: &[&str]| { let mut c = proc::command(bin(a.agent), &HOME, &env_for(a)); c.args(args); proc::run(c, Keep::Tail(4000)).await };
            let _ = run(&["mcp", "remove", "--scope", "user", "interline"]).await?;
            if on {
                let mut args = vec!["mcp", "add", "--scope", "user", "interline", "--"];
                args.extend(line.iter().map(String::as_str));
                let d = run(&args).await?;
                if d.code != 0 { return Err(user(say!("Could not install the bridge in Claude\n{}{}", "ติดสะพานให้ Claude ไม่ได้\n{}{}", d.out, d.err))); }
            }
        }
        Agent::Codex => {
            let file = codex_config(a);
            let before = fs::read_to_string(&file).unwrap_or_default();
            let mut doc: toml_edit::DocumentMut = before.parse().map_err(|e| user(say!("{} is not written correctly, so nothing was changed\n{e}", "{} ผิดรูปแบบ เลยไม่ได้แก้อะไร\n{e}", file.display())))?;
            if on {
                let mut t = toml_edit::Table::new();
                t["command"] = toml_edit::value(line[0].clone());
                t["args"] = toml_edit::value(line[1..].iter().map(String::as_str).collect::<toml_edit::Array>());
                t["tool_timeout_sec"] = toml_edit::value(86_400); // a helper may work for hours, and Codex gives up after a minute by default
                let servers = doc.entry("mcp_servers").or_insert_with(|| { let mut t = toml_edit::Table::new(); t.set_implicit(true); toml_edit::Item::Table(t) });
                servers.as_table_like_mut().ok_or_else(|| user(tr("mcp_servers in config.toml is not a table, so nothing was changed", "mcp_servers ใน config.toml ไม่ใช่ตาราง เลยไม่ได้แก้อะไร")))?.insert("interline", toml_edit::Item::Table(t));
            } else if let Some(s) = doc.get_mut("mcp_servers").and_then(|m| m.as_table_like_mut()) { s.remove("interline"); }
            let after = doc.to_string();
            if after == before { return Ok(()); }
            fs::create_dir_all(home(a))?;
            // Follow a link, so a settings file kept in a dotfiles repository stays there.
            let real = file.real().unwrap_or(file);
            if !before.is_empty() { fs::copy(&real, real.with_extension("toml.before-interline"))?; }
            write_atomic(&real, &after)?;
        }
        Agent::Agy | Agent::Assistant => return Err(not_for_agy()),
    }
    if bridge_installed(a) == on { Ok(()) } else { Err(user(tr("The CLI saved it, but the bridge does not show in its settings", "CLI บันทึกแล้ว แต่ยังอ่านไม่เจอสะพานในการตั้งค่า"))) }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn own_accounts_never_see_keys_from_the_shell() {
        let a = Account { id: "claude-work".into(), agent: Agent::Claude, label: "Work".into(), billing: Billing::Subscription, dir: Some("/x/claude-work".into()), var: None, local: None, api: None };
        let e = env_for(&a);
        assert!(e.contains(&("ANTHROPIC_API_KEY".into(), None)));
        assert!(e.contains(&("CLAUDE_CONFIG_DIR".into(), Some("/x/claude-work".into()))));
        assert!(env_for(&Account { dir: None, ..a }).contains(&("CLAUDE_CODE_OAUTH_TOKEN".into(), None)), "the login of this computer is no exception");
    }
    fn claude(billing: Billing, var: Option<&str>) -> Account { Account { id: "c".into(), agent: Agent::Claude, label: "C".into(), billing, dir: None, var: var.map(String::from), local: None, api: None } }
    fn given(a: &Account, k: &str) -> Option<String> { env_for(a).into_iter().rev().find(|(n, _)| n == k).and_then(|(_, v)| v) }
    #[test]
    fn a_key_goes_to_the_account_that_chose_it() {
        SHELL.lock().unwrap().insert("MY_WORK_KEY".into(), "k1".into());
        SHELL.lock().unwrap().insert("MY_TOKEN".into(), "t1".into());
        let (api, token) = (claude(Billing::Api, Some("MY_WORK_KEY")), claude(Billing::Token, Some("MY_TOKEN")));
        assert_eq!(given(&api, "ANTHROPIC_API_KEY").as_deref(), Some("k1"));
        assert_eq!(given(&api, "CLAUDE_CODE_OAUTH_TOKEN"), None);
        assert_eq!(given(&token, "CLAUDE_CODE_OAUTH_TOKEN").as_deref(), Some("t1"));
        assert_eq!(given(&token, "ANTHROPIC_API_KEY"), None);
    }
    #[test]
    fn notices_the_wrong_way_of_signing_in() {
        let sub = claude(Billing::Subscription, None);
        assert_eq!(mismatch(&sub, None, "claude.ai", ""), None);
        assert_eq!(mismatch(&sub, None, "none", ""), None, "signed out is not a mix-up");
        assert!(mismatch(&sub, None, "api_key", "ANTHROPIC_API_KEY").unwrap().contains("settings.json"));
        let api = claude(Billing::Api, None);
        assert_eq!(mismatch(&api, Some(false), "api_key", "/login managed key"), None, "a key from the Console works too");
        assert!(mismatch(&api, Some(false), "claude.ai", "").is_some(), "never falls back to the subscription");
        let token = claude(Billing::Token, None);
        assert!(mismatch(&token, Some(false), "claude.ai", "").is_some());
        assert_eq!(mismatch(&token, Some(true), "oauth_token", ""), None);
    }
    #[test]
    fn agy_must_ask_before_it_runs_things() {
        assert!(agy_asks(r#"{"toolPermission":"always-proceed"}"#).is_some());
        for s in ["", "{}", "not json", r#"{"toolPermission":"request-review"}"#] { assert_eq!(agy_asks(s), None, "{s}"); }
    }
    #[test]
    fn a_pasted_key_is_not_a_name() { assert!(is_name("ANTHROPIC_API_KEY") && is_name("_k2") && !is_name("sk-ant-api03-x") && !is_name("") && !is_name("A;rm")); }
}
