mod accounts;
mod agents;
mod bridge;
mod disk;
mod error;
mod found;
mod git;
mod host;
mod http;
mod library;
mod mcp;
mod memory;
mod paths;
mod playbook;
mod proc;
mod remote;
mod service;
mod sessions;
mod types;

use anyhow::{Context, Result, bail};
use std::process::{Command, ExitCode, Stdio};
use std::sync::Arc;
use types::{Agent, Billing, Push, Remote, Spawn};

const HELP: &str = "interline                     เปิดสะพานและรีโมต พร้อมหน้าตั้งค่าในเบราว์เซอร์
interline --port 4600         เลือก port ของหน้าตั้งค่า (ปกติ 4517)
interline --no-open           ไม่ต้องเปิดเบราว์เซอร์
interline autostart on|off    เปิดเองทุกครั้งที่ล็อกอินเข้า Mac
interline accounts            ดูบัญชี สถานะล็อกอิน และสะพาน
interline login <id>          ล็อกอินบัญชีผ่าน CLI ตัวจริง
interline remote <id> <path>  เปิดรีโมตของ Claude ครั้งแรกใน terminal เพื่อตอบคำถามยืนยัน";

fn main() -> ExitCode {
    // One thread is enough: this program mostly waits for the CLIs, and every extra thread costs memory.
    let rt = match tokio::runtime::Builder::new_current_thread().enable_all().max_blocking_threads(4).build() { Ok(r) => r, Err(e) => { eprintln!("{e}"); return ExitCode::FAILURE; } };
    match rt.block_on(start()) { Ok(code) => code, Err(e) => { eprintln!("{e:#}"); ExitCode::FAILURE } }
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
        ["accounts"] => {
            for a in accounts::load()? {
                let s = accounts::status(&a).await;
                println!("{} {:<26} {}  {}, {}", if s.logged_in { "●" } else { "○" }, a.id, a.label, if s.bridge { "ติดสะพานแล้ว" } else { "ยังไม่ติดสะพาน" }, if s.logged_in || !s.installed { s.detail } else { "ยังไม่ได้ล็อกอิน".into() });
            }
            Ok(ExitCode::SUCCESS)
        }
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

async fn serve(port: u16, open: bool) -> Result<ExitCode> {
    if which::which("git").is_err() { bail!("ไม่พบ git ในเครื่อง ติดตั้งก่อนแล้วเปิดใหม่"); }
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await.map_err(|e| if e.kind() == std::io::ErrorKind::AddrInUse { anyhow::anyhow!("port {port} มีคนใช้อยู่ Interline อาจเปิดอยู่แล้ว หรือลอง interline --port 4600") } else { e.into() })?;
    let port = listener.local_addr()?.port();
    let bridge = bridge::Bridge::new();
    mcp::listen(bridge.clone()).await?;
    let b = bridge.clone();
    tokio::spawn(bridge.memory.clone().watch(move |memory| b.push(&Push::Memory { memory })));
    tokio::spawn(sessions::watch(bridge.clone()));
    accounts::read_shell(&accounts::load()?).await; // before the remotes and helpers that need it
    let all = Arc::new(http::All { remotes: remote::Remotes::new(bridge.clone()), hosts: host::Hosts::new(bridge.clone()), bridge });
    let url = format!("http://127.0.0.1:{port}");
    println!("Interline พร้อมที่ {url}\nข้อมูลอยู่ที่ {}\nกด Ctrl+C เพื่อปิด", paths::HOME.display());
    if open {
        let (cmd, args): (&str, &[&str]) = if cfg!(target_os = "macos") { ("open", &[]) } else if cfg!(windows) { ("cmd", &["/c", "start", ""]) } else { ("xdg-open", &[]) };
        let _ = Command::new(cmd).args(args).arg(&url).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn();
    }
    let app = http::router(all.clone(), port);
    tokio::select! { r = axum::serve(listener, app) => r?, () = quit() => {} }
    tokio::join!(all.bridge.shutdown(), all.remotes.shutdown(), all.hosts.shutdown());
    Ok(ExitCode::SUCCESS)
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
