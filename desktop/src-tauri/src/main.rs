//! Cairn desktop: a small native shell around the local Cairn hub.
//!
//! First run checks Node and git, clones Cairn (or uses a clone the user picks), then starts the
//! background hub (`cairn service start`) and shows it in the window. The app lives in the tray:
//! closing the window hides it, Quit stops the hub too. Sign-in start launches this app with
//! `--background` (CAIRN_APP_EXE is passed to the CLI).
//!
//! Security: the hub page (http://127.0.0.1:<port>) gets no Tauri API at all; only the bundled start
//! page may call the few commands below (capabilities/default.json). Every program runs without a
//! shell. The window only ever shows the start page or the hub on loopback: any other address opens
//! in the default browser, and pages cannot open new windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod cairn;

use cairn::{AppConfig, Cairn};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Emitter, Manager, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
enum Phase {
    Checking,
    NeedsNode,
    NeedsRepo,
    Cloning,
    Starting,
    Ready,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AppState {
    phase: Phase,
    app_version: String,
    node: Option<String>,
    node_version: Option<String>,
    node_supported: bool,
    git: Option<String>,
    repo: Option<String>,
    default_repo: String,
    url: Option<String>,
    cairn_version: Option<String>,
    error: Option<String>,
    log: Vec<String>,
}

impl AppState {
    fn new(version: String) -> Self {
        AppState {
            phase: Phase::Checking,
            app_version: version,
            node: None,
            node_version: None,
            node_supported: false,
            git: None,
            repo: None,
            default_repo: cairn::default_repo().display().to_string(),
            url: None,
            cairn_version: None,
            error: None,
            log: Vec::new(),
        }
    }
}

struct Shared {
    state: Mutex<AppState>,
    busy: Mutex<bool>,
    autostart_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
    /// The hub's loopback port once it runs: the only http address the window may show.
    hub_port: Arc<Mutex<Option<u16>>>,
}

/// What the window may show: the bundled start page, or the hub on 127.0.0.1 at its own port.
fn allowed_in_window(url: &Url, hub_port: Option<u16>) -> bool {
    match url.scheme() {
        "tauri" => true,
        "http" | "https" if url.host_str() == Some("tauri.localhost") => true,
        "http" => {
            url.host_str() == Some("127.0.0.1") && url.port().is_some() && url.port() == hub_port
        }
        _ => false,
    }
}

/// Web pages and downloads the hub links to open in the default browser; nothing else leaves the window.
fn open_outside(app: &AppHandle, url: &Url) {
    let hub_page = url.scheme() == "http" && url.host_str() == Some("127.0.0.1"); // e.g. the hub docs in a new window
    if matches!(url.scheme(), "https" | "mailto") || hub_page {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

fn shared(app: &AppHandle) -> tauri::State<'_, Shared> {
    app.state::<Shared>()
}

fn update(app: &AppHandle, change: impl FnOnce(&mut AppState)) {
    let snapshot = {
        let s = shared(app);
        let mut state = s.state.lock().unwrap();
        change(&mut state);
        if state.log.len() > 200 {
            let extra = state.log.len() - 200;
            state.log.drain(0..extra);
        }
        state.clone()
    };
    let _ = app.emit_to("main", "cairn://state", snapshot);
}

fn fail(app: &AppHandle, message: impl Into<String>) {
    let message = message.into();
    update(app, |s| {
        s.phase = Phase::Error;
        s.log.push(message.clone());
        s.error = Some(message);
    });
}

fn current_cairn(app: &AppHandle) -> Option<Cairn> {
    let s = shared(app);
    let state = s.state.lock().unwrap();
    Some(Cairn {
        node: PathBuf::from(state.node.clone()?),
        repo: PathBuf::from(state.repo.clone()?),
    })
}

/// Runs `job` on a worker thread, one at a time (a second click while it works does nothing).
fn background(app: &AppHandle, job: impl FnOnce(AppHandle) + Send + 'static) {
    {
        let s = shared(app);
        let mut busy = s.busy.lock().unwrap();
        if *busy {
            return;
        }
        *busy = true;
    }
    let app = app.clone();
    thread::spawn(move || {
        job(app.clone());
        *shared(&app).busy.lock().unwrap() = false;
    });
}

/// Checks, then starts the hub when everything is there; stops at the first step that needs the user.
fn boot(app: AppHandle) {
    update(&app, |s| {
        s.phase = Phase::Checking;
        s.error = None;
    });
    let config = cairn::read_config();
    let node = cairn::find_node(&config);
    let version = node.as_deref().and_then(cairn::node_version);
    let supported = version
        .as_deref()
        .map(cairn::node_supported)
        .unwrap_or(false);
    let git = cairn::find_git();
    update(&app, |s| {
        s.node = node.as_ref().map(|p| p.display().to_string());
        s.node_version = version.clone();
        s.node_supported = supported;
        s.git = git.as_ref().map(|p| p.display().to_string());
    });
    if node.is_none() || !supported {
        update(&app, |s| s.phase = Phase::NeedsNode);
        return;
    }
    let repo = std::env::var_os("CAIRN_REPO")
        .map(PathBuf::from)
        .or(config.repo.clone())
        .unwrap_or_else(cairn::default_repo);
    if !cairn::is_cairn_repo(&repo) {
        update(&app, |s| {
            s.repo = None;
            s.phase = Phase::NeedsRepo;
            if config.repo.is_some() {
                s.error = Some(format!("{} is not a Cairn folder any more. Pick another one, or let Cairn download its own copy.", repo.display()));
            }
        });
        return;
    }
    update(&app, |s| s.repo = Some(repo.display().to_string()));
    start_hub(&app);
}

fn start_hub(app: &AppHandle) {
    let Some(cairn) = current_cairn(app) else {
        return;
    };
    update(app, |s| {
        s.phase = Phase::Starting;
        s.log
            .push("Starting the Cairn hub in the background…".into());
    });
    if let Err(error) = cairn.call(&["service", "start"]) {
        return fail(app, format!("The hub did not start: {error}"));
    }
    match cairn::status(&cairn) {
        Ok(status) if status.running => {
            let Some(url) = status.url.as_deref().and_then(cairn::safe_hub_url) else {
                return fail(app, "The hub answered with an address that is not on this computer; it was not opened.");
            };
            if let Some(item) = shared(app).autostart_item.lock().unwrap().as_ref() {
                let _ = item.set_checked(status.autostart.unwrap_or(false));
            }
            update(app, |s| {
                s.phase = Phase::Ready;
                s.url = Some(url.to_string());
                s.cairn_version = status.version.clone();
                s.log.push(format!(
                    "Cairn {} is running.",
                    status.version.clone().unwrap_or_default()
                ));
            });
            *shared(app).hub_port.lock().unwrap() = url.port();
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.navigate(url);
            }
        }
        Ok(_) => fail(
            app,
            "The hub started but does not answer yet. Try again in a moment.",
        ),
        Err(error) => fail(app, error),
    }
}

fn clone_into(app: &AppHandle, target: PathBuf) {
    let Some(git) = cairn::find_git() else {
        update(app, |s| s.phase = Phase::NeedsRepo);
        return fail(
            app,
            "Git is needed to download Cairn. Install Git for Windows, then try again.",
        );
    };
    if target.exists()
        && std::fs::read_dir(&target)
            .map(|mut d| d.next().is_some())
            .unwrap_or(true)
    {
        return fail(app, format!("{} already exists and is not empty: pick it as your Cairn folder, or move it away.", target.display()));
    }
    update(app, |s| {
        s.phase = Phase::Cloning;
        s.log
            .push(format!("Downloading Cairn from {} …", cairn::REPO_URL));
    });
    if let Some(parent) = target.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let mut command = std::process::Command::new(git);
    command
        .args([
            "-c",
            "core.symlinks=false",
            "-c",
            "protocol.ext.allow=never",
            "clone",
            "--quiet",
            "--single-branch",
            "--branch",
            "main",
            cairn::REPO_URL,
        ])
        .arg(&target)
        .env("GIT_TERMINAL_PROMPT", "0");
    match cairn::run(&mut command) {
        Ok(out) if out.status.success() && cairn::is_cairn_repo(&target) => {
            let mut config = cairn::read_config();
            config.repo = None; // the default clone needs no setting
            if let Err(e) = cairn::write_config(&config) {
                update(app, |s| s.log.push(e));
            }
            update(app, |s| {
                s.repo = Some(target.display().to_string());
                s.log.push("Cairn downloaded.".into());
            });
            start_hub(app);
        }
        Ok(out) => fail(
            app,
            format!(
                "Download failed: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            ),
        ),
        Err(e) => fail(app, format!("Download failed: {e}")),
    }
}

// ---- commands for the bundled start page only (see capabilities/default.json) ----

#[tauri::command]
fn get_state(app: AppHandle) -> AppState {
    shared(&app).state.lock().unwrap().clone()
}

#[tauri::command]
fn retry(app: AppHandle) {
    background(&app, boot);
}

#[tauri::command]
fn use_default_repo(app: AppHandle) {
    background(&app, |app| clone_into(&app, cairn::default_repo()));
}

#[tauri::command]
fn pick_repo(app: AppHandle) {
    let handle = app.clone();
    app.dialog()
        .file()
        .set_title("Choose your Cairn folder")
        .pick_folder(move |picked| {
            let Some(path) = picked.and_then(|p| p.into_path().ok()) else {
                return;
            };
            if !cairn::is_cairn_repo(&path) {
                update(&handle, |s| {
                    s.error = Some(format!(
                        "{} is not a Cairn folder (no cli/bin/cairn.mjs).",
                        path.display()
                    ))
                });
                return;
            }
            let mut config: AppConfig = cairn::read_config();
            config.repo = Some(path.clone());
            if let Err(e) = cairn::write_config(&config) {
                return fail(&handle, e);
            }
            update(&handle, |s| {
                s.error = None;
                s.repo = Some(path.display().to_string());
            });
            background(&handle, |app| start_hub(&app));
        });
}

/// Opens a download page; only these two fixed addresses.
#[tauri::command]
fn open_download(app: AppHandle, what: String) -> Result<(), String> {
    let url = match what.as_str() {
        "node" => "https://nodejs.org/en/download",
        "git" => "https://git-scm.com/downloads/win",
        _ => return Err("unknown download".into()),
    };
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

// ---- window and tray ----

fn show_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn restart_hub(app: &AppHandle) {
    background(app, |app| {
        let Some(cairn) = current_cairn(&app) else {
            return boot(app);
        };
        update(&app, |s| s.log.push("Restarting the hub…".into()));
        if let Err(e) = cairn.call(&["service", "restart"]) {
            return fail(&app, format!("Restart failed: {e}"));
        }
        start_hub(&app);
    });
}

fn set_autostart(app: &AppHandle, on: bool) {
    background(app, move |app| {
        let Some(cairn) = current_cairn(&app) else {
            return;
        };
        let result = cairn.call(&["service", "autostart", if on { "on" } else { "off" }]);
        if let Some(item) = shared(&app).autostart_item.lock().unwrap().as_ref() {
            let _ = item.set_checked(if result.is_ok() { on } else { !on });
        }
        if let Err(e) = result {
            update(&app, |s| {
                s.log.push(format!("Sign-in start not changed: {e}"))
            });
        }
    });
}

fn quit(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || {
        if let Some(cairn) = current_cairn(&app) {
            let _ = cairn.call(&["service", "stop"]);
        }
        app.exit(0);
    });
}

/// Signed app update (feature `updater`): the signature is checked against the public key built in,
/// and its signed version must match the announced one (no downgrade to an old signed build).
#[cfg(feature = "updater")]
fn check_app_update(app: &AppHandle) {
    use tauri_plugin_updater::UpdaterExt;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let note = |text: String| update(&app, |s| s.log.push(text));
        let updater = match app.updater() {
            Ok(updater) => updater,
            Err(e) => return note(format!("App update check unavailable: {e}")),
        };
        match updater.check().await {
            Ok(Some(found)) => {
                note(format!("Installing Cairn desktop {}…", found.version));
                match found.download_and_install(|_, _| {}, || {}).await {
                    Ok(()) => app.restart(),
                    Err(e) => note(format!("App update failed: {e}")),
                }
            }
            Ok(None) => note("Cairn desktop is up to date.".into()),
            Err(e) => note(format!("App update check failed: {e}")),
        }
    });
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open Cairn", true, None::<&str>)?;
    let restart = MenuItem::with_id(app, "restart", "Restart the hub", true, None::<&str>)?;
    let autostart = CheckMenuItem::with_id(
        app,
        "autostart",
        "Start when I sign in",
        true,
        false,
        None::<&str>,
    )?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit Cairn", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let separator2 = PredefinedMenuItem::separator(app)?;
    #[cfg(feature = "updater")]
    let app_update = MenuItem::with_id(
        app,
        "app-update",
        "Check for app updates",
        true,
        None::<&str>,
    )?;
    #[cfg(feature = "updater")]
    let items: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> = vec![
        &open,
        &restart,
        &separator,
        &autostart,
        &app_update,
        &separator2,
        &quit_item,
    ];
    #[cfg(not(feature = "updater"))]
    let items: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> = vec![
        &open,
        &restart,
        &separator,
        &autostart,
        &separator2,
        &quit_item,
    ];
    let menu = Menu::with_items(app, &items)?;
    *shared(app).autostart_item.lock().unwrap() = Some(autostart.clone());
    let icon = app.default_window_icon().cloned().expect("bundled icon");
    TrayIconBuilder::with_id("cairn")
        .icon(icon)
        .tooltip("Cairn")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "open" => show_window(app),
            "restart" => restart_hub(app),
            "autostart" => {
                let on = shared(app)
                    .autostart_item
                    .lock()
                    .unwrap()
                    .as_ref()
                    .and_then(|i| i.is_checked().ok())
                    .unwrap_or(false);
                set_autostart(app, on);
            }
            "quit" => quit(app),
            #[cfg(feature = "updater")]
            "app-update" => check_app_update(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_window(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

fn build_window(app: &AppHandle) -> tauri::Result<()> {
    let port = shared(app).hub_port.clone();
    let nav_app = app.clone();
    let new_app = app.clone();
    WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("Cairn")
        .inner_size(1360.0, 900.0)
        .min_inner_size(900.0, 600.0)
        .visible(false)
        .on_navigation(move |url| {
            let ok = allowed_in_window(url, *port.lock().unwrap());
            if !ok {
                open_outside(&nav_app, url);
            }
            ok
        })
        .on_new_window(move |url, _features| {
            open_outside(&new_app, &url);
            NewWindowResponse::Deny
        })
        .build()?;
    Ok(())
}

fn main() {
    let background_start = std::env::args().any(|arg| arg == "--background");
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_window(app)
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init());
    #[cfg(feature = "updater")]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    builder
        .manage(Shared {
            state: Mutex::new(AppState::new(env!("CARGO_PKG_VERSION").to_string())),
            busy: Mutex::new(false),
            autostart_item: Mutex::new(None),
            hub_port: Arc::new(Mutex::new(None)),
        })
        .invoke_handler(tauri::generate_handler![
            get_state,
            retry,
            use_default_repo,
            pick_repo,
            open_download
        ])
        .setup(move |app| {
            build_window(app.handle())?;
            build_tray(app.handle())?;
            if !background_start {
                show_window(app.handle());
            }
            background(app.handle(), boot);
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window keeps Cairn in the tray; Quit in the tray menu stops it.
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .run(tauri::generate_context!())
        .expect("Cairn could not start");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_shows_only_the_start_page_and_the_hub() {
        let url = |s: &str| Url::parse(s).unwrap();
        assert!(allowed_in_window(
            &url("tauri://localhost/index.html"),
            None
        ));
        assert!(allowed_in_window(
            &url("http://tauri.localhost/index.html"),
            None
        ));
        assert!(allowed_in_window(
            &url("http://127.0.0.1:4777/#/settings"),
            Some(4777)
        ));
        assert!(
            !allowed_in_window(&url("http://127.0.0.1:4777/"), None),
            "no hub address before the hub runs"
        );
        assert!(
            !allowed_in_window(&url("http://127.0.0.1:5000/"), Some(4777)),
            "another local service"
        );
        assert!(!allowed_in_window(
            &url("http://localhost:4777/"),
            Some(4777)
        ));
        assert!(!allowed_in_window(&url("https://example.com/"), Some(4777)));
        assert!(!allowed_in_window(&url("file:///C:/Windows/"), Some(4777)));
    }
}
