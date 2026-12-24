#![cfg_attr(windows, windows_subsystem = "windows")]
use cyberapple_board::model::{clean_single_line, now_ms, BoardState, APP_NAME};
use cyberapple_board::server::{self, flush_on_exit_blocking, AppState};
use cyberapple_board::store::Store;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::Duration;
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use tao::dpi::LogicalSize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoop};
use tao::window::{Theme, WindowBuilder};
use wry::{WebContext, WebViewBuilder};

/// Per-user WebView2 cache. Keeping it out of the exe folder keeps the installed tree clean and
/// allows the installer folder to live in a read-only location or custom /D= path.
fn webview_cache_dir() -> PathBuf {
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        PathBuf::from(local).join("CyberAppleBoard").join("WebView2")
    } else {
        std::env::temp_dir().join(format!("{APP_NAME}-WebView2"))
    }
}

const DEFAULT_PORT: u16 = 47821;

const USAGE: &str = "\
CyberApple Board — local-first cyberpunk whiteboard + workflow engine

USAGE:
  cyberapple-board [OPTIONS] [FILE.cboard]

GUI OPTIONS:
  FILE.cboard            Open this board (created if missing when a path is given)
  --port <u16>           Loopback port for UI + MCP (default 47821; use 0 to auto-pick)
  --data-dir <dir>       Workspace directory for dialogs + welcome board
  --server               Headless: serve UI + MCP only (no WebView window) for automation/tests
  --reset-welcome        Rebuild the seeded welcome board (overwrites welcome.cboard in workspace)
  --help                 Show this help
  --version              Print version

Default workspace: %USERPROFILE%\\Documents\\CyberAppleBoard
MCP endpoint while running: http://127.0.0.1:<port>/mcp  (Streamable HTTP, JSON-RPC 2.0)
";

#[derive(Default)]
struct Cli {
    file: Option<String>,
    port: u16,
    data_dir: Option<String>,
    server: bool,
    reset_welcome: bool,
    help: bool,
    version: bool,
}

fn parse_cli() -> Result<Cli, String> {
    let mut cli = Cli { port: DEFAULT_PORT, ..Default::default() };
    let mut it = std::env::args().skip(1);
    while let Some(a) = it.next() {
        match a.as_str() {
            "--help" | "-h" => cli.help = true,
            "--version" | "-V" => cli.version = true,
            "--server" => cli.server = true,
            "--reset-welcome" => cli.reset_welcome = true,
            "--port" => {
                let raw = it.next().ok_or_else(|| "--port needs a number (1-65535, 0 = auto)".to_string())?;
                cli.port = raw.parse::<u16>().map_err(|_| format!("invalid port '{raw}'"))?;
            }
            "--data-dir" => {
                let raw = it.next().ok_or_else(|| "--data-dir needs a path".to_string())?;
                cli.data_dir = Some(raw);
            }
            other if other.starts_with("--") => return Err(format!("unknown option '{other}'")),
            _ => {
                if cli.file.is_some() {
                    return Err("only one board path may be opened at a time".into());
                }
                cli.file = Some(a);
            }
        }
    }
    Ok(cli)
}

fn home_dir() -> PathBuf {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

fn resolve_data_dir(cli: &Cli) -> PathBuf {
    match cli.data_dir.as_deref() {
        Some(raw) => {
            let p = PathBuf::from(raw.trim());
            if p.is_absolute() {
                p
            } else {
                std::env::current_dir().map(|d| d.join(&p)).unwrap_or(p)
            }
        }
        None => home_dir().join("Documents").join("CyberAppleBoard"),
    }
}

fn pick_free_port() -> u16 {
    for p in (DEFAULT_PORT + 1)..=(DEFAULT_PORT + 200) {
        if std::net::TcpListener::bind(("127.0.0.1", p)).is_ok() {
            return p;
        }
    }
    DEFAULT_PORT + 1
}

fn patch_seed_port(board: &mut BoardState, port: u16) {
    if port == DEFAULT_PORT || port == 0 {
        return;
    }
    let old = DEFAULT_PORT.to_string();
    let new = port.to_string().replace(" ", "");
    for it in &mut board.items {
        if !it.text.is_empty() {
            it.text = it.text.replace(&old, &new);
        }
        if it.url.contains(&old) {
            it.url = it.url.replace(&old, &new);
        }
    }
    for issue in &mut board.workflow.issues {
        if issue.description.contains(&old) {
            issue.description = issue.description.replace(&old, &new);
        }
    }
    board.updated_ms = now_ms();
}

fn title_from_path(path: &Path) -> String {
    path.file_stem()
        .and_then(|s| s.to_str())
        .map(|s| clean_single_line(s, 96))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Untitled Board".into())
}

fn load_initial_store(cli: &Cli, data_dir: &Path) -> Result<Store, String> {
    if let Some(raw) = cli.file.as_deref() {
        let raw_trim = raw.trim().trim_matches('"');
        let direct = PathBuf::from(raw_trim);
        if direct.is_file() {
            if direct.extension().and_then(|s| s.to_str()).map(|s| s.eq_ignore_ascii_case("cboard")).unwrap_or(false) {
                return Store::from_file_clean(direct);
            }
            // Any valid archive is allowed when the extension is omitted but bytes exist.
            if let Ok(s) = Store::from_file_clean(direct.clone()) {
                return Ok(s);
            }
            return Err(format!("not a .cboard archive: {}", direct.display()));
        }
        let target = server::normalize_cboard_path(raw_trim, data_dir)?;
        if target.is_file() {
            return Store::from_file_clean(target);
        }
        let mut store = Store::blank(&title_from_path(&target));
        store.path = Some(target);
        // A path explicitly requested on launch is an unsaved destination archive; autosave
        // materializes it once the board is quiet, even before the first content edit.
        store.dirty = true;
        return Ok(store);
    }
    let welcome_path = data_dir.join("welcome.cboard");
    if cli.reset_welcome || !welcome_path.is_file() {
        let mut store = Store::welcome("CYBERAPPLE // BOARD", welcome_path);
        patch_seed_port(&mut store.board, cli.port);
        return Ok(store);
    }
    Store::from_file_clean(welcome_path)
}

fn show_fatal(title: &str, message: &str) {
    eprintln!("{title}: {message}");
    let _ = rfd::MessageDialog::new()
        .set_level(rfd::MessageLevel::Error)
        .set_title(title)
        .set_description(message)
        .set_buttons(rfd::MessageButtons::Ok)
        .show();
}

fn choose_port(cli: &Cli) -> Result<u16, String> {
    if cli.port == 0 {
        Ok(pick_free_port())
    } else {
        Ok(cli.port)
    }
}

fn run_gui(shared: AppState, port: u16) -> Result<(), String> {
    let url = format!("http://127.0.0.1:{port}/");
    let event_loop = EventLoop::new();
    let window = WindowBuilder::new()
        .with_title(format!("{APP_NAME} — local-first whiteboard"))
        .with_inner_size(LogicalSize::new(1480.0, 920.0))
        .with_min_inner_size(LogicalSize::new(1024.0, 640.0))
        .with_maximized(true)
        .with_theme(Some(Theme::Dark))
        .build(&event_loop)
        .map_err(|e| format!("cannot create desktop window: {e}"))?;

    let base = format!("http://127.0.0.1:{port}");
    let hwnd = window
        .window_handle()
        .map(|h| match h.as_raw() {
            RawWindowHandle::Win32(w) => w.hwnd.get(),
            _ => 0,
        })
        .unwrap_or(0);
    shared.set_parent_hwnd(hwnd);
    let cache_dir = webview_cache_dir();
    let _ = std::fs::create_dir_all(&cache_dir);
    let mut web_context = WebContext::new(Some(cache_dir));
    let _webview = WebViewBuilder::new_with_web_context(&mut web_context)
        .with_url(&url)
        .with_background_color((7, 11, 20, 255))
        .with_devtools(cfg!(debug_assertions))
        .with_navigation_handler(move |nav: String| {
            if nav.starts_with(&base) || nav == "about:blank" {
                return true;
            }
            // Never navigate the app window off-board; open real web links in the system browser.
            if nav.starts_with("http://") || nav.starts_with("https://") {
                let _ = webbrowser::open(&nav);
            }
            false
        })
        .build(&window)
        .map_err(|e| format!("cannot start WebView2 (install Microsoft Edge WebView2 Runtime): {e}"))?;

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => {
                let _ = flush_on_exit_blocking(&shared);
                *control_flow = ControlFlow::Exit;
            }
            _ => {}
        }
    });
    #[allow(unreachable_code)]
    Ok(())
}

fn main() {
    let cli = match parse_cli() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("cyberapple-board: {e}\n\n{USAGE}");
            std::process::exit(2);
        }
    };
    if cli.help {
        println!("{USAGE}");
        return;
    }
    if cli.version {
        println!("{} {}", APP_NAME, env!("CARGO_PKG_VERSION"));
        return;
    }

    let port = match choose_port(&cli) {
        Ok(p) => p,
        Err(e) => {
            show_fatal("CyberApple Board", &e);
            std::process::exit(1);
        }
    };
    let data_dir = resolve_data_dir(&cli);
    if let Err(e) = std::fs::create_dir_all(&data_dir) {
        show_fatal("CyberApple Board", &format!("cannot create workspace {}: {e}", data_dir.display()));
        std::process::exit(1);
    }
    let store = match load_initial_store(&cli, &data_dir) {
        Ok(s) => s,
        Err(e) => {
            show_fatal("CyberApple Board", &e);
            std::process::exit(1);
        }
    };
    let shared = server::new_shared(store, port, data_dir.clone());
    let (ready_tx, ready_rx) = mpsc::channel();
    let _runtime = server::start_runtime_thread(shared.clone(), ready_tx);
    match ready_rx.recv_timeout(Duration::from_secs(10)) {
        Ok(Ok(bound)) => {
            if cli.server {
                println!("READY http://127.0.0.1:{bound}/");
                println!("MCP   http://127.0.0.1:{bound}/mcp");
                println!("DATA  {}", data_dir.display());
                loop {
                    std::thread::sleep(Duration::from_secs(3600));
                }
            } else if let Err(e) = run_gui(shared, bound) {
                show_fatal("CyberApple Board", &e);
                std::process::exit(1);
            }
        }
        Ok(Err(e)) => {
            show_fatal(
                "CyberApple Board — port busy",
                &format!("{e}\n\nAnother CyberApple Board may already be running on port {port}. Close it, or pass --port <other> (for example --port {}).", port + 1),
            );
            std::process::exit(1);
        }
        Err(_) => {
            show_fatal("CyberApple Board", "local engine did not become ready within 10 seconds");
            std::process::exit(1);
        }
    }
}
