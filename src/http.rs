//! The local web server. It listens on this computer only and answers only its own page.
use crate::lang::tr;
use crate::say;
use crate::limits::Limits;
use crate::bridge::Bridge;
use crate::errand::{Errands, What};
use crate::files as named;
use crate::error::{UserError, user};
use crate::library::{self, Kind};
use crate::memory::Settings;
use crate::paths::{HOME, at, user_home, write_atomic};
use crate::people::{Grant, People, Rights};
use crate::remote::{self, Remotes};
use crate::app;
use crate::improve::{self, Improve, NewCase, Start, Taken};
use crate::instructions;
use crate::kit::{connectors, files, plugins};
use crate::update::{self, Stage, Updates};
use crate::host::{Answer, Hosts, NewTalk, calls, history, models};
use crate::types::{Mode, Agent, Billing, Local, Project, Push, Remote, Source};
use crate::{accounts, disk, git, glance};
use anyhow::Result;
use axum::body::{Body, Bytes};
use axum::extract::{Path as Seg, Query, Request, State};
use axum::http::{HeaderMap, Method, StatusCode, Uri, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use include_dir::{Dir, include_dir};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::convert::Infallible;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::broadcast::error::RecvError;

static WEB: Dir = include_dir!("$CARGO_MANIFEST_DIR/web/dist");
type App = State<Arc<All>>;
type Q = Query<HashMap<String, String>>;

pub struct Fail(anyhow::Error);
impl<E: Into<anyhow::Error>> From<E> for Fail { fn from(e: E) -> Self { Fail(e.into()) } }
impl IntoResponse for Fail {
    fn into_response(self) -> Response {
        let status = self.0.downcast_ref::<UserError>().map_or(500, |u| u.0);
        if status == 500 { eprintln!("{:?}", self.0); }
        (StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR), Json(json!({ "error": format!("{:#}", self.0) }))).into_response()
    }
}
type Reply = Result<Json<Value>, Fail>;
fn ok(v: impl serde::Serialize) -> Reply { Ok(Json(serde_json::to_value(v)?)) }
fn done() -> Reply { Ok(Json(json!({ "ok": true }))) }
fn body<T: DeserializeOwned>(b: &Bytes) -> Result<T> { serde_json::from_slice(if b.is_empty() { b"{}" } else { b }).map_err(|e| user(say!("What was sent is incomplete or not written correctly: {e}", "ข้อมูลที่ส่งมาไม่ครบหรือผิดรูปแบบ: {e}"))) }
fn want<'a>(q: &'a HashMap<String, String>, k: &str) -> Result<&'a str> { q.get(k).map(String::as_str).filter(|s| !s.is_empty()).ok_or_else(|| user(say!("{k} is missing", "ขาด {k}"))) }
fn changed(e: &All) -> Reply { e.bridge.push(&Push::Library); done() }

#[derive(Deserialize)] struct Text { source: String }
#[derive(Deserialize)] struct Rule { folder: String, rule: String }
#[derive(Deserialize)] struct Service { url: String, #[serde(default)] key: Option<String>, #[serde(default)] var: Option<String>, /** The assistant whose key it is, when none is given. */ #[serde(default)] id: Option<String> }
#[derive(Deserialize)] struct NewAccount { agent: Agent, label: String, billing: Billing, #[serde(default)] local: Option<Local> }
#[derive(Deserialize)] struct Auth { billing: Billing, #[serde(default)] var: Option<String> }
#[derive(Deserialize)] struct Say { text: String, #[serde(default)] files: Vec<String> }
#[derive(Deserialize)] struct LookUp { folder: String, names: Vec<String> }
#[derive(Deserialize)] struct OpenIt { path: String, with: String, #[serde(default)] line: Option<u32> }
#[derive(Deserialize)] struct Fork { native: String }
#[derive(Deserialize)] struct Set { mode: Mode }
#[derive(Deserialize)] struct Fresh { #[serde(default)] fresh: bool }
#[derive(Deserialize)] struct Pin { on: bool }
#[derive(Deserialize)] struct Token { #[serde(default)] token: String }
#[derive(Deserialize)] struct Order { list: Where, ids: Vec<String> }
#[derive(Deserialize, PartialEq)] #[serde(rename_all = "lowercase")] enum Where { Pins, Order }
#[derive(Deserialize)] struct Look { #[serde(default)] all: bool }
#[derive(Deserialize)] struct Pick { model: String }
#[derive(Deserialize)] struct Effort { effort: Option<String> }
#[derive(Deserialize)] struct Apply { accounts: Vec<String>, on: bool }
#[derive(Deserialize)] struct Draft { #[serde(default)] path: Option<std::path::PathBuf>, #[serde(default)] name: String, source: String }
#[derive(Deserialize)] struct Entry { path: std::path::PathBuf }
#[derive(Deserialize)] struct Switch { path: std::path::PathBuf, on: bool }
#[derive(Deserialize)] struct Copy { path: std::path::PathBuf, to: Vec<String> }
#[derive(Deserialize)] struct Deed<T> { id: String, what: T }
#[derive(Deserialize)] struct Named { name: String }
#[derive(Deserialize)] struct SwitchName { name: String, on: bool }
#[derive(Deserialize)] struct Folder { folder: String }
#[derive(Deserialize)] struct Files { files: Vec<Taken> }
#[derive(Deserialize)] struct Helpers { helpers: Option<Vec<String>> }
#[derive(Deserialize)] struct At { path: String }
#[derive(Deserialize)] struct Words { text: String, #[serde(default)] files: Vec<String>, /** Not before the turn is over. Without it as the person chose for this session. */ #[serde(default)] after: Option<bool> }
#[derive(Deserialize)] struct On { on: bool }
#[derive(Deserialize)] struct Under { parent: Option<String> }
#[derive(Deserialize)] struct Key { key: String }
#[derive(Deserialize)] struct Me { on: bool, #[serde(default)] name: String }
#[derive(Deserialize)] struct Invited { #[serde(default)] team: Option<String> }
#[derive(Deserialize)] struct Joined { code: String }
#[derive(Deserialize)] struct Yes { yes: bool, #[serde(default)] note: String, #[serde(default)] always: bool }
#[derive(Deserialize)] struct TeamIs { name: String, #[serde(default)] rights: Rights }
#[derive(Deserialize)] struct With { with: Vec<Grant> }
#[derive(Deserialize)] struct Mail { id: String, text: String }

pub struct All { pub discord: Arc<crate::discord::Discord>, pub people: Arc<People>, pub errands: Arc<Errands>, pub bridge: Arc<Bridge>, pub remotes: Arc<Remotes>, pub hosts: Arc<Hosts>, pub updates: Arc<Updates>, pub limits: Arc<Limits>, pub improve: Arc<Improve> }

pub fn router(all: Arc<All>, port: u16) -> Router {
    Router::new()
        .route("/api/state", get(state))
        .route("/api/live", get(live))
        .route("/api/settings", put(|State(e): App, b: Bytes| async move { e.bridge.set_settings(body(&b)?)?; done() }))
        .route("/api/memory", get(|State(e): App| async move { ok(e.bridge.memory.snapshot()) }).put(|State(e): App, b: Bytes| async move { e.bridge.memory.set(body::<Settings>(&b)?)?; ok(e.bridge.memory.snapshot()) }))
        .route("/api/disk", get(disk_report).put(|State(e): App, b: Bytes| async move { e.bridge.memory.set_disk(body(&b)?)?; ok(e.bridge.memory.snapshot()) }))
        .route("/api/disk/estimate", get(|Query(q): Q| async move {
            let root = git::inspect(want(&q, "project")?).await?.root;
            ok(disk::estimate(&library::load_projects().into_iter().find(|p| p.path == root).unwrap_or(Project { path: root, ..Project::default() })).await?)
        }))
        .route("/api/asks/{id}/stop", post(|State(e): App, Seg(id): Seg<String>| async move { e.bridge.stop(&id); done() }))
        .route("/api/asks/{id}/start", post(|State(e): App, Seg(id): Seg<String>| async move { e.bridge.memory.force(&id)?; done() }))
        // Also what the app asks to learn whether Interline is already running.
        .route("/api/version", get(|State(e): App| async move { ok(json!({ "name": "interline", "version": update::VERSION, "busy": e.hosts.busy() + e.bridge.busy() + e.improve.busy() })) }))
        // Whether the app may quit without a word.
        .route("/api/busy", get(|State(e): App| async move { ok(json!({ "busy": e.hosts.busy() + e.bridge.busy_now().await + e.improve.busy() })) }))
        .route("/api/glance", get(|State(e): App| async move { ok(glance::of(&e.hosts.list(), &e.people.wrote(), !e.bridge.settings().hide_bar, e.updates.status().latest)) }))
        .route("/api/instructions", get(|| async { ok(json!({ "source": instructions::source(), "places": instructions::places()? })) }).put(|b: Bytes| async move { instructions::save(&body::<Text>(&b)?.source)?; done() }))
        .route("/api/instructions/apply", post(|b: Bytes| async move { let a: Apply = body(&b)?; instructions::apply(&a.accounts, a.on)?; ok(json!({ "places": instructions::places()? })) }))
        .route("/api/improve/commits", post(|b: Bytes| async move { ok(improve::commits(&body::<Folder>(&b)?.folder).await?) }))
        .route("/api/improve/cases", post(|State(e): App, b: Bytes| async move { e.improve.add(body::<NewCase>(&b)?).await?; done() }))
        .route("/api/improve/cases/{id}", delete(|State(e): App, Seg(id): Seg<String>| async move { e.improve.remove(&id); done() }))
        .route("/api/improve", post(|State(e): App, b: Bytes| async move { ok(json!({ "id": e.improve.start(&body::<Start>(&b)?)? })) }))
        .route("/api/improve/stop", post(|State(e): App| async move { e.improve.stop(); done() }))
        .route("/api/improve/{id}/take", post(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { e.improve.take(&id, body::<Files>(&b)?.files)?; e.bridge.push(&Push::Library); done() }))
        .route("/api/improve/{id}/undo", post(|State(e): App, Seg(id): Seg<String>| async move { e.improve.undo(&id)?; e.bridge.push(&Push::Library); done() }))
        .route("/api/update/check", post(|State(e): App| async move { e.updates.check().await?; done() }))
        .route("/api/update/install", post(|State(e): App| async move { e.updates.install()?; done() }))
        .route("/api/update/restart", post(|State(e): App| async move {
            if e.updates.status().stage != Stage::Ready { return Err(user(tr("No new version is ready yet", "ยังไม่มีเวอร์ชันใหม่ที่พร้อมใช้")).into()); }
            app::start_again();
            done()
        }))
        .route("/api/quit", post(|| async { app::QUIT.notify_one(); done() }))
        .route("/api/app", post(|| async { ok(json!({ "said": tokio::task::spawn_blocking(app::make).await?? })) }))
        .route("/api/talks", post(|State(e): App, b: Bytes| async move { let id = e.hosts.start(body::<NewTalk>(&b)?).await?; if e.hosts.first_words(&id).is_ok() && let Err(x) = e.errands.start(What::Cloud { talk: id.clone() }) { e.hosts.not_begun(&id, &format!("{x:#}")); } ok(json!({ "id": id })) }))
        .route("/api/talks/{id}/cloud", put(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { e.hosts.connect(&id, &body::<Say>(&b)?.text)?; done() }))
        .route("/api/talks/fork", post(|State(e): App, b: Bytes| async move { let f: Fork = body(&b)?; ok(json!({ "id": e.hosts.fork(&f.native)? })) }))
        .route("/api/talks/{id}", get(|State(e): App, Seg(id): Seg<String>| async move { e.hosts.bring(&id).await?; let (items, words) = e.hosts.read(&id)?; ok(json!({ "items": items, "words": words })) })
            .delete(|State(e): App, Seg(id): Seg<String>| async move { e.hosts.close(&id); done() }))
        .route("/api/talks/{id}/send", post(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { let s = body::<Say>(&b)?; let text = named::with(&s.text, &s.files)?; e.hosts.bring(&id).await?; e.hosts.send(&id, text)?; done() }))
        .route("/api/talks/{id}/queue", post(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { let s = body::<Say>(&b)?; let text = named::with(&s.text, &s.files)?; e.hosts.bring(&id).await?; e.hosts.queue(&id, text)?; done() }))
        .route("/api/talks/{id}/queue/{which}", post(|State(e): App, Seg((id, which)): Seg<(String, String)>| async move { e.hosts.bring(&id).await?; e.hosts.unqueue(&id, &which, true)?; done() }).delete(|State(e): App, Seg((id, which)): Seg<(String, String)>| async move { e.hosts.unqueue(&id, &which, false)?; done() }))
        .route("/api/talks/{id}/again", post(|State(e): App, Seg(id): Seg<String>| async move { e.hosts.again(&id).await?; done() }))
        .route("/api/talks/{id}/stop", post(|State(e): App, Seg(id): Seg<String>| async move { e.hosts.stop(&id)?; done() }))
        .route("/api/talks/{id}/jobs/{job}/output", get(|State(e): App, Seg((id, job)): Seg<(String, String)>| async move { ok(json!({ "text": e.hosts.printed(&id, &job)? })) }))
        .route("/api/talks/{id}/jobs/{job}/stop", post(|State(e): App, Seg((id, job)): Seg<(String, String)>| async move { e.hosts.stop_job(&id, &job)?; done() }))
        .route("/api/talks/{id}/answer", post(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { e.hosts.answer(&id, body::<Answer>(&b)?)?; done() }))
        .route("/api/talks/{id}/mode", put(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { e.hosts.mode(&id, body::<Set>(&b)?.mode)?; done() }))
        .route("/api/talks/{id}/model", put(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { e.hosts.model(&id, body::<Pick>(&b)?.model)?; done() }))
        .route("/api/talks/{id}/effort", put(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { e.hosts.effort(&id, body::<Effort>(&b)?.effort)?; done() }))
        .route("/api/talks/{id}/go-on", put(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { e.hosts.go_on(&id, body::<On>(&b)?.on)?; done() }))
        .route("/api/talks/{id}/title", put(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { e.hosts.rename(&id, &body::<Say>(&b)?.text)?; done() }))
        .route("/api/talks/{id}/about", put(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { e.hosts.about(&id, &body::<Say>(&b)?.text)?; done() }))
        .route("/api/talks/{id}/parent", put(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { e.hosts.put_under(&id, body::<Under>(&b)?.parent)?; done() }))
        .route("/api/talks/{id}/helpers", put(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { e.hosts.helpers(&id, body::<Helpers>(&b)?.helpers)?; done() }))
        .route("/api/accounts/{id}/calls", get(|Seg(id): Seg<String>, Query(q): Q| async move { ok(calls::list(&accounts::get(&id)?, q.get("folder").map_or("", String::as_str)).await?) }))
        // Servers with models of the person's own, and what one of them has.
        .route("/api/local", get(|Query(q): Q| async move { match q.get("url") { Some(u) => { let url = crate::local::address(u)?; ok([crate::local::Server { name: String::new(), models: crate::local::models(&url).await?, url }]) } None => ok(crate::local::found().await) } }))
        .route("/api/accounts/{id}/local", put(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { let a = accounts::set_local(&id, body(&b)?)?; models::forget(&id); e.bridge.push(&Push::Library); ok(a) }))
        .route("/api/accounts/{id}/models", get(|Seg(id): Seg<String>| async move { ok(models::list(&accounts::get(&id)?).await?) }))
        .route("/api/talks/{id}/terminal", post(|State(e): App, Seg(id): Seg<String>| async move { let line = e.hosts.to_terminal(&id)?; ok(json!({ "opened": accounts::open_terminal(&line)?, "command": line })) }))
        .route("/api/talks/{id}/app", post(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { if body::<Fresh>(&b)?.fresh { e.hosts.new_in_app(&id)?; } else { e.hosts.to_app(&id).await?; } done() }).delete(|State(e): App, Seg(id): Seg<String>| async move { e.hosts.back(&id)?; done() }))
        .route("/api/talks/{id}/seen", post(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { e.hosts.seen(&id, body::<Look>(&b)?.all)?; done() }))
        .route("/api/sessions/{id}/seen", post(|State(e): App, Seg(id): Seg<String>| async move { e.bridge.settle(&id); done() }))
        // What the person types here for a session that is open elsewhere.
        .route("/api/sessions/{id}/send", post(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { let w = body::<Words>(&b)?; e.bridge.say(&id, &named::with(&w.text, &w.files)?, w.after.unwrap_or_else(|| e.bridge.holds(&id))).await?; done() }))
        // Brings the window that it is open in to the front.
        .route("/api/sessions/{id}/show", post(|State(e): App, Seg(id): Seg<String>| async move { let n = e.bridge.sessions().into_iter().find(|n| n.id == id).ok_or_else(|| user(tr("This session is closed", "session นี้ปิดไปแล้ว")))?; ok(json!({ "exact": crate::front::show(&n).await? })) }))
        // Files that a conversation names.
        .route("/api/files/look", post(|State(e): App, b: Bytes| async move { let w: LookUp = body(&b)?; let all = at_work(&e); ok(tokio::task::spawn_blocking(move || w.names.into_iter().take(200).filter_map(|n| named::look(&w.folder, &n, &all).map(|f| (n, f))).collect::<HashMap<_, _>>()).await?) }))
        .route("/api/files/text", get(|State(e): App, Query(q): Q| async move { let (text, cut) = named::read(want(&q, "path")?, &at_work(&e))?; ok(json!({ "text": text, "cut": cut })) }))
        .route("/api/files/media", get(media))
        .route(ATTACH, post(attach))
        .route("/api/files/open", post(|State(e): App, b: Bytes| async move { let w: OpenIt = body(&b)?; ok(json!({ "opened": named::open(&w.path, &w.with, w.line, &at_work(&e))? })) }))
        // A session run from here by its id in Interline, one open elsewhere by its CLI's.
        .route("/api/said/{id}", delete(|State(e): App, Seg(id): Seg<String>| async move { e.bridge.unsay(&id); done() }))
        .route("/api/order", put(|State(e): App, b: Bytes| async move { let o = body::<Order>(&b)?; e.bridge.repin(|m| m.arrange(o.list == Where::Pins, &o.ids)); done() }))
        .route("/api/discord", put(|State(e): App, b: Bytes| async move { e.discord.connect(&body::<Token>(&b)?.token).await?; done() }).delete(|State(e): App| async move { e.discord.forget()?; done() }))
        .route("/api/discord/profile", put(|State(e): App, b: Bytes| async move { e.discord.set_profile(body::<On>(&b)?.on)?; done() }))
        .route("/api/discord/channel/{id}", put(|State(e): App, Seg(id): Seg<String>| async move { e.discord.set_channel(&id).await?; done() }))
        .route("/api/discord/people/{id}", put(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { e.discord.set_level(&id, body::<On>(&b)?.on)?; done() }).delete(|State(e): App, Seg(id): Seg<String>| async move { e.discord.trust(&id, None, false)?; done() }))
        .route("/api/discord/roles/{id}", put(|State(e): App, Seg(id): Seg<String>| async move { e.discord.trust_role(&id, true, false)?; done() }).delete(|State(e): App, Seg(id): Seg<String>| async move { e.discord.trust_role(&id, false, false)?; done() }))
        .route("/api/discord/free", put(|State(e): App, b: Bytes| async move { e.discord.set_free(body::<On>(&b)?.on)?; done() }))
        .route("/api/allowed", post(|State(e): App, b: Bytes| async move { let r: Rule = body(&b)?; crate::allowed::add(&r.folder, &r.rule)?; changed(&e) }).delete(|State(e): App, b: Bytes| async move { let r: Rule = body(&b)?; crate::allowed::remove(&r.folder, &r.rule)?; changed(&e) }))
        .route("/api/discord/folders", put(|State(e): App, b: Bytes| async move { e.discord.set_folders(&body::<Vec<String>>(&b)?)?; done() }))
        .route("/api/discord/threads/{id}", put(|State(e): App, Seg(id): Seg<String>| async move { e.discord.put(&id, false).await?; done() }).delete(|State(e): App, Seg(id): Seg<String>| async move { e.discord.take_out(&id).await?; done() }))
        .route("/api/later/{id}", put(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { e.bridge.hold(&id, body::<Pin>(&b)?.on).await; done() }))
        .route("/api/pins/{id}", put(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { e.bridge.pin(&id, body::<Pin>(&b)?.on); done() }))
        .route("/api/sessions/{id}", get(|State(e): App, Seg(id): Seg<String>| async move {
            let n = e.bridge.sessions().into_iter().find(|n| n.id == id).ok_or_else(|| user(tr("This session is closed", "session นี้ปิดไปแล้ว")))?;
            let a = accounts::full(&n.account)?;
            ok(json!({ "items": tokio::task::spawn_blocking(move || history::read(&a, &n.id, &n.folder)).await?.unwrap_or_default(), "words": "" }))
        }))
        .route("/api/people/me", put(|State(e): App, b: Bytes| async move { let m: Me = body(&b)?; e.people.set_me(m.on, &m.name)?; done() }))
        .route("/api/people/invite", post(|State(e): App, b: Bytes| async move { ok(json!({ "code": e.people.invite(body::<Invited>(&b)?.team).await? })) }))
        .route("/api/people/join", post(|State(e): App, b: Bytes| async move { ok(json!({ "name": e.people.join(&body::<Joined>(&b)?.code).await? })) }))
        .route("/api/people/retry", post(|State(e): App| async move { e.people.retry(); done() }))
        .route("/api/people/knocks/{id}", post(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { e.people.let_in(&id, body::<Yes>(&b)?.yes)?; done() }))
        .route("/api/people/{id}", put(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { e.people.rename(&id, &body::<Named>(&b)?.name)?; done() }).delete(|State(e): App, Seg(id): Seg<String>| async move { e.people.remove(&id)?; done() }))
        .route("/api/teams", post(|State(e): App, b: Bytes| async move { let t: TeamIs = body(&b)?; ok(json!({ "id": e.people.set_team(None, &t.name, t.rights)? })) }))
        .route("/api/teams/{id}", put(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { let t: TeamIs = body(&b)?; e.people.set_team(Some(&id), &t.name, t.rights)?; done() }).delete(|State(e): App, Seg(id): Seg<String>| async move { e.people.drop_team(&id)?; done() }))
        .route("/api/people/{id}/offers/{team}", post(|State(e): App, Seg((id, team)): Seg<(String, String)>, b: Bytes| async move { e.people.take_offer(&id, &team, body::<Yes>(&b)?.yes).await?; done() }))
        .route("/api/teams/{id}/members/{who}", post(|State(e): App, Seg((id, who)): Seg<(String, String)>| async move { e.people.ask_in(&id, &who)?; done() }).delete(|State(e): App, Seg((id, who)): Seg<(String, String)>| async move { e.people.drop_member(&id, &who)?; done() }))
        .route("/api/shares/{id}", put(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { e.people.share(&id, body::<With>(&b)?.with)?; done() }))
        .route("/api/inbox/{id}", post(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { let y: Yes = body(&b)?; e.people.decide(&id, y.yes, &y.note, y.always)?; done() }))
        .route("/api/outbox/{id}", post(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { let y: Yes = body(&b)?; e.people.let_out(&id, y.yes, y.always)?; done() }))
        .route("/api/people/{id}/agents", put(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { e.people.set_agents(&id, body::<On>(&b)?.on)?; done() }))
        .route("/api/peers/{who}/{id}", get(|State(e): App, Seg((who, id)): Seg<(String, String)>, Query(q): Q| async move { ok(e.people.look(&who, &id, q.get("seen").map_or("", String::as_str)).await?) }).post(|State(e): App, Seg((who, id)): Seg<(String, String)>, b: Bytes| async move { let m: Mail = body(&b)?; e.people.write_to(&who, &id, &m.id, &m.text, None).await?; done() }))
        .route("/api/remotes", put(|State(e): App, b: Bytes| async move { let mut r: Remote = body(&b)?; if let Some(p) = &r.path { r.path = Some(git::inspect(p).await.map_or_else(|_| p.clone(), |x| x.root)); } e.remotes.turn_on(r)?; done() })
            .delete(|State(e): App, b: Bytes| async move { e.remotes.turn_off(&body::<Key>(&b)?.key).await?; done() }))
        .route("/api/errands", post(|State(e): App, b: Bytes| async move { ok(e.errands.start(body::<What>(&b)?)?) }))
        .route("/api/errands/{id}", post(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { e.errands.say(&id, body::<Say>(&b)?.text)?; done() }).delete(|State(e): App, Seg(id): Seg<String>| async move { e.errands.end(&id); done() }))
        .route("/api/errands/{id}/answered", post(|State(e): App, Seg(id): Seg<String>| async move { e.errands.answered(&id); done() }))
        .route("/api/remotes/retry", post(|State(e): App, b: Bytes| async move { e.remotes.retry(&body::<Key>(&b)?.key); done() }))
        .route("/api/remotes/first", post(|State(e): App, b: Bytes| async move {
            let key = body::<Key>(&b)?.key;
            let r = e.remotes.list().into_iter().find(|r| r.key == key).ok_or_else(|| user(tr("This remote was not found", "ไม่พบรีโมตนี้")))?;
            let line = accounts::own_command(&["remote", &r.remote.account, r.remote.path.as_deref().unwrap_or("")]);
            e.remotes.after_first(key);
            ok(json!({ "opened": accounts::open_terminal(&line)?, "command": line }))
        }))
        .route("/api/pipelines/check", post(|b: Bytes| async move { ok(library::parse_pipeline("check", &body::<Text>(&b)?.source, Source::Personal)?) }))
        .route("/api/pipelines/{id}", get(|Seg(id): Seg<String>| async move { let source = library::read_source(Kind::Pipelines, &id)?; ok(json!({ "pipeline": library::parse_pipeline(&id, &source, Source::Personal).ok(), "source": source })) })
            .put(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { library::save_source(Kind::Pipelines, &id, &body::<Text>(&b)?.source)?; changed(&e) })
            .delete(|State(e): App, Seg(id): Seg<String>| async move { library::remove_source(Kind::Pipelines, &id)?; changed(&e) }))
        .route("/api/roles/{id}", get(|Seg(id): Seg<String>| async move { ok(json!({ "source": library::read_source(Kind::Roles, &id)? })) })
            .put(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { library::save_source(Kind::Roles, &id, &body::<Text>(&b)?.source)?; changed(&e) })
            .delete(|State(e): App, Seg(id): Seg<String>| async move { library::remove_source(Kind::Roles, &id)?; changed(&e) }))
        .route("/api/rules", get(|| async { ok(json!({ "source": std::fs::read_to_string(at("rules.md")).unwrap_or_default() })) })
            .put(|b: Bytes| async move { write_atomic(&at("rules.md"), &body::<Text>(&b)?.source)?; done() }))
        .route("/api/accounts", post(|State(e): App, b: Bytes| async move { let n: NewAccount = body(&b)?; let a = accounts::add(n.agent, &n.label, n.billing, n.local)?; e.bridge.push(&Push::Library); ok(a) }))
        .route("/api/assistants", post(|State(e): App, b: Bytes| async move { let a = accounts::set_assistant(None, body(&b)?).await?; accounts::read_shell(std::slice::from_ref(&a)).await; e.bridge.push(&Push::Library); ok(a) }))
        .route("/api/assistants/models", post(|b: Bytes| async move {
            let w: Service = body(&b)?;
            // The key that is typed, the variable that is named, or what an assistant has already. That one only goes to where it is for.
            let has = w.id.as_deref().map(accounts::get).transpose()?.filter(|a| a.api.as_ref().is_some_and(|p| crate::assistant::address(&w.url).is_ok_and(|u| u == p.url)));
            let key = match (w.key.as_deref().map(str::trim).filter(|k| !k.is_empty()), w.var.as_deref().map(str::trim).filter(|v| !v.is_empty())) {
                (Some(k), _) => Some(crate::keys::checked(k)?.to_string()),
                (None, Some(v)) => accounts::look_up(v).await?,
                (None, None) => match &has { Some(a) => crate::assistant::key(a).await, None => None },
            };
            let (url, models) = crate::assistant::look(&w.url, key.as_deref()).await?;
            ok(json!({ "url": url, "models": models }))
        }))
        .route("/api/assistants/{id}", put(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { let a = accounts::set_assistant(Some(&id), body(&b)?).await?; accounts::read_shell(std::slice::from_ref(&a)).await; models::forget(&id); e.bridge.push(&Push::Library); ok(a) }))
        .route("/api/accounts/{id}", delete(|State(e): App, Seg(id): Seg<String>| async move {
            for r in e.remotes.list().into_iter().filter(|r| r.remote.account == id) { e.remotes.turn_off(&r.key).await?; }
            if accounts::get(&id).is_ok_and(|a| a.agent == Agent::Assistant) { crate::keys::forget(&id).await; crate::assistant::forget(&id); }
            accounts::remove(&id)?;
            changed(&e)
        }).put(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move {
            let n: Auth = body(&b)?;
            let a = accounts::set_auth(&id, n.billing, n.var.as_deref())?;
            accounts::read_shell(std::slice::from_ref(&a)).await;
            e.remotes.restart(&id);
            models::forget(&id);
            e.limits.forget(&id);
            changed(&e)
        }))
        .route("/api/accounts/{id}/limits", post(|State(e): App, Seg(id): Seg<String>| async move { e.limits.read(&accounts::get(&id)?).await?; done() }))
        .route("/api/accounts/{id}/status", get(|Seg(id): Seg<String>| async move { ok(accounts::status(&accounts::get(&id)?).await) }))
        .route("/api/accounts/{id}/login", post(|Seg(id): Seg<String>| async move { let line = accounts::own_command(&["login", &accounts::get(&id)?.id]); ok(json!({ "opened": accounts::open_terminal(&line)?, "command": line })) }))
        .route("/api/accounts/{id}/update", post(|Seg(id): Seg<String>| async move { let a = accounts::get(&id)?; accounts::update_agy(&a).await?; models::forget(&id); done() }))
        .route("/api/accounts/{id}/hook", put(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { let a = accounts::full(&id)?; crate::heed::set(&a, body::<On>(&b)?.on).await?; changed(&e) }))
        .route("/api/accounts/{id}/bridge", put(|State(e): App, Seg(id): Seg<String>, b: Bytes| async move { accounts::set_bridge(&accounts::full(&id)?, body::<On>(&b)?.on).await?; changed(&e) }))
        .route("/api/accounts/{id}/kit/plugins", get(|Seg(id): Seg<String>| async move { ok(plugins::shop(&accounts::full(&id)?).await?) }).post(|Seg(id): Seg<String>, b: Bytes| async move { let d: Deed<plugins::Do> = body(&b)?; plugins::act(&accounts::full(&id)?, &d.id, d.what).await?; done() }))
        .route("/api/accounts/{id}/kit/markets", post(|Seg(id): Seg<String>, b: Bytes| async move { let d: Deed<plugins::DoMarket> = body(&b)?; plugins::market(&accounts::full(&id)?, &d.id, d.what).await?; done() }))
        .route("/api/accounts/{id}/kit/connectors", get(|Seg(id): Seg<String>| async move { let a = accounts::full(&id)?; ok(json!({ "connectors": connectors::list(&a).await?, "missing": accounts::missing(&a) })) })
            .post(|Seg(id): Seg<String>, b: Bytes| async move { let a = accounts::full(&id)?; connectors::add(&a, &body(&b)?).await?; accounts::read_shell(std::slice::from_ref(&a)).await; ok(json!({ "missing": accounts::missing(&a) })) })
            .put(|Seg(id): Seg<String>, b: Bytes| async move { let s: SwitchName = body(&b)?; connectors::switch(&accounts::full(&id)?, &s.name, s.on).await?; done() })
            .delete(|Seg(id): Seg<String>, b: Bytes| async move { connectors::remove(&accounts::full(&id)?, &body::<Named>(&b)?.name).await?; done() }))
        .route("/api/accounts/{id}/kit/connectors/check", post(|Seg(id): Seg<String>| async move { let a = accounts::full(&id)?; accounts::read_shell(std::slice::from_ref(&a)).await; ok(json!({ "connectors": connectors::check(&a).await?, "missing": accounts::missing(&a) })) }))
        .route("/api/accounts/{id}/kit/connectors/login", post(|Seg(id): Seg<String>, b: Bytes| async move { let line = accounts::own_command(&["connect", &accounts::full(&id)?.id, &body::<Named>(&b)?.name]); ok(json!({ "opened": accounts::open_terminal(&line)?, "command": line })) }))
        .route("/api/accounts/{id}/kit/{kind}", get(|Seg((id, kind)): Seg<(String, files::Kind)>| async move { ok(files::list(kind, &accounts::full(&id)?).await?) })
            .put(|Seg((id, kind)): Seg<(String, files::Kind)>, b: Bytes| async move { let (a, d): (_, Draft) = (accounts::full(&id)?, body(&b)?); ok(json!({ "path": match d.path { Some(p) => { files::save(kind, &a, &p, &d.source).await?; p } None => files::create(kind, &a, d.name.trim(), &d.source)? } })) })
            .delete(|Seg((id, kind)): Seg<(String, files::Kind)>, b: Bytes| async move { ok(json!({ "kept": files::remove(kind, &accounts::full(&id)?, &body::<Entry>(&b)?.path).await? })) }))
        .route("/api/accounts/{id}/kit/{kind}/open", post(|Seg((id, kind)): Seg<(String, files::Kind)>, b: Bytes| async move { ok(files::open(kind, &accounts::full(&id)?, &body::<Entry>(&b)?.path).await?) }))
        .route("/api/accounts/{id}/kit/{kind}/switch", post(|Seg((id, kind)): Seg<(String, files::Kind)>, b: Bytes| async move { let s: Switch = body(&b)?; files::switch(kind, &accounts::full(&id)?, &s.path, s.on).await?; done() }))
        .route("/api/accounts/{id}/kit/{kind}/copy", post(|Seg((id, kind)): Seg<(String, files::Kind)>, b: Bytes| async move { let (a, c): (_, Copy) = (accounts::full(&id)?, body(&b)?); for t in &c.to { files::copy(kind, &a, &c.path, &accounts::full(t)?).await?; } done() }))
        .route("/api/accounts/{id}/pair", post(|Seg(id): Seg<String>| async move { ok(remote::pair(&accounts::get_for(&id, Agent::Codex)?).await?) }))
        .route("/api/projects", put(|State(e): App, b: Bytes| async move { let mut p: Project = body(&b)?; p.path = git::inspect(&from_home(&p.path)).await?.root; let path = p.path.clone(); library::save_project(p)?; e.bridge.push(&Push::Library); ok(json!({ "path": path })) })
            .delete(|State(e): App, b: Bytes| async move {
                let path = body::<At>(&b)?.path;
                for r in e.remotes.list().into_iter().filter(|r| r.remote.path.as_ref() == Some(&path)) { e.remotes.turn_off(&r.key).await?; }
                library::remove_project(&path)?;
                changed(&e)
            }))
        .route("/api/projects/found", get(|| async { ok(tokio::task::spawn_blocking(crate::found::projects).await?) }))
        .route("/api/folders", get(folders).post(|b: Bytes| async move { ok(json!({ "path": new_folder(&body::<NewFolder>(&b)?).await? })) }))
        .fallback(page)
        .layer(middleware::from_fn(move |r: Request, n: Next| guard(port, r, n)))
        .with_state(all)
}

/// Sizes of what both CLIs and Interline keep. Measured on request, since it reads every folder.
async fn disk_report() -> Reply {
    let all = accounts::load()?;
    let homes = disk::sizes(all.iter().map(accounts::home).collect()).await;
    let old = at("worktrees");
    let own = disk::sizes(vec![at("history.json"), at("runs"), at("helpers"), old.clone()]).await;
    ok(json!({ "accounts": all.iter().zip(homes).map(|(a, mb)| (a.id.clone(), mb)).collect::<HashMap<_, _>>(), "interlineMb": own[..3].iter().sum::<u64>(), "oldMb": if old.exists() { own[3] } else { 0 }, "oldPath": old }))
}

/// Where sessions and helpers work, with the repository around each.
fn at_work(e: &All) -> Vec<PathBuf> {
    let mut all: Vec<PathBuf> = e.hosts.list().into_iter().map(|t| t.folder).chain(e.bridge.sessions().into_iter().map(|n| n.folder)).chain(e.bridge.asks().into_iter().map(|a| a.folder)).map(PathBuf::from).collect();
    all.sort(); all.dedup();
    all.into_iter().map(|p| p.ancestors().find(|a| a.join(".git").exists()).map_or(p.clone(), Path::to_path_buf)).collect()
}
async fn media(State(e): App, Query(q): Q, h: HeaderMap) -> Result<Response, Fail> {
    // Another website could not read it, but it could show it.
    if h.get("sec-fetch-site").is_some_and(|s| s != "same-origin" && s != "none") { return Ok(StatusCode::FORBIDDEN.into_response()); }
    let (path, range) = (want(&q, "path")?.to_string(), h.get(header::RANGE).and_then(|r| r.to_str().ok()).map(String::from));
    let all = at_work(&e);
    let p = tokio::task::spawn_blocking(move || named::part(&path, range.as_deref(), &all)).await??;
    let to = p.from + p.bytes.len() as u64;
    let mut r = (if p.part { StatusCode::PARTIAL_CONTENT } else { StatusCode::OK }, [(header::CONTENT_TYPE, p.kind), (header::ACCEPT_RANGES, "bytes"), (header::CACHE_CONTROL, "no-cache"), (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        // A drawing can hold a script. Opened by itself it gets nothing to work with.
        (header::CONTENT_SECURITY_POLICY, "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:")], p.bytes).into_response();
    if p.part { r.headers_mut().insert(header::CONTENT_RANGE, format!("bytes {}-{}/{}", p.from, to.saturating_sub(1), p.all).parse()?); }
    Ok(r)
}

/// Takes a file as it is, piece by piece, for one can be larger than what should be in memory.
async fn attach(Query(q): Q, b: axum::body::Body) -> Reply {
    use futures_util::StreamExt;
    use tokio::io::AsyncWriteExt;
    let to = named::place_for(q.get("name").map_or("", String::as_str))?;
    let write = async {
        let (mut f, mut parts, mut size) = (tokio::fs::File::create(&to).await?, b.into_data_stream(), 0);
        while let Some(p) = parts.next().await {
            let p = p?;
            size += p.len() as u64;
            if size > named::MOST_ATTACHED { return Err(user(tr("The file is over 500 MB. You can put its path in the message instead", "ไฟล์ใหญ่เกิน 500 MB ใส่ path ของไฟล์ในข้อความแทนได้"))); }
            f.write_all(&p).await?;
        }
        f.flush().await?;
        if size == 0 { return Err(user(tr("This file is empty", "ไฟล์นี้ว่างเปล่า"))); }
        Ok(())
    };
    let r: anyhow::Result<()> = write.await;
    if let Err(e) = r { let _ = tokio::fs::remove_file(&to).await; return Err(e.into()); }
    ok(json!({ "path": to }))
}
const ATTACH: &str = "/api/files/attach";
/// This server can run commands, so another website must not be able to reach it through the browser.
async fn guard(port: u16, req: Request, next: Next) -> Response {
    let refuse = |code, msg: &str| (code, Json(json!({ "error": msg }))).into_response();
    let h = req.headers();
    let get = |k| h.get(k).and_then(|v| v.to_str().ok());
    let ours = |host: &str| host == format!("127.0.0.1:{port}") || host == format!("localhost:{port}");
    if !get(header::HOST).is_some_and(ours) { return refuse(StatusCode::FORBIDDEN, tr("wrong host", "host ไม่ถูกต้อง")); }
    if h.contains_key(header::ORIGIN) && !get(header::ORIGIN).and_then(|o| o.strip_prefix("http://")).is_some_and(ours) { return refuse(StatusCode::FORBIDDEN, tr("wrong origin", "origin ไม่ถูกต้อง")); }
    if req.method() != Method::GET && !get(header::CONTENT_TYPE).is_some_and(|c| c.starts_with("application/json") || c == "application/octet-stream" && req.uri().path() == ATTACH) { return refuse(StatusCode::UNSUPPORTED_MEDIA_TYPE, tr("JSON is needed", "ต้องส่งเป็น JSON")); }
    next.run(req).await
}

async fn state(State(e): App) -> Reply {
    let mut v = serde_json::to_value(library::load(None))?;
    let more = json!({ "home": *HOME, "userHome": user_home(), "editors": named::editors(), "allowed": crate::allowed::load(), "asks": e.bridge.asks(), "runs": e.bridge.runs(), "sessions": e.bridge.sessions(), "talks": e.hosts.list(), "people": e.people.view(), "discord": e.discord.view(), "habits": crate::habits::all(), "pins": e.bridge.pins(), "order": e.bridge.order(), "later": e.bridge.later(), "hooks": accounts::load()?.iter().filter(|a| crate::heed::installed(a)).map(|a| a.id.clone()).collect::<Vec<_>>(), "said": e.bridge.unread(), "limits": e.limits.all(), "accounts": accounts::load()?, "projects": library::load_projects(), "remotes": e.remotes.list(), "errands": e.errands.list(), "settings": e.bridge.settings(), "memory": e.bridge.memory.snapshot(), "mac": cfg!(target_os = "macos"), "windows": cfg!(windows), "version": update::VERSION, "update": e.updates.status(), "improve": e.improve.all(), "app": { "running": app::running(), "made": app::made() } });
    if let (Value::Object(a), Value::Object(b)) = (&mut v, more) { a.extend(b); }
    Ok(Json(v))
}

/// Tells the memory watcher that a page is open, for as long as the stream lives.
struct Viewer(Arc<All>);
impl Drop for Viewer { fn drop(&mut self) { self.0.bridge.memory.viewer(false); } }
async fn live(State(e): App) -> Response {
    let rx = e.bridge.subscribe();
    e.bridge.memory.viewer(true);
    let stream = futures_util::stream::unfold((rx, Viewer(e), true), |(mut rx, v, first)| async move {
        let chunk = if first { ": ok\n\n".to_string() } else {
            tokio::select! {
                m = rx.recv() => match m {
                    Ok(s) => format!("data: {s}\n\n"),
                    // This page fell behind. Dropping the stream makes it reconnect and read everything fresh.
                    Err(RecvError::Lagged(_) | RecvError::Closed) => return None,
                },
                () = tokio::time::sleep(std::time::Duration::from_secs(25)) => ": \n\n".into(),
            }
        };
        Some((Ok::<_, Infallible>(chunk), (rx, v, false)))
    });
    ([(header::CONTENT_TYPE, "text/event-stream"), (header::CACHE_CONTROL, "no-store")], Body::from_stream(stream)).into_response()
}

/// `~/code/app`, the way people write it.
fn from_home(p: &str) -> String { p.trim().strip_prefix("~/").or_else(|| p.trim().strip_prefix("~\\")).map_or_else(|| p.trim().into(), |r| user_home().join(r).to_string_lossy().into_owned()) }

#[derive(Deserialize)]
struct NewFolder { parent: String, name: String, #[serde(default)] git: bool }
async fn new_folder(n: &NewFolder) -> Result<PathBuf> {
    let (parent, name) = (PathBuf::from(from_home(&n.parent)), n.name.trim());
    if !parent.is_absolute() || !parent.is_dir() { return Err(user(say!("The folder {} was not found", "ไม่พบโฟลเดอร์ {}", parent.display()))); }
    if name.is_empty() || name.len() > 200 || name.starts_with('.') || name.contains(|c: char| c == '/' || c == '\\' || c == ':' || c.is_control()) { return Err(user(tr("A folder's name cannot be empty, start with a dot, or have / \\ : in it", "ชื่อโฟลเดอร์ต้องไม่ว่าง ไม่ขึ้นต้นด้วยจุด และไม่มี / \\ :"))); }
    let path = parent.join(name);
    if path.exists() { return Err(user(say!("{name} is already there. Pick it from the list, or use another name", "มี {name} อยู่แล้ว เลือกจากรายการได้เลย หรือใช้ชื่ออื่น"))); }
    std::fs::create_dir(&path).map_err(|e| user(say!("Could not make {}: {e}", "สร้าง {} ไม่ได้: {e}", path.display())))?;
    if n.git && let Err(e) = git::init(&path).await { let _ = std::fs::remove_dir(&path); return Err(user(say!("Could not start git, so the folder was not made: {e}", "เริ่ม git ไม่ได้ จึงยังไม่ได้สร้างโฟลเดอร์: {e}"))); }
    Ok(path)
}
async fn folders(Query(q): Q) -> Reply {
    let path = q.get("path").filter(|p| !p.is_empty()).map_or_else(user_home, Into::into);
    if !path.is_absolute() || !path.is_dir() { return Err(user(say!("The folder {} was not found", "ไม่พบโฟลเดอร์ {}", path.display())).into()); }
    let mut all: Vec<_> = std::fs::read_dir(&path).map_err(|_| user(tr("You are not allowed to read this folder", "ไม่มีสิทธิ์อ่านโฟลเดอร์นี้")))?.flatten()
        .filter(|d| d.path().is_dir()).filter_map(|d| d.file_name().into_string().ok()).filter(|n| !n.starts_with('.')).collect();
    all.sort_by_key(|n| n.to_lowercase());
    let is_repo = |p: &Path| p.join(".git").exists();
    ok(json!({ "path": path, "parent": path.parent(), "git": is_repo(&path), "folders": all.iter().map(|n| { let p = path.join(n); json!({ "name": n, "git": is_repo(&p), "path": p }) }).collect::<Vec<_>>() }))
}

async fn page(method: Method, uri: Uri) -> Response {
    if uri.path().starts_with("/api/") || method != Method::GET { return (StatusCode::NOT_FOUND, Json(json!({ "error": tr("There is no such command", "ไม่มีคำสั่งนี้") }))).into_response(); }
    let name = uri.path().trim_start_matches('/');
    let Some(f) = WEB.get_file(name).or_else(|| WEB.get_file("index.html")) else { return StatusCode::NOT_FOUND.into_response() };
    let kind = match f.path().extension().and_then(|e| e.to_str()) { Some("html") => "text/html; charset=utf-8", Some("js") => "text/javascript", Some("css") => "text/css", Some("woff2") => "font/woff2", Some("svg") => "image/svg+xml", _ => "application/octet-stream" };
    let mut h = HeaderMap::new();
    for (k, v) in [(header::CONTENT_TYPE, kind), (header::X_CONTENT_TYPE_OPTIONS, "nosniff"), (header::REFERRER_POLICY, "no-referrer"),
        (header::CONTENT_SECURITY_POLICY, "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; frame-ancestors 'none'")] { h.insert(k, header::HeaderValue::from_static(v)); }
    // The page knows its language before it draws anything.
    if kind.starts_with("text/html") && crate::lang::thai() { return (h, f.contents_utf8().unwrap_or_default().replace("lang=\"en\"", "lang=\"th\"")).into_response(); }
    (h, f.contents()).into_response()
}
