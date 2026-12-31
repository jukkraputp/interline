//! The line to Discord: its REST API for what is said there, and the gateway, over which it tells what happens.
//! Both go out from this computer, so nothing has to be reachable from the internet.
use crate::error::user;
use crate::lang::tr;
use crate::say;
use anyhow::{Context, Result, bail};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio_rustls::rustls;
use tokio_websockets::{ClientBuilder, Message};

/// Tests have a Discord of their own.
fn base() -> String { std::env::var("INTERLINE_DISCORD").unwrap_or_else(|_| "https://discord.com/api/v10".into()) }
const AGENT: &str = concat!("DiscordBot (https://github.com/jukkraputp/interline, ", env!("CARGO_PKG_VERSION"), ")");

/// Trusts whom the computer trusts, as the browser here does.
#[allow(deprecated)] // the other one has to be built with a C compiler and more
pub fn tls() -> Result<rustls::ClientConfig> {
    use rustls_platform_verifier::BuilderVerifierExt;
    Ok(rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider())).with_safe_default_protocol_versions()?.with_platform_verifier()?.with_no_client_auth())
}
fn client() -> Result<&'static reqwest::Client> {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    if let Some(c) = C.get() { return Ok(c); }
    let c = reqwest::Client::builder().tls_backend_preconfigured(tls()?).user_agent(AGENT).timeout(Duration::from_secs(25)).pool_max_idle_per_host(1).build()?;
    Ok(C.get_or_init(|| c))
}

/// What Discord says no with. Its own number tells more than that of HTTP.
#[derive(Debug)]
pub struct Refused { pub status: u16, pub code: u64, pub why: String }
impl std::fmt::Display for Refused { fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result { write!(f, "Discord: {} ({}, {})", self.why, self.status, self.code) } }
impl std::error::Error for Refused {}
/// The thread or channel is not there any more.
pub fn gone(e: &anyhow::Error) -> bool { e.downcast_ref::<Refused>().is_some_and(|r| r.code == 10003 || r.status == 404 && r.code == 0) }
/// In words that say what to do about it.
pub fn plain(e: &anyhow::Error) -> anyhow::Error {
    let Some(r) = e.downcast_ref::<Refused>() else {
        if e.is::<reqwest::Error>() { eprintln!("discord: {e:?}"); }
        return if e.is::<reqwest::Error>() { user(tr("Could not reach Discord. Check the internet", "ติดต่อ Discord ไม่ได้ เช็กอินเทอร์เน็ต")) } else { user(format!("{e:#}")) };
    };
    user(match (r.status, r.code) {
        (401, _) => tr("Discord does not know this token. Copy it again, or press Reset Token on the Bot page and use the new one", "Discord ไม่รู้จัก token นี้ คัดลอกใหม่อีกครั้ง หรือกด Reset Token ที่หน้า Bot แล้วใช้ตัวใหม่").into(),
        (_, 50001 | 50013) => tr("The bot may not do that in this channel. Give it View Channel, Send Messages, Create Public Threads and Send Messages in Threads there", "บอทไม่มีสิทธิ์ใน channel นี้ ให้สิทธิ์ View Channel, Send Messages, Create Public Threads และ Send Messages in Threads กับบอทก่อน").into(),
        (_, 10003) => tr("The channel is not there any more, or the bot does not see it", "ไม่พบ channel นี้แล้ว หรือบอทมองไม่เห็น").into(),
        _ => say!("Discord said no: {}", "Discord ไม่รับ: {}", r.why),
    })
}

pub async fn call(token: &str, method: &str, path: &str, body: Option<&Value>) -> Result<Value> {
    let c = client()?;
    for _ in 0..6 {
        let mut q = c.request(method.parse()?, format!("{}{path}", base()));
        if !token.is_empty() { q = q.header("Authorization", format!("Bot {token}")); }
        if let Some(b) = body { q = q.header("Content-Type", "application/json").body(b.to_string()); }
        let r = q.send().await?;
        let status = r.status().as_u16();
        let v: Value = serde_json::from_slice(&r.bytes().await?).unwrap_or_default();
        // It says how long to wait when it is asked too often.
        if status == 429 { tokio::time::sleep(Duration::from_secs_f64(v["retry_after"].as_f64().unwrap_or(1.0).clamp(0.05, 60.0))).await; continue; }
        if status < 300 { return Ok(v); }
        if status >= 500 { tokio::time::sleep(Duration::from_secs(2)).await; continue; }
        return Err(Refused { status, code: v["code"].as_u64().unwrap_or(0), why: v["message"].as_str().unwrap_or("no reason given").into() }.into());
    }
    bail!("{}", tr("Discord does not answer at the moment", "ตอนนี้ Discord ไม่ตอบ"))
}
/// A file that someone put into a message. Only from where Discord keeps these.
pub async fn fetch(url: &str, most: usize) -> Result<Vec<u8>> {
    let ok = ["https://cdn.discordapp.com/", "https://media.discordapp.net/"].iter().any(|p| url.starts_with(p)) || std::env::var("INTERLINE_DISCORD").is_ok_and(|b| url.starts_with(&b));
    if !ok { bail!("not a file of Discord's"); }
    let mut r = client()?.get(url).send().await?.error_for_status()?;
    let mut all = vec![];
    while let Some(c) = r.chunk().await? { if all.len() + c.len() > most { bail!("{}", tr("The file is too large", "ไฟล์ใหญ่เกินไป")); } all.extend_from_slice(&c); }
    Ok(all)
}

/// Servers and channels, messages in them, and what is written in those.
const INTENTS: u64 = 1 | 1 << 9 | 1 << 15;
/// Why there is no use in trying again, in words for the person. None when there is.
fn for_good(code: u16) -> Option<&'static str> {
    Some(match code {
        4004 => tr("Discord does not accept the token any more. Put in a new one", "Discord ไม่รับ token นี้แล้ว ใส่ตัวใหม่"),
        4013 | 4014 => tr("The bot may not read messages yet. In the Discord Developer Portal, open Bot, switch on Message Content Intent and save. Then connect again here", "บอทยังอ่านข้อความไม่ได้ ใน Discord Developer Portal เปิดหน้า Bot แล้วเปิด Message Content Intent กดบันทึก แล้วกดเชื่อมต่ออีกครั้งที่นี่"),
        4010..=4012 => tr("Discord does not take this version of Interline any more. Update it", "Discord ไม่รองรับ Interline รุ่นนี้แล้ว อัปเดตก่อน"),
        _ => return None,
    })
}
trait Pipe: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Pipe for T {}

/// What the line has to say.
pub enum News { /** It is up. */ Up, /** It broke, and is tried again. */ Down, /** It stays down until the person has done something. */ Off(String), Event(String, Value) }
#[derive(Default)]
struct Again { url: String, session: String, seq: Option<u64> }
enum End { /** With what was missed meanwhile. */ Resume, /** From the start. */ Fresh, Never(&'static str) }

/// Keeps the line up until the receiver is gone.
pub async fn listen(token: String, tell: mpsc::Sender<News>) {
    let (mut again, mut wait) = (Again::default(), 1u64);
    while !tell.is_closed() {
        let began = tokio::time::Instant::now();
        let r = tokio::select! { r = once(&token, &mut again, &tell) => r, () = tell.closed() => return };
        match r {
            Ok(End::Never(why)) => { let _ = tell.send(News::Off(why.into())).await; return; }
            Ok(End::Resume) => {}
            Ok(End::Fresh) => again = Again::default(),
            Err(e) if e.downcast_ref::<Refused>().is_some_and(|r| r.status == 401) => { let _ = tell.send(News::Off(for_good(4004).unwrap_or_default().into())).await; return; }
            Err(e) => eprintln!("discord: {e:#}"),
        }
        if tell.send(News::Down).await.is_err() { return; }
        wait = if began.elapsed() > Duration::from_secs(60) { 1 } else { (wait * 2).min(60) };
        let mut r = [0u8; 2];
        let _ = getrandom::fill(&mut r);
        tokio::time::sleep(Duration::from_millis(wait * 500 + u64::from(u16::from_le_bytes(r)) % 1000)).await;
    }
}
async fn once(token: &str, again: &mut Again, tell: &mpsc::Sender<News>) -> Result<End> {
    let url = if again.url.is_empty() { call(token, "GET", "/gateway/bot", None).await?["url"].as_str().context("no gateway")?.to_string() } else { again.url.clone() };
    let (safe, rest) = if let Some(r) = url.strip_prefix("wss://") { (true, r) } else if let Some(r) = url.strip_prefix("ws://").filter(|_| std::env::var("INTERLINE_DISCORD").is_ok()) { (false, r) } else { bail!("not a gateway: {url}") };
    let at = rest.split('/').next().unwrap_or_default();
    let (host, port) = at.rsplit_once(':').and_then(|(h, p)| Some((h, p.parse().ok()?))).unwrap_or((at, 443u16));
    let tcp = tokio::time::timeout(Duration::from_secs(20), TcpStream::connect((host, port))).await??;
    let pipe: Box<dyn Pipe> = if safe {
        static TLS: OnceLock<Arc<rustls::ClientConfig>> = OnceLock::new();
        let c = match TLS.get() { Some(c) => c.clone(), None => { let c = Arc::new(tls()?); TLS.get_or_init(|| c).clone() } };
        Box::new(tokio::time::timeout(Duration::from_secs(20), tokio_rustls::TlsConnector::from(c).connect(rustls::pki_types::ServerName::try_from(host.to_string())?, tcp)).await??)
    } else { Box::new(tcp) };
    let to = format!("{}://{at}/?v=10&encoding=json", if safe { "wss" } else { "ws" });
    let (mut ws, _) = tokio::time::timeout(Duration::from_secs(20), ClientBuilder::new().uri(&to)?.connect_on(pipe)).await??;

    let (mut beat, mut answered) = (None::<tokio::time::Interval>, true);
    loop {
        let m = tokio::select! {
            m = ws.next() => m,
            () = async { match &mut beat { Some(b) => { b.tick().await; } None => std::future::pending().await } } => {
                // It did not answer the last one, so nobody is there any more.
                if !answered { return Ok(End::Resume); }
                answered = false;
                ws.send(Message::text(json!({ "op": 1, "d": again.seq }).to_string())).await?;
                continue;
            }
            () = tell.closed() => { let _ = ws.close().await; return Ok(End::Fresh); }
        };
        let Some(m) = m else { return Ok(End::Resume) };
        let m = m?;
        if let Some((code, _)) = m.as_close() {
            let code = u16::from(code);
            if let Some(why) = for_good(code) { return Ok(End::Never(why)); }
            return Ok(if matches!(code, 4007 | 4009) { End::Fresh } else { End::Resume });
        }
        let Some(mut v) = m.as_text().and_then(|t| serde_json::from_str::<Value>(t).ok()) else { continue };
        if let Some(s) = v["s"].as_u64() { again.seq = Some(s); }
        match v["op"].as_u64() {
            Some(0) => {
                let (t, d) = (v["t"].as_str().unwrap_or_default().to_string(), v["d"].take());
                if t == "READY" { (again.url, again.session) = (d["resume_gateway_url"].as_str().unwrap_or_default().into(), d["session_id"].as_str().unwrap_or_default().into()); }
                if t == "READY" || t == "RESUMED" { let _ = tell.send(News::Up).await; }
                if tell.send(News::Event(t, d)).await.is_err() { return Ok(End::Fresh); }
            }
            Some(1) => ws.send(Message::text(json!({ "op": 1, "d": again.seq }).to_string())).await?,
            Some(7) => return Ok(End::Resume),
            // Whether the old session can go on.
            Some(9) => return Ok(if v["d"] == true { End::Resume } else { End::Fresh }),
            Some(10) => {
                let every = Duration::from_millis(v["d"]["heartbeat_interval"].as_u64().unwrap_or(41_250).max(100));
                let mut b = tokio::time::interval_at(tokio::time::Instant::now() + every / 2, every);
                b.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                beat = Some(b);
                let hello = if again.session.is_empty() { json!({ "op": 2, "d": { "token": token, "intents": INTENTS, "properties": { "os": std::env::consts::OS, "browser": "interline", "device": "interline" } } }) } else { json!({ "op": 6, "d": { "token": token, "session_id": again.session, "seq": again.seq } }) };
                ws.send(Message::text(hello.to_string())).await?;
            }
            Some(11) => answered = true,
            _ => {}
        }
    }
}
