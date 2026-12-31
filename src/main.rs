mod accounts;
mod agents;
mod allowed;
mod app;
mod assistant;
mod bridge;
mod context;
mod discord;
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
mod heed;
mod host;
mod improve;
mod instructions;
mod lang;
mod keys;
mod kit;
mod http;
mod library;
mod limits;
mod local;
mod marks;
mod mcp;
mod people;
mod memory;
mod outside;
mod plain;
mod paths;
mod playbook;
mod proc;
mod remote;
mod service;
mod sessions;
mod types;
mod update;
mod windows;

use lang::tr;
use anyhow::{Context, Result, bail};
use std::process::{Command, ExitCode, Stdio};
use std::sync::Arc;
use proc::Quiet;
use types::{Agent, Billing, Push, Remote, Spawn};

fn help() -> &'static str {
    tr("interline                     Runs the bridge and remotes, with the settings page in your browser\ninterline app                 Makes the Mac app from this program and opens it\ninterline --port 4600         Another port for the settings page (usually 4517)\ninterline --no-open           Do not open the browser\ninterline autostart on|off    Start whenever you log in to your Mac\ninterline accounts            Shows accounts, sign-in state and bridge state\ninterline login <id>          Signs an account in through the real CLI\ninterline connect <id> <name>    Signs in to a connector of that account\ninterline remote <id> <path>  Opens a Claude remote in the terminal for the first time, to answer its questions", "interline                     เปิดสะพานและรีโมต พร้อมหน้าตั้งค่าในเบราว์เซอร์\ninterline app                 สร้างแอพบน Mac จากโปรแกรมนี้ แล้วเปิด\ninterline --port 4600         เลือก port ของหน้าตั้งค่า (ปกติ 4517)\ninterline --no-open           ไม่ต้องเปิดเบราว์เซอร์\ninterline autostart on|off    เปิดเองทุกครั้งที่ล็อกอินเข้า Mac\ninterline accounts            ดูบัญชี สถานะล็อกอิน และสะพาน\ninterline login <id>          ล็อกอินบัญชีผ่าน CLI ตัวจริง\ninterline connect <id> <ชื่อ>    ล็อกอิน connector ของบัญชีนั้น\ninterline remote <id> <path>  เปิดรีโมตของ Claude ครั้งแรกใน terminal เพื่อตอบคำถามยืนยัน")
}

fn main() -> ExitCode {
    // Opened from the Dock or Finder. The same file still answers to commands, which the CLIs use for the bridge.
    if std::env::args().skip(1).all(|a| a.starts_with("-psn")) && let Some(b) = app::bundle() {
        lang::load();
        return match app::run(&b) { Ok(()) => ExitCode::SUCCESS, Err(e) => { eprintln!("{e:#}"); ExitCode::FAILURE } };
    }
    // Codex waits for this after every step, so it goes past everything else.
    if std::env::args().next_back().is_some_and(|a| a == "heed") {
        let all: Vec<String> = std::env::args().collect();
        // SAFETY: the program has one thread, and nothing has read the environment yet.
        if all.len() == 4 && all[1] == "--home" { unsafe { std::env::set_var("INTERLINE_HOME", &all[2]); } }
        heed::run();
        return ExitCode::SUCCESS;
    }
    // One thread is enough: this program mostly waits for the CLIs, and every extra thread costs memory.
    let rt = match tokio::runtime::Builder::new_current_thread().enable_all().max_blocking_threads(BLOCKING).build() { Ok(r) => r, Err(e) => { eprintln!("{e}"); return ExitCode::FAILURE; } };
    let done = rt.block_on(start());
    drop(rt);
    if app::AGAIN.load(std::sync::atomic::Ordering::Relaxed) { go_on_as_new(); }
    match done { Ok(code) => code, Err(e) => { eprintln!("{e:#}"); ExitCode::FAILURE } }
}

/// How many threads may wait for something. They cost memory, so there are few. But on Windows each one that listens to a program needs a thread for as long as that runs.
const BLOCKING: usize = if cfg!(windows) { 512 } else { 4 };
async fn start() -> Result<ExitCode> {
    let (mut port, mut open, mut words) = (4517u16, true, Vec::new());
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        match a.as_str() {
            "-h" | "--help" => { println!("{}", help()); return Ok(ExitCode::SUCCESS); }
            "--version" => { println!("interline {}", env!("CARGO_PKG_VERSION")); return Ok(ExitCode::SUCCESS); }
            "--no-open" => open = false,
            // SAFETY: the program has one thread, and nothing has read the environment yet.
            "--home" => unsafe { std::env::set_var("INTERLINE_HOME", args.next().context(tr("--home needs a folder", "--home ต้องตามด้วยโฟลเดอร์"))?) },
            "--from" => words.push(args.next().context(tr("--from needs the id of an account", "--from ต้องตามด้วย id ของบัญชี"))?),
            "--port" => port = args.next().and_then(|p| p.parse().ok()).context(tr("The port has to be a number from 0 to 65535", "port ต้องเป็นเลข 0 ถึง 65535"))?,
            _ => words.push(a),
        }
    }
    // Not sooner: --home says where the settings are.
    lang::load();
    paths::ensure_home()?;
    match words.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        [] => serve(port, open).await,
        #[cfg(windows)] ["window"] => serve_window(port, open).await,
        ["app"] => { println!("{}", app::make()?); Ok(ExitCode::SUCCESS) }
        ["accounts"] => {
            for a in accounts::load()? {
                let s = accounts::status(&a).await;
                println!("{} {:<26} {}  {}, {}", if s.logged_in { "●" } else { "○" }, a.id, a.label, if s.bridge { tr("bridge installed", "ติดสะพานแล้ว") } else { tr("no bridge", "ยังไม่ติดสะพาน") }, if s.logged_in || !s.installed { s.detail } else { tr("not signed in", "ยังไม่ได้ล็อกอิน").into() });
            }
            Ok(ExitCode::SUCCESS)
        }
        ["guard"] => { guard::run(); Ok(ExitCode::SUCCESS) }
        ["begin", id] => Ok(if host::cloud::begin(id).await? { ExitCode::SUCCESS } else { ExitCode::FAILURE }),
        ["cloud", id, tool] => { println!("{}", host::cloud::command(id, tool).await?); Ok(ExitCode::SUCCESS) }
        ["mcp", from] => { mcp::serve(from.into()).await?; Ok(ExitCode::SUCCESS) }
        ["autostart", "on"] => { println!("{}", service::on(port)?); Ok(ExitCode::SUCCESS) }
        ["autostart", "off"] => { println!("{}", service::off()?); Ok(ExitCode::SUCCESS) }
        ["remote", id, path] => {
            println!("{}", say!("1. Answer Claude Code's questions below\n2. Once it says it is ready, press Ctrl+C in this window. Interline then opens the remote by itself\n", "1. ตอบคำถามของ Claude Code ด้านล่าง\n2. พอขึ้นว่าพร้อมแล้ว กด Ctrl+C ที่หน้าต่างนี้ Interline จะเปิดรีโมตต่อให้เอง\n"));
            // Ctrl+C is for Claude Code. This program has to outlive it to say that the questions are done.
            #[cfg(unix)] let _held = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::interrupt())?;
            let r = Remote { agent: Agent::Claude, account: id.into(), path: Some(path.into()), spawn: Spawn::SameDir };
            let mut c = remote::claude_command(&accounts::get_for(id, Agent::Claude)?, &r).into_std();
            #[cfg(unix)] { use std::os::unix::process::CommandExt; c.process_group(libc_getpgrp()); }
            c.shown().stdin(Stdio::inherit()).stdout(Stdio::inherit()).stderr(Stdio::inherit()).status()?;
            std::fs::write(remote::first_done(&r.key()), "")?;
            println!("{}", say!("\nDone. Close this window and go back to Interline's page", "\nเสร็จแล้ว ปิดหน้าต่างนี้แล้วกลับไปที่หน้าของ Interline ได้เลย"));
            Ok(ExitCode::SUCCESS)
        }
        ["resume", id, native, folder] => {
            let a = accounts::get(id)?;
            Ok(if host::resume_command(&a, native, folder).shown().stdin(Stdio::inherit()).stdout(Stdio::inherit()).stderr(Stdio::inherit()).status()?.success() { ExitCode::SUCCESS } else { ExitCode::FAILURE })
        }
        ["connect", id, name] => {
            let a = accounts::get(id)?;
            let (at, first) = proc::find(accounts::bin(a.agent).as_ref()).with_context(|| say!("The command {} was not found on this computer", "ไม่พบคำสั่ง {}", a.agent.id()))?;
            let mut c = Command::new(at); c.args(first);
            for (k, v) in accounts::env_for(&a) { match v { Some(v) => c.env(k, v), None => c.env_remove(k) }; }
            Ok(if c.args(["mcp", "login", "--", name]).status()?.success() { println!("{}", say!("\nSigned in. Close this window and go back to Interline's page", "\nล็อกอินแล้ว ปิดหน้าต่างนี้แล้วกลับไปที่หน้าของ Interline ได้เลย")); ExitCode::SUCCESS } else { ExitCode::FAILURE })
        }
        ["login", id] => {
            let a = accounts::get(id)?;
            if a.agent == Agent::Codex && a.billing == Billing::Api { println!("{}", say!("Paste your OpenAI API key and press Enter, then Ctrl+D", "วาง OpenAI API key แล้วกด Enter ตามด้วย Ctrl+D")); }
            let bin = accounts::bin(a.agent);
            let (at, first) = proc::find(bin.as_ref()).with_context(|| say!("The command {bin} was not found on this computer", "ไม่พบคำสั่ง {bin}"))?;
            let mut c = Command::new(at); c.args(first);
            for (k, v) in accounts::env_for(&a) { match v { Some(v) => c.env(k, v), None => c.env_remove(k) }; }
            Ok(if c.args(accounts::login_args(&a)).status()?.success() { ExitCode::SUCCESS } else { ExitCode::FAILURE })
        }
        _ => { eprintln!("{}", help()); Ok(ExitCode::FAILURE) }
    }
}

/// After an update the new program takes over this process, with the same arguments.
fn go_on_as_new() {
    let mut c = Command::new(update::successor());
    c.args(std::env::args_os().skip(1));
    if !std::env::args().any(|a| a == "--no-open") { c.arg("--no-open"); }
    #[cfg(unix)] { use std::os::unix::process::CommandExt; eprintln!("{}", say!("Could not open the new version: {}", "เปิดเวอร์ชันใหม่ไม่ได้: {}", c.exec())); }
    // Windows cannot put a program in the place of another, so the new one comes after this one.
    #[cfg(not(unix))] { let _ = c.spawn(); }
}
/// Opened from the Start menu: without a console, so what goes wrong is said in a box.
#[cfg(windows)]
async fn serve_window(port: u16, open: bool) -> Result<ExitCode> {
    windows::tidy();
    let show = |url: &str| if open { windows::show(url); };
    let listener = match tokio::net::TcpListener::bind(("127.0.0.1", port)).await {
        Ok(l) => l,
        Err(_) if app::answers(port) => { show(&format!("http://127.0.0.1:{port}")); return Ok(ExitCode::SUCCESS); }
        // Another program may be on the usual port. Any free one will do for a window.
        Err(_) => tokio::net::TcpListener::bind(("127.0.0.1", 0)).await?,
    };
    if let Err(e) = serve_on(listener, show).await { windows::tell(&format!("{e:#}")); return Ok(ExitCode::FAILURE); }
    Ok(ExitCode::SUCCESS)
}

async fn serve(port: u16, open: bool) -> Result<ExitCode> {
    let browse = |url: &str| if open {
        #[cfg(windows)] windows::show(url);
        #[cfg(not(windows))] let _ = Command::new(if cfg!(target_os = "macos") { "open" } else { "xdg-open" }).arg(url).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn();
    };
    let listener = match tokio::net::TcpListener::bind(("127.0.0.1", port)).await {
        Ok(l) => l,
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => {
            if !app::answers(port) { bail!("{}", say!("Port {port} is used by another program. Try interline --port 4600", "port {port} มีโปรแกรมอื่นใช้อยู่ ลอง interline --port 4600")); }
            let url = format!("http://127.0.0.1:{port}");
            println!("{}", say!("Interline is already open at {url}", "Interline เปิดอยู่แล้วที่ {url}"));
            browse(&url);
            return Ok(ExitCode::SUCCESS);
        }
        Err(e) => return Err(e.into()),
    };
    serve_on(listener, |url| {
        println!("{}", say!("Interline is ready at {url}\nIts data is in {}\nPress Ctrl+C to close it", "Interline พร้อมที่ {url}\nข้อมูลอยู่ที่ {}\nกด Ctrl+C เพื่อปิด", paths::HOME.display()));
        browse(url);
    }).await?;
    Ok(ExitCode::SUCCESS)
}
/// The engine, until it is told to stop. `up` is called with its address once it answers there.
async fn serve_on(listener: tokio::net::TcpListener, up: impl FnOnce(&str)) -> Result<()> {
    if which::which("git").is_err() { bail!("{}", say!("git was not found on this computer. Install it and open Interline again", "ไม่พบ git ในเครื่อง ติดตั้งก่อนแล้วเปิดใหม่")); }
    let port = listener.local_addr()?.port();
    let bridge = bridge::Bridge::new();
    mcp::listen(bridge.clone()).await?;
    let b = bridge.clone();
    tokio::spawn(bridge.memory.clone().watch(move |memory| b.push(&Push::Memory { memory })));
    tokio::spawn(sessions::watch(bridge.clone()));
    accounts::read_shell(&accounts::load()?).await; // before the remotes and helpers that need it
    guard::start();
    let remotes = remote::Remotes::new(bridge.clone());
    let hosts = host::Hosts::new(bridge.clone());
    let people = people::People::new(bridge.clone(), hosts.clone());
    let _ = bridge.people.set(Arc::downgrade(&people));
    let discord = discord::Discord::new(bridge.clone(), hosts.clone(), people.clone());
    let _ = people.discord.set(Arc::downgrade(&discord));
    let all = Arc::new(http::All { discord: discord.clone(), people: people.clone(), errands: errand::Errands::new(bridge.clone(), remotes.clone()), remotes, hosts, updates: update::Updates::new(bridge.clone()), limits: limits::Limits::new(bridge.clone()), improve: improve::Improve::new(bridge.clone()), bridge });
    let _ = all.bridge.limits.set(Arc::downgrade(&all.limits));
    tokio::spawn(all.bridge.clone().pick_up());
    people.follow();
    discord.follow();
    tokio::spawn(discord.clone().parade());
    tokio::task::spawn_blocking(files::tidy);
    tokio::spawn(all.updates.clone().watch());
    tokio::spawn(all.limits.clone().watch());
    tokio::spawn(all.hosts.clone().wait_for_quota());
    let url = format!("http://127.0.0.1:{port}");
    let app = http::router(all.clone(), port);
    up(&url);
    tokio::select! { r = axum::serve(listener, app) => r?, () = quit() => {}, () = app::QUIT.notified() => {} }
    all.discord.close();
    tokio::join!(all.errands.shutdown(), all.bridge.shutdown(), all.remotes.shutdown(), all.hosts.shutdown(), all.improve.shutdown(), all.people.close());
    Ok(())
}
async fn quit() {
    #[cfg(unix)]
    {
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).expect("signals work");
        tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = term.recv() => {} }
    }
    #[cfg(not(unix))]
    {
        use tokio::signal::windows as w;
        let (mut close, mut off, mut out) = (w::ctrl_close().expect("signals work"), w::ctrl_shutdown().expect("signals work"), w::ctrl_logoff().expect("signals work"));
        tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = close.recv() => {}, _ = off.recv() => {}, _ = out.recv() => {} }
    }
}
/// The terminal only talks to programs in its own foreground group, so this one must stay in it.
#[cfg(unix)]
fn libc_getpgrp() -> i32 { unsafe { libc::getpgrp() } }
