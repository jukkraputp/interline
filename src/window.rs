//! The app's window, menu and place in the Dock. Closing the window lets go of the page, and with it
//! most of the memory. Sessions and remotes go on until the app is quit, and the menu bar says how they are.
use crate::lang::tr;
use crate::say;
use crate::glance::Glance;
use muda::{Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
use tao::dpi::LogicalSize;
use tao::event::{Event, StartCause, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget};
use tao::platform::macos::EventLoopWindowTargetExtMacOS;
use tao::window::{Window, WindowBuilder};
use tray_icon::{Icon, TrayIcon, TrayIconBuilder};
use wry::{NewWindowResponse, WebView, WebViewBuilder};

enum Ask { Menu(String), Title(String), Glance(Glance), EngineGone }

/// A plain message, for when there is no window to put it in.
pub fn say(title: &str, text: &str) { dialog(title, text, tr("Close", "ปิด"), None); }
/// Whether the person pressed `yes`. The words go in as arguments, so nothing in them is run.
fn dialog(title: &str, text: &str, yes: &str, no: Option<&str>) -> bool {
    let buttons = if no.is_some() { "{item 4 of argv, item 3 of argv}" } else { "{item 3 of argv}" };
    let script = format!("on run argv\nactivate\nreturn button returned of (display dialog (item 2 of argv) with title (item 1 of argv) buttons {buttons} default button (item 3 of argv))\nend run");
    Command::new("osascript").args(["-e", &script, title, text, yes, no.unwrap_or("")]).output().is_ok_and(|o| String::from_utf8_lossy(&o.stdout).trim() == yes)
}
fn outside(url: &str) { if url.starts_with("https://") || url.starts_with("http://") { let _ = Command::new("open").arg(url).status(); } }

type Shown = Option<(Window, WebView)>;
fn show(target: &EventLoopWindowTarget<Ask>, url: &str, proxy: &EventLoopProxy<Ask>) -> Shown {
    let window = WindowBuilder::new().with_title("Interline").with_inner_size(LogicalSize::new(1240.0, 820.0)).with_min_inner_size(LogicalSize::new(420.0, 520.0)).build(target).map_err(|e| eprintln!("{e}")).ok()?;
    let (tell, home) = (proxy.clone(), url.to_string());
    let view = WebViewBuilder::new()
        .with_url(url)
        .with_accept_first_mouse(true)
        .with_document_title_changed_handler(move |t| { let _ = tell.send_event(Ask::Title(t)); })
        // Only Interline's own page belongs in this window. Everything else goes to the browser.
        .with_navigation_handler(move |to| { let own = to.starts_with(&home) || to.starts_with("about:"); if !own { outside(&to); } own })
        .with_new_window_req_handler(|to, _| { outside(&to); NewWindowResponse::Deny })
        .build(&window).map_err(|e| eprintln!("{e}")).ok()?;
    Some((window, view))
}
/// Without an Edit menu, ⌘C and ⌘V do nothing in a Mac window.
fn menu() -> Result<Menu, Box<dyn std::error::Error>> {
    let key = |k: &str| k.parse().ok();
    let line = PredefinedMenuItem::separator;
    let menu = Menu::new();
    menu.append_items(&[
        &Submenu::with_items("Interline", true, &[
            &MenuItem::with_id("app", tr("About and updates", "เกี่ยวกับและอัปเดต"), true, None), &line(),
            &MenuItem::with_id("projects", tr("Settings…", "ตั้งค่า…"), true, key("CmdOrCtrl+,")), &line(),
            &PredefinedMenuItem::hide(Some(tr("Hide Interline", "ซ่อน Interline"))), &PredefinedMenuItem::hide_others(Some(tr("Hide Others", "ซ่อนแอพอื่น"))), &PredefinedMenuItem::show_all(Some(tr("Show All", "แสดงทั้งหมด"))), &line(),
            &MenuItem::with_id("quit", tr("Quit Interline", "ออกจาก Interline"), true, key("CmdOrCtrl+Q")),
        ])?,
        &Submenu::with_items(tr("File", "ไฟล์"), true, &[&MenuItem::with_id("home", tr("New Session", "session ใหม่"), true, key("CmdOrCtrl+N")), &line(), &PredefinedMenuItem::close_window(Some(tr("Close Window", "ปิดหน้าต่าง")))])?,
        &Submenu::with_items(tr("Edit", "แก้ไข"), true, &[
            &PredefinedMenuItem::undo(Some(tr("Undo", "เลิกทำ"))), &PredefinedMenuItem::redo(Some(tr("Redo", "ทำซ้ำ"))), &line(),
            &PredefinedMenuItem::cut(Some(tr("Cut", "ตัด"))), &PredefinedMenuItem::copy(Some(tr("Copy", "คัดลอก"))), &PredefinedMenuItem::paste(Some(tr("Paste", "วาง"))), &PredefinedMenuItem::select_all(Some(tr("Select All", "เลือกทั้งหมด"))),
        ])?,
        &Submenu::with_items(tr("Window", "หน้าต่าง"), true, &[&PredefinedMenuItem::minimize(Some(tr("Minimize", "ย่อ"))), &PredefinedMenuItem::fullscreen(Some(tr("Enter Full Screen", "เต็มจอ")))])?,
    ])?;
    Ok(menu)
}

/// The mark in one ink, so that macOS can draw it for a light or a dark bar. Its stop is filled while something works.
fn mark(busy: bool) -> Option<Icon> {
    let ink: &[u8] = if busy { include_bytes!("../assets/bar-busy.alpha") } else { include_bytes!("../assets/bar-idle.alpha") };
    Icon::from_rgba_with_scale(ink.iter().flat_map(|a| [0, 0, 0, *a]).collect(), 36, 36, 2.0).ok()
}
fn bar_menu(g: &Glance) -> Result<Menu, Box<dyn std::error::Error>> {
    let menu = Menu::new();
    let line = PredefinedMenuItem::separator;
    menu.append_items(&[&MenuItem::new(g.head(), false, None), &line()])?;
    // A single & would mark a shortcut key.
    for r in &g.rows { menu.append(&MenuItem::with_id(format!("s/{}", r.id), r.text.replace('&', "&&"), true, None))?; }
    if g.more() > 0 { menu.append(&MenuItem::with_id("home", say!("{} more sessions", "อีก {} session", g.more()), true, None))?; }
    if !g.rows.is_empty() { menu.append(&line())?; }
    if let Some(v) = &g.newer { menu.append(&MenuItem::with_id("app", say!("Version {v} is out", "มีเวอร์ชัน {v}"), true, None))?; }
    menu.append_items(&[&MenuItem::with_id("show", tr("Open Interline", "เปิด Interline"), true, None), &MenuItem::with_id("home", tr("New Session", "session ใหม่"), true, None), &line(), &MenuItem::with_id("quit", tr("Quit Interline", "ออกจาก Interline"), true, None)])?;
    Ok(menu)
}
/// The number beside the mark is how many wait for the person.
fn set_bar(bar: &mut Option<TrayIcon>, g: &Glance) -> Result<(), Box<dyn std::error::Error>> {
    if !g.on { *bar = None; return Ok(()); }
    let menu = Box::new(bar_menu(g)?);
    if bar.is_none() { *bar = Some(TrayIconBuilder::new().build()?); }
    if let Some(b) = bar {
        b.set_icon_templated(mark(g.working > 0))?;
        b.set_title((g.waiting > 0).then(|| g.waiting.to_string()));
        b.set_tooltip(Some(format!("Interline {}", g.head())))?;
        b.set_menu(Some(menu));
    }
    Ok(())
}

/// Runs until the app is quit, and does not return. `engine` is None when another Interline does the work.
/// `leave` is called last, when everything has closed.
pub fn open(url: String, engine: Option<JoinHandle<anyhow::Result<()>>>, leave: impl Fn() + 'static) -> ! {
    let events = EventLoopBuilder::<Ask>::with_user_event().build();
    let proxy = events.create_proxy();
    let tell = proxy.clone();
    MenuEvent::set_event_handler(Some(Arc::new(move |e: MenuEvent| { let _ = tell.send_event(Ask::Menu(e.id().0.clone())); })));
    // The engine also ends by itself: for an update, or when the system tells it to.
    let (mine, ended) = (engine.is_some(), Arc::new(AtomicBool::new(engine.is_none())));
    if let Some(e) = engine {
        let (tell, ended) = (proxy.clone(), ended.clone());
        std::thread::spawn(move || {
            if let Ok(Err(e)) = e.join() { eprintln!("{e:#}"); }
            ended.store(true, Ordering::Relaxed);
            let _ = tell.send_event(Ask::EngineGone);
        });
    }
    let (tell, from) = (proxy.clone(), url.clone());
    std::thread::spawn(move || {
        let mut last = None;
        loop {
            let now = crate::app::glance(&from);
            if let Some(g) = &now && now != last { if tell.send_event(Ask::Glance(g.clone())).is_err() { return; } last = now; }
            std::thread::sleep(Duration::from_secs(2));
        }
    });
    let (mut menu, mut spoken) = (menu().map_err(|e| eprintln!("{e}")).ok(), crate::lang::thai());
    let mut shown: Shown = None;
    let mut bar: Option<TrayIcon> = None;
    events.run(move |event, target, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::NewEvents(StartCause::Init) => { if let Some(m) = &menu { m.init_for_nsapp(); } shown = show(target, &url, &proxy); }
            Event::Reopen { .. } => match &shown { Some((w, _)) => { w.set_minimized(false); w.set_focus(); } None => shown = show(target, &url, &proxy) },
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => shown = None,
            // The page's title starts with how many sessions wait: "(2) Waiting for you - Interline".
            Event::UserEvent(Ask::Title(t)) => target.set_badge_label(t.strip_prefix('(').and_then(|t| t.split_once(')')).map(|(n, _)| n.to_string())),
            Event::UserEvent(Ask::Glance(g)) => {
                if g.thai != spoken {
                    spoken = g.thai;
                    crate::lang::set(spoken);
                    if let Ok(m) = self::menu() { m.init_for_nsapp(); menu = Some(m); }
                }
                if let Err(e) = set_bar(&mut bar, &g) { eprintln!("menu bar: {e}"); }
                // Without a window there is no title to go by.
                if shown.is_none() { target.set_badge_label((g.waiting > 0).then(|| g.waiting.to_string())); }
            }
            Event::UserEvent(Ask::Menu(id)) if id == "show" => match &shown { Some((w, _)) => { w.set_minimized(false); w.set_focus(); } None => shown = show(target, &url, &proxy) },
            Event::UserEvent(Ask::Menu(id)) if id == "quit" => {
                let busy = if mine { crate::app::busy(&url) } else { 0 };
                if busy == 0 || dialog(tr("Quit Interline", "ออกจาก Interline"), &say!("{busy} at work. Quitting now stops them. The conversations are kept and can go on", "มี {busy} งานกำลังทำอยู่ ถ้าออกตอนนี้งานจะหยุด บทสนทนายังอยู่และทำต่อได้"), tr("Quit", "ออก"), Some(tr("Do not quit", "ไม่ออก"))) { *flow = ControlFlow::Exit; }
            }
            Event::UserEvent(Ask::Menu(id)) => {
                if shown.is_none() { shown = show(target, &url, &proxy); }
                if let Some((w, v)) = &shown { w.set_minimized(false); w.set_focus(); let _ = v.load_url(&format!("{url}/#/{id}")); }
            }
            Event::UserEvent(Ask::EngineGone) => *flow = ControlFlow::Exit,
            Event::LoopDestroyed => {
                (shown, bar) = (None, None);
                if mine { crate::app::QUIT.notify_one(); }
                // Sessions and remotes close first. They are given a moment, not for ever.
                let until = Instant::now() + Duration::from_secs(10);
                while !ended.load(Ordering::Relaxed) && Instant::now() < until { std::thread::sleep(Duration::from_millis(50)); }
                leave();
            }
            _ => {}
        }
    })
}
