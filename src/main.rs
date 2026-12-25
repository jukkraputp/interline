mod accounts;
mod agents;
mod app;
mod bridge;
mod disk;
mod errand;
mod error;
mod files;
mod found;
mod front;
mod git;
mod habits;
mod glance;
mod guard;
mod host;
mod improve;
mod instructions;
mod kit;
mod http;
mod library;
mod limits;
mod local;
mod marks;
mod mcp;
mod memory;
mod outside;
mod paths;
mod playbook;
mod proc;
mod remote;
mod service;
mod sessions;
mod types;
mod update;

use anyhow::{Context, Result, bail};
use std::process::{Command, ExitCode, Stdio};
use std::sync::Arc;
use types::{Agent, Billing, Push, Remote, Spawn};

const HELP: &str = "interline                     เปิดสะพานและรีโมต พร้อมหน้าตั้งค่าในเบราว์เซอร์
interline app                 สร้างแอพบน Mac จากโปรแกรมนี้ แล้วเปิด
interline --port 4600         เลือก port ของหน้าตั้งค่า (ปกติ 4517)
interline --no-open           ไม่ต้องเปิดเบราว์เซอร์
interline autostart on|off    เปิดเองทุกครั้งที่ล็อกอินเข้า Mac
interline accounts            ดูบัญชี สถานะล็อกอิน และสะพาน
interline login <id>          ล็อกอินบัญชีผ่าน CLI ตัวจริง
interline connect <id> <ชื่อ>    ล็อกอิน connector ของบัญชีนั้น
interline remote <id> <path>  เปิดรีโมตของ Claude ครั้งแรกใน terminal เพื่อตอบคำถามยืนยัน";

fn main() -> ExitCode {
    // Opened from the Dock or Finder. The same file still answers to commands, which the CLIs use for the bridge.
    if std::env::args().skip(1).all(|a| a.starts_with("-psn")) && let Some(b) = app::bundle() {
        return match app::run(&b) { Ok(()) => ExitCode::SUCCESS, Err(e) => { eprintln!("{e:#}"); ExitCode::FAILURE } };
    }
    // One thread is enough: this program mostly waits for the CLIs, and every extra thread costs memory.
    let rt = match tokio::runtime::Builder::new_current_thread().enable_all().max_blocking_threads(4).build() { Ok(r) => r, Err(e) => { eprintln!("{e}"); return ExitCode::FAILURE; } };
    let done = rt.block_on(start());
    drop(rt);
    if app::AGAIN.load(std::sync::atomic::Ordering::Relaxed) { go_on_as_new(); }
    match done { Ok(code) => code, Err(e) => { eprintln!("{e:#}"); ExitCode::FAILURE } }
}

async fn start() -> Result<ExitCode> {
    let (mut port, mut open, mut words) = (4517u16, true, Vec::new());
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        match a.as_str() {
            "-h" | "--help" => { println!("{HELP}"); return Ok(ExitCode::SUCCESS); }
            "--version" => { println!("interline {}", env!("CARGO_PKG_VERSION")); return Ok(ExitCode::SUCCESS); }
            "--no-open" => open = false,
            // SAFETY: the program has one thread, and nothing has read the environment yet.
            "--home" => unsafe { std::env::set_var("INTERLINE_HOME", args.next().context("--home ต้องตามด้วยโฟลเดอร์")?) },
            "--from" => words.push(args.next().context("--from ต้องตามด้วย id ของบัญชี")?),
            "--port" => port = args.next().and_then(|p| p.parse().ok()).context("port ต้องเป็นเลข 0 ถึง 65535")?,
            _ => words.push(a),
        }
    }
    paths::ensure_home()?;
    match words.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        [] => serve(port, open).await,
        ["app"] => { println!("{}", app::make()?); Ok(ExitCode::SUCCESS) }
        ["accounts"] => {
            for a in accounts::load()? {
                let s = accounts::status(&a).await;
                println!("{} {:<26} {}  {}, {}", if s.logged_in { "●" } else { "○" }, a.id, a.label, if s.bridge { "ติดสะพานแล้ว" } else { "ยังไม่ติดสะพาน" }, if s.logged_in || !s.installed { s.detail } else { "ยังไม่ได้ล็อกอิน".into() });
            }
            Ok(ExitCode::SUCCESS)
        }
        ["guard"] => { guard::run(); Ok(ExitCode::SUCCESS) }
        ["mcp", from] => { mcp::serve(from.into()).await?; Ok(ExitCode::SUCCESS) }
        ["autostart", "on"] => { println!("{}", service::on(port)?); Ok(ExitCode::SUCCESS) }
        ["autostart", "off"] => { println!("{}", service::off()?); Ok(ExitCode::SUCCESS) }
        ["remote", id, path] => {
            println!("1. ตอบคำถามของ Claude Code ด้านล่าง\n2. พอขึ้นว่าพร้อมแล้ว กด Ctrl+C ที่หน้าต่างนี้ Interline จะเปิดรีโมตต่อให้เอง\n");
            // Ctrl+C is for Claude Code. This program has to outlive it to say that the questions are done.
            #[cfg(unix)] let _held = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::interrupt())?;
            let r = Remote { agent: Agent::Claude, account: id.into(), path: Some(path.into()), spawn: Spawn::SameDir };
            let mut c = remote::claude_command(&accounts::get_for(id, Agent::Claude)?, &r).into_std();
            #[cfg(unix)] { use std::os::unix::process::CommandExt; c.process_group(libc_getpgrp()); }
            c.stdin(Stdio::inherit()).stdout(Stdio::inherit()).stderr(Stdio::inherit()).status()?;
            std::fs::write(remote::first_done(&r.key()), "")?;
            println!("\nเสร็จแล้ว ปิดหน้าต่างนี้แล้วกลับไปที่หน้าของ Interline ได้เลย");
            Ok(ExitCode::SUCCESS)
        }
        ["resume", id, native, folder] => {
            let a = accounts::get(id)?;
            Ok(if host::resume_command(&a, native, folder).stdin(Stdio::inherit()).stdout(Stdio::inherit()).stderr(Stdio::inherit()).status()?.success() { ExitCode::SUCCESS } else { ExitCode::FAILURE })
        }
        ["connect", id, name] => {
            let a = accounts::get(id)?;
            let mut c = Command::new(which::which(accounts::bin(a.agent)).with_context(|| format!("ไม่พบคำสั่ง {}", a.agent.id()))?);
            for (k, v) in accounts::env_for(&a) { match v { Some(v) => c.env(k, v), None => c.env_remove(k) }; }
            Ok(if c.args(["mcp", "login", "--", name]).status()?.success() { println!("\nล็อกอินแล้ว ปิดหน้าต่างนี้แล้วกลับไปที่หน้าของ Interline ได้เลย"); ExitCode::SUCCESS } else { ExitCode::FAILURE })
        }
        ["login", id] => {
            let a = accounts::get(id)?;
            if a.agent == Agent::Codex && a.billing == Billing::Api { println!("วาง OpenAI API key แล้วกด Enter ตามด้วย Ctrl+D"); }
            let bin = accounts::bin(a.agent);
            let mut c = Command::new(which::which(&bin).with_context(|| format!("ไม่พบคำสั่ง {bin}"))?);
            for (k, v) in accounts::env_for(&a) { match v { Some(v) => c.env(k, v), None => c.env_remove(k) }; }
            Ok(if c.args(accounts::login_args(&a)).status()?.success() { ExitCode::SUCCESS } else { ExitCode::FAILURE })
        }
        _ => { eprintln!("{HELP}"); Ok(ExitCode::FAILURE) }
    }
}

/// After an update the new program takes over this process, with the same arguments.
fn go_on_as_new() {
    let mut c = Command::new(update::successor());
    c.args(std::env::args_os().skip(1));
    if !std::env::args().any(|a| a == "--no-open") { c.arg("--no-open"); }
    #[cfg(unix)] { use std::os::unix::process::CommandExt; eprintln!("เปิดเวอร์ชันใหม่ไม่ได้: {}", c.exec()); }
    #[cfg(not(unix))] { let _ = c.spawn(); }
}

async fn serve(port: u16, open: bool) -> Result<ExitCode> {
    let browse = |url: &str| if open {
        let (cmd, args): (&str, &[&str]) = if cfg!(target_os = "macos") { ("open", &[]) } else if cfg!(windows) { ("cmd", &["/c", "start", ""]) } else { ("xdg-open", &[]) };
        let _ = Command::new(cmd).args(args).arg(url).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn();
    };
    let listener = match tokio::net::TcpListener::bind(("127.0.0.1", port)).await {
        Ok(l) => l,
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => {
            if !app::answers(port) { bail!("port {port} มีโปรแกรมอื่นใช้อยู่ ลอง interline --port 4600"); }
            let url = format!("http://127.0.0.1:{port}");
            println!("Interline เปิดอยู่แล้วที่ {url}");
            browse(&url);
            return Ok(ExitCode::SUCCESS);
        }
        Err(e) => return Err(e.into()),
    };
    serve_on(listener, |url| {
        println!("Interline พร้อมที่ {url}\nข้อมูลอยู่ที่ {}\nกด Ctrl+C เพื่อปิด", paths::HOME.display());
        browse(url);
    }).await?;
    Ok(ExitCode::SUCCESS)
}
/// The engine, until it is told to stop. `up` is called with its address once it answers there.
async fn serve_on(listener: tokio::net::TcpListener, up: impl FnOnce(&str)) -> Result<()> {
    if which::which("git").is_err() { bail!("ไม่พบ git ในเครื่อง ติดตั้งก่อนแล้วเปิดใหม่"); }
    let port = listener.local_addr()?.port();
    let bridge = bridge::Bridge::new();
    mcp::listen(bridge.clone()).await?;
    let b = bridge.clone();
    tokio::spawn(bridge.memory.clone().watch(move |memory| b.push(&Push::Memory { memory })));
    tokio::spawn(sessions::watch(bridge.clone()));
    accounts::read_shell(&accounts::load()?).await; // before the remotes and helpers that need it
    guard::start();
    let remotes = remote::Remotes::new(bridge.clone());
    let all = Arc::new(http::All { errands: errand::Errands::new(bridge.clone(), remotes.clone()), remotes, hosts: host::Hosts::new(bridge.clone()), updates: update::Updates::new(bridge.clone()), limits: limits::Limits::new(bridge.clone()), improve: improve::Improve::new(bridge.clone()), bridge });
    let _ = all.bridge.limits.set(Arc::downgrade(&all.limits));
    tokio::spawn(all.bridge.clone().pick_up());
    tokio::task::spawn_blocking(files::tidy);
    tokio::spawn(all.updates.clone().watch());
    tokio::spawn(all.limits.clone().watch());
    tokio::spawn(all.hosts.clone().wait_for_quota());
    let url = format!("http://127.0.0.1:{port}");
    let app = http::router(all.clone(), port);
    up(&url);
    tokio::select! { r = axum::serve(listener, app) => r?, () = quit() => {}, () = app::QUIT.notified() => {} }
    tokio::join!(all.errands.shutdown(), all.bridge.shutdown(), all.remotes.shutdown(), all.hosts.shutdown(), all.improve.shutdown());
    Ok(())
}
async fn quit() {
    #[cfg(unix)]
    {
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).expect("signals work");
        tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = term.recv() => {} }
    }
    #[cfg(not(unix))]
    { let _ = tokio::signal::ctrl_c().await; }
}
/// The terminal only talks to programs in its own foreground group, so this one must stay in it.
#[cfg(unix)]
fn libc_getpgrp() -> i32 { unsafe { libc::getpgrp() } }
