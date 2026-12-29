//! The line between two computers. It is encrypted from end to end, and each side is known by its key: the id of a person is that key.
use super::{Offer, Book, Knock, Member, Note, Peer, People, Rights, Shown, Team, tidy};
use crate::bridge::now;
use crate::error::user;
use crate::lang::tr;
use crate::paths::at;
use crate::types::Item;
use anyhow::{Context, Result, anyhow, bail};
use iroh::endpoint::{Connection, presets};
use iroh::{Endpoint, EndpointAddr, SecretKey};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

const ALPN: &[u8] = b"interline/people/1";
const MOST: usize = 8 * 1024 * 1024;
/// How long an answer is held back while there is nothing new to tell.
const HOLD: Duration = Duration::from_secs(25);

/// What an invitation holds. It is good for one use, and still has to be confirmed.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Code { #[serde(rename = "a")] pub addr: Value, #[serde(rename = "s")] pub secret: String, #[serde(rename = "n")] pub name: String, #[serde(rename = "t", default, skip_serializing_if = "Option::is_none")] pub team: Option<String>, #[serde(rename = "m", default, skip_serializing_if = "Option::is_none")] pub team_name: Option<String> }
const SIGN: &str = "interline-";
impl Code {
    fn write(&self) -> Result<String> { Ok(format!("{SIGN}{}", b64(serde_json::to_string(self)?.as_bytes()))) }
    pub fn read(s: &str) -> Result<Code> {
        let s: String = s.split_whitespace().collect();
        s.strip_prefix(SIGN).and_then(unb64).and_then(|b| serde_json::from_slice(&b).ok()).ok_or_else(|| user(tr("This is not a whole invitation. Copy all of it", "รหัสเชิญไม่ครบหรือไม่ถูกต้อง คัดลอกมาให้ครบ")))
    }
    pub fn peer(&self) -> Result<String> { Ok(place(&self.addr)?.id.to_string()) }
}
const ABC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
fn b64(b: &[u8]) -> String {
    b.chunks(3).flat_map(|c| { let n = u32::from(c[0]) << 16 | u32::from(*c.get(1).unwrap_or(&0)) << 8 | u32::from(*c.get(2).unwrap_or(&0)); (0..=c.len()).map(move |i| ABC[(n >> (18 - 6 * i) & 63) as usize] as char) }).collect()
}
fn unb64(s: &str) -> Option<Vec<u8>> {
    let v = s.bytes().map(|c| ABC.iter().position(|a| *a == c).map(|i| i as u32)).collect::<Option<Vec<_>>>()?;
    Some(v.chunks(4).flat_map(|c| { let n = c.iter().enumerate().fold(0, |n, (i, x)| n | x << (18 - 6 * i)); (0..c.len().saturating_sub(1)).map(move |i| (n >> (16 - 8 * i)) as u8).collect::<Vec<_>>() }).collect())
}
fn place(v: &Value) -> Result<EndpointAddr> { serde_json::from_value(v.clone()).context("the address of the other computer") }

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase", tag = "ask")]
enum Ask { Join { secret: String, name: String, addr: Value }, News { addr: Value, seen: String }, Read { session: String, seen: String }, Say { session: String, id: String, text: String, /** The name of the CLI, when an agent wrote it and not the person. */ #[serde(default, skip_serializing_if = "Option::is_none")] agent: Option<String> }, /** The answer to an offer of a team. */ Enter { team: String, yes: bool } }
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase", tag = "is")]
enum Reply { News { seen: String, sessions: Vec<Shown>, mine: Vec<Note>, teams: Vec<Team>, /** Older ones do not send it. */ #[serde(default)] offers: Vec<Offer> }, Talk { seen: String, items: Vec<Item>, words: String }, Same, Done, /** `wait` when the other person has yet to decide. */ No { why: String, #[serde(default)] wait: bool } }

struct Up { end: Endpoint, stop: CancellationToken, /** One for each person there is a line to. */ lines: BTreeMap<String, CancellationToken> }
#[derive(Default)]
pub struct Net { up: Mutex<Option<Up>>, id: Mutex<Option<String>>, conns: Mutex<HashMap<String, Connection>>, error: Mutex<Option<String>>, turn: tokio::sync::Mutex<()>, again: tokio::sync::Notify }
/// Without the servers in between, for two on one computer. Only the tests use it.
fn near() -> bool { std::env::var("INTERLINE_PEERS").is_ok_and(|v| v == "local") }

fn key() -> Result<SecretKey> {
    let f = at("people.key");
    if let Ok(s) = std::fs::read_to_string(&f) && let Some(b) = unb64(s.trim()).and_then(|b| <[u8; 32]>::try_from(b).ok()) { return Ok(SecretKey::from_bytes(&b)); }
    let k = SecretKey::generate();
    super::private("people.key", &b64(&k.to_bytes()))?;
    Ok(k)
}
impl Net {
    pub fn id(&self) -> Option<String> { self.id.lock().unwrap().clone() }
    pub fn error(&self) -> Option<String> { self.error.lock().unwrap().clone() }
    pub fn ready(&self) -> bool { self.up.lock().unwrap().is_some() }
    fn take(&self) -> Option<Up> { self.up.lock().unwrap().take() }
    fn end(&self) -> Result<Endpoint> { self.up.lock().unwrap().as_ref().map(|u| u.end.clone()).ok_or_else(|| user(tr("There is no line to others at the moment", "ตอนนี้ยังเชื่อมกับคนอื่นไม่ได้"))) }
    pub async fn addr(&self) -> Result<Value> {
        let e = self.end()?;
        // An invitation without a way in is of no use, so the way is waited for.
        if !near() { tokio::time::timeout(Duration::from_secs(10), e.online()).await.map_err(|_| user(tr("Could not reach the servers that bring two computers together. Check the internet", "ติดต่อเซิร์ฟเวอร์ที่ช่วยเชื่อมสองเครื่องไม่ได้ ตรวจอินเทอร์เน็ต")))?; }
        Ok(serde_json::to_value(e.addr())?)
    }
    pub fn code(&self, c: &Code) -> Result<String> { c.write() }
    pub async fn join(&self, c: &Code, name: &str) -> Result<()> {
        let end = self.end()?;
        let conn = tokio::time::timeout(Duration::from_secs(20), end.connect(place(&c.addr)?, ALPN)).await.ok().and_then(Result::ok).ok_or_else(|| user(tr("Could not reach the other computer. Interline has to be open there", "ติดต่ออีกเครื่องไม่ได้ เครื่องนั้นต้องเปิด Interline อยู่")))?;
        match call(&conn, &Ask::Join { secret: c.secret.clone(), name: name.into(), addr: serde_json::to_value(end.addr())? }).await? {
            Reply::Done => Ok(()),
            _ => Err(user(tr("This invitation was used already, or is too old. Ask for a new one", "รหัสเชิญนี้ใช้ไปแล้วหรือหมดอายุ ขอใหม่จากเพื่อน"))),
        }
    }
    fn line(&self, peer: &str) -> Result<Connection> { self.conns.lock().unwrap().get(peer).cloned().ok_or_else(|| user(tr("The other computer is not online", "อีกเครื่องไม่ได้ออนไลน์อยู่"))) }
}
async fn call(c: &Connection, a: &Ask) -> Result<Reply> {
    let work = async {
        let (mut tx, mut rx) = c.open_bi().await?;
        tx.write_all(&serde_json::to_vec(a)?).await?;
        tx.finish()?;
        anyhow::Ok(serde_json::from_slice(&rx.read_to_end(MOST).await?)?)
    };
    tokio::time::timeout(HOLD + Duration::from_secs(15), work).await.map_err(|_| anyhow!("no answer"))?
}
fn mark(v: &impl Serialize) -> String { let mut h = DefaultHasher::new(); serde_json::to_string(v).unwrap_or_default().hash(&mut h); format!("{:x}", h.finish()) }

impl People {
    /// Opens the line when it is on, and keeps one to everyone who is known.
    pub fn follow(self: &Arc<Self>) {
        let me = self.clone();
        tokio::spawn(async move {
            let _one = me.net.turn.lock().await;
            let on = me.book().on;
            if on && !me.net.ready() {
                let r = me.open().await;
                *me.net.error.lock().unwrap() = r.err().map(|e| format!("{e:#}"));
                me.push();
            } else if !on && let Some(u) = me.net.take() {
                u.stop.cancel();
                me.net.conns.lock().unwrap().clear(); me.peers.lock().unwrap().clear();
                let _ = tokio::time::timeout(Duration::from_secs(2), u.end.close()).await;
                me.push();
            }
            me.lines();
        });
    }
    async fn open(self: &Arc<Self>) -> Result<()> {
        let k = key()?;
        *self.net.id.lock().unwrap() = Some(k.public().to_string());
        let b = if near() { Endpoint::builder(presets::Minimal).relay_mode(iroh::RelayMode::Disabled).bind_addr("127.0.0.1:0").map_err(|e| anyhow!("{e:#}"))? } else { Endpoint::builder(presets::N0) };
        let end = b.secret_key(k).alpns(vec![ALPN.to_vec()]).bind().await.map_err(|e| anyhow!("{e:#}"))?;
        let stop = CancellationToken::new();
        *self.net.up.lock().unwrap() = Some(Up { end: end.clone(), stop: stop.clone(), lines: BTreeMap::new() });
        let me = self.clone();
        tokio::spawn(async move {
            // Someone unknown gets one question, and there is only so much room for them.
            let strangers = Arc::new(tokio::sync::Semaphore::new(16));
            loop {
                let c = tokio::select! { () = stop.cancelled() => return, c = end.accept() => match c { Some(c) => c, None => return } };
                let (me, strangers, stop) = (me.clone(), strangers.clone(), stop.clone());
                tokio::spawn(async move {
                    let Ok(room) = strangers.try_acquire_owned() else { return };
                    let Ok(Ok(c)) = tokio::time::timeout(Duration::from_secs(10), c).await else { return };
                    tokio::select! { () = stop.cancelled() => {} () = me.host(&c, room) => {} }
                    c.close(0u32.into(), b"");
                });
            }
        });
        Ok(())
    }
    fn lines(self: &Arc<Self>) {
        let want = self.book().peers(&self.net.id().unwrap_or_default());
        let mut up = self.net.up.lock().unwrap();
        let Some(u) = up.as_mut() else { return };
        u.lines.retain(|p, t| want.contains(p) || { t.cancel(); self.net.conns.lock().unwrap().remove(p); self.peers.lock().unwrap().remove(p); false });
        for p in want { u.lines.entry(p.clone()).or_insert_with(|| { let t = u.stop.child_token(); tokio::spawn(self.clone().keep(p, u.end.clone(), t.clone())); t }); }
    }
    /// Stays in touch with one person: what they show here, and what became of the messages to them.
    async fn keep(self: Arc<Self>, peer: String, end: Endpoint, stop: CancellationToken) {
        let mut pause = 2;
        while !stop.is_cancelled() {
            let r = tokio::select! { () = stop.cancelled() => return, r = self.talk_with(&peer, &end, &mut pause) => r };
            self.net.conns.lock().unwrap().remove(&peer);
            let why = r.err().filter(|e| e.is::<crate::error::UserError>()).map(|e| format!("{e:#}")).unwrap_or_default();
            { let mut all = self.peers.lock().unwrap(); let p = all.entry(peer.clone()).or_default(); (p.online, p.why) = (false, why); }
            self.push();
            tokio::select! { () = stop.cancelled() => return, () = self.net.again.notified() => {} () = tokio::time::sleep(Duration::from_secs(pause)) => {} }
            pause = (pause * 2).min(60);
        }
    }
    async fn talk_with(self: &Arc<Self>, peer: &str, end: &Endpoint, pause: &mut u64) -> Result<()> {
        let to = match self.book().addr_of(peer).map(|a| place(&a)) { Some(Ok(a)) if a.id.to_string() == peer => a, _ => EndpointAddr::new(peer.parse().map_err(|e| anyhow!("{e:?}"))?) };
        let c = tokio::time::timeout(Duration::from_secs(20), end.connect(to, ALPN)).await?.map_err(|e| anyhow!("{e:#}"))?;
        self.net.conns.lock().unwrap().insert(peer.into(), c.clone());
        let mut seen = String::new();
        loop {
            match call(&c, &Ask::News { addr: serde_json::to_value(end.addr())?, seen: seen.clone() }).await? {
                Reply::News { seen: s, sessions, mine, teams, offers } => {
                    (seen, *pause) = (s, 2);
                    self.heard_teams(peer, teams)?;
                    let sessions = sessions.into_iter().take(200).map(|mut s| { s.title = tidy(&s.title); s }).collect();
                    let offers = { let b = self.book(); offers.into_iter().filter(|o| o.id.len() <= 64 && !b.teams.iter().any(|t| t.id == o.id)).take(20).map(|o| Offer { name: tidy(&o.name), ..o }).collect() };
                    { let mut all = self.peers.lock().unwrap(); *all.entry(peer.into()).or_default() = Peer { online: true, why: String::new(), sessions, mine, offers }; }
                    self.push();
                }
                Reply::Same => {}
                Reply::No { wait, .. } => { if wait { *pause = (*pause).min(4); } else { self.shut_out(peer)?; } return Err(user(if wait { tr("Waiting to be let in", "รออีกฝ่ายยืนยัน") } else { tr("They have removed you, or not let you in", "อีกฝ่ายเอาคุณออก หรือยังไม่ได้รับคุณ") })); }
                _ => bail!("an answer that makes no sense"),
            }
        }
    }
    /// The one who runs a team says who is in it. Only a team that was joined from here is taken over.
    fn heard_teams(self: &Arc<Self>, peer: &str, teams: Vec<Team>) -> Result<()> {
        let old = self.book();
        let mut new = old.clone();
        heard(&mut new, peer, &self.net.id().unwrap_or_default(), teams);
        if new.teams != old.teams || new.joining.len() != old.joining.len() { self.edit(|b| { (b.teams, b.joining, b.shares) = (new.teams, new.joining, new.shares); Ok(()) })?; }
        Ok(())
    }

    async fn host(self: &Arc<Self>, c: &Connection, room: tokio::sync::OwnedSemaphorePermit) {
        let peer = c.remote_id().to_string();
        // The room is for strangers, and is given back once this is someone who is known.
        let mut room = Some(room);
        loop {
            let known = self.book().knows(&peer);
            if known { drop(room.take()); }
            let next = tokio::time::timeout(Duration::from_secs(if known { 120 } else { 15 }), c.accept_bi()).await;
            let Ok(Ok((mut tx, mut rx))) = next else { return };
            let (me, peer) = (self.clone(), peer.clone());
            let work = async move {
                let limit = if known { 64 * 1024 } else { 8 * 1024 };
                let Ok(Ok(b)) = tokio::time::timeout(Duration::from_secs(20), rx.read_to_end(limit)).await else { return };
                let r = match serde_json::from_slice(&b) { Ok(a) => me.answer(&peer, a).await, Err(_) => Reply::No { why: "not understood".into(), wait: false } };
                if let Ok(b) = serde_json::to_vec(&r) && b.len() <= MOST { let _ = tx.write_all(&b).await; let _ = tx.finish(); }
            };
            if known { tokio::spawn(work); continue; }
            // Nothing more until this one is let in, and then on a new line.
            work.await;
            let _ = tokio::time::timeout(Duration::from_secs(5), c.closed()).await;
            return;
        }
    }
    async fn answer(self: &Arc<Self>, peer: &str, a: Ask) -> Reply {
        let no = |why: &str| Reply::No { why: why.into(), wait: false };
        if let Ask::Join { secret, name, addr } = a { return self.knock(peer, &secret, &name, &addr); }
        // Asked anew for every question, so that someone who is taken out is out at once.
        let b = self.book();
        if !b.knows(peer) { return Reply::No { why: "unknown".into(), wait: b.knocks.iter().any(|k| k.id == peer) }; }
        let since = tokio::time::Instant::now();
        match a {
            Ask::Join { .. } => no("unknown"),
            Ask::News { addr, seen } => {
                if place(&addr).is_ok_and(|a| a.id.to_string() == peer) && b.addr_of(peer).as_ref() != Some(&addr) { let _ = self.edit(|b| { for p in b.people.iter_mut().filter(|p| p.id == peer) { p.addr = Some(addr.clone()); } for m in b.teams.iter_mut().flat_map(|t| &mut t.members).filter(|m| m.id == peer) { m.addr = Some(addr.clone()); } Ok(()) }); }
                loop {
                    self.refresh().await;
                    let b = self.book();
                    if !b.knows(peer) { return no("unknown"); }
                    let me = self.net.id().unwrap_or_default();
                    let offers = People::offers_to(&b, &me, peer);
                    // Who else was asked is nobody's business.
                    let teams: Vec<Team> = b.teams.into_iter().filter(|t| t.admin == me && t.members.iter().any(|m| m.id == peer)).map(|t| Team { asked: Default::default(), ..t }).collect();
                    let all = (self.shown_to(peer), self.mine(peer), teams, offers);
                    let now = mark(&all);
                    if now != seen { let (sessions, mine, teams, offers) = all; return Reply::News { seen: now, sessions, mine, teams, offers }; }
                    if since.elapsed() > HOLD { return Reply::Same; }
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
            }
            Ask::Read { session, seen } => loop {
                self.refresh().await;
                let Some((all, beat)) = self.read_for(peer, &session).await else { return no("closed") };
                let now = mark(&all);
                if now != seen { return Reply::Talk { seen: now, items: all.0, words: all.1 }; }
                if since.elapsed() > HOLD { return Reply::Same; }
                tokio::time::sleep(beat).await;
            },
            Ask::Enter { team, yes } => match self.answered(peer, &team, yes) { Ok(()) => Reply::Done, Err(_) => no("not asked") },
            Ask::Say { session, id, text, agent } => match self.take_in(peer, &id, &session, &text, agent.as_deref()) { Ok(()) => Reply::Done, Err(e) => no(&format!("{e:#}")) },
        }
    }
    fn knock(self: &Arc<Self>, peer: &str, secret: &str, name: &str, addr: &Value) -> Reply {
        let r = self.edit(|b| {
            let t = now();
            let i = b.invites.iter().position(|i| i.secret == secret && i.until > t).ok_or_else(|| user("no such invitation"))?;
            let team = b.invites.remove(i).team;
            b.knocks.retain(|k| k.id != peer);
            b.knocks.push(Knock { id: peer.into(), name: tidy(name), team, at: t, addr: place(addr).ok().filter(|a| a.id.to_string() == peer).map(|_| addr.clone()) });
            Ok(())
        });
        if r.is_ok() { Reply::Done } else { Reply::No { why: "invitation".into(), wait: false } }
    }

    /// The conversation of someone else's session. `seen` is what the page has already: then the answer comes with the next change.
    pub async fn look(&self, peer: &str, session: &str, seen: &str) -> Result<Value> {
        match call(&self.net.line(peer)?, &Ask::Read { session: session.into(), seen: seen.into() }).await {
            Ok(Reply::Talk { seen, items, words }) => Ok(serde_json::json!({ "seen": seen, "items": items, "words": words })),
            Ok(Reply::Same) => Ok(serde_json::json!({ "seen": seen })),
            Ok(_) => Err(user(tr("This session is not shared with you any more", "session นี้ไม่ได้แชร์กับคุณแล้ว"))),
            Err(_) => Err(user(tr("The other computer is not online", "อีกเครื่องไม่ได้ออนไลน์อยู่"))),
        }
    }
    pub async fn write_to(&self, peer: &str, session: &str, id: &str, text: &str, agent: Option<&str>) -> Result<()> {
        match call(&self.net.line(peer)?, &Ask::Say { session: session.into(), id: id.into(), text: text.into(), agent: agent.map(String::from) }).await {
            Ok(Reply::Done) => Ok(()),
            Ok(Reply::No { why, .. }) => Err(user(why)),
            _ => Err(user(tr("The message did not get through. Send it again", "ส่งไม่ถึง ลองส่งอีกครั้ง"))),
        }
    }
    /// Tells the one who runs a team yes or no. False when they do not ask any more.
    pub(super) async fn enter(&self, peer: &str, team: &str, yes: bool) -> Result<bool> {
        match call(&self.net.line(peer)?, &Ask::Enter { team: team.into(), yes }).await {
            Ok(Reply::Done) => Ok(true),
            Ok(_) => Ok(false),
            Err(_) => Err(user(tr("The other computer did not answer. Try again", "อีกเครื่องไม่ตอบ ลองอีกครั้ง"))),
        }
    }
    /// Tries again at once, instead of after a while.
    pub fn retry(&self) { self.net.again.notify_waiters(); }
    pub async fn close(&self) { if let Some(u) = self.net.take() { u.stop.cancel(); let _ = tokio::time::timeout(Duration::from_secs(1), u.end.close()).await; } }
}
fn heard(b: &mut Book, peer: &str, me: &str, teams: Vec<Team>) {
    // What was shared with a team goes by its id, so nobody can bring one with the id of someone else's.
    let told: Vec<Team> = teams.into_iter().filter(|t| t.admin == peer && !b.teams.iter().any(|x| x.id == t.id && x.admin != peer) && t.members.iter().any(|m| m.id == me) && (b.teams.iter().any(|x| x.id == t.id && x.admin == peer) || b.joining.iter().any(|j| j.peer == peer && j.team.as_ref() == Some(&t.id)))).collect();
    let gone: Vec<String> = b.teams.iter().filter(|t| t.admin == peer && !told.iter().any(|n| n.id == t.id)).map(|t| format!("t:{}", t.id)).collect();
    b.teams.retain(|t| !gone.contains(&format!("t:{}", t.id)));
    for g in b.shares.values_mut() { g.retain(|g| !gone.contains(&g.to)); }
    b.shares.retain(|_, g| !g.is_empty());
    b.joining.retain(|j| j.peer != peer || j.team.as_ref().is_some_and(|t| !told.iter().any(|x| x.id == *t)));
    for mut t in told {
        t.name = tidy(&t.name); t.members.truncate(200);
        t.members = t.members.into_iter().map(|m| Member { name: tidy(&m.name), ..m }).collect();
        t.rights = Rights { until: None, ..t.rights };
        t.asked.clear();
        match b.teams.iter_mut().find(|x| x.id == t.id) { Some(x) => *x = t, None => b.teams.push(t) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn text_there_and_back() {
        for n in 0..70u8 { let b: Vec<u8> = (0..n).map(|i| i.wrapping_mul(37)).collect(); assert_eq!(unb64(&b64(&b)), Some(b)); }
        assert!(unb64("a b").is_none()); assert!(Code::read("hello").is_err());
    }
    #[test]
    fn a_team_comes_only_from_the_one_who_runs_it_and_by_an_invitation_used_here() {
        let m = |id: &str| Member { id: id.into(), name: id.into(), addr: None };
        let team = |id: &str, admin: &str, who: &[&str]| Team { id: id.into(), name: id.into(), admin: admin.into(), members: who.iter().map(|w| m(w)).collect(), rights: Rights::default(), asked: Default::default() };
        let mut b = Book::default();
        heard(&mut b, "bob", "me", vec![team("t", "bob", &["bob", "me"])]); assert!(b.teams.is_empty(), "nobody is put in a team unasked");
        b.joining.push(super::super::Joining { peer: "bob".into(), team: Some("t".into()), team_name: None });
        heard(&mut b, "eve", "me", vec![team("t", "bob", &["bob", "me", "eve"])]); assert!(b.teams.is_empty(), "only the one who runs it");
        heard(&mut b, "bob", "me", vec![team("t", "bob", &["bob", "me"])]); assert_eq!((b.teams.len(), b.joining.len()), (1, 0));
        b.shares.insert("s".into(), vec![super::super::Grant { to: "t:t".into(), rights: Rights::default(), known: Default::default() }]);
        b.joining.push(super::super::Joining { peer: "eve".into(), team: Some("t".into()), team_name: None });
        heard(&mut b, "eve", "me", vec![team("t", "eve", &["eve", "me"])]); assert_eq!((b.teams.len(), b.teams[0].admin.as_str()), (1, "bob"), "a team is not taken over by one that has its id");
        heard(&mut b, "bob", "me", vec![]); assert!(b.teams.is_empty() && b.shares.is_empty(), "taken out of the team, so it sees nothing here either");
    }
}
