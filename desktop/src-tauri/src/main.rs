//! Cairn desktop: Cairn as an installed app.
//!
//! The installer ships Cairn and its Node runtime. On start the app runs Cairn's engine in the
//! background (`cairn service start`) and shows its screens in the window. It lives in the tray:
//! closing the window hides it, Quit stops the engine too. Sign-in start launches this app with
//! `--background` (CAIRN_APP_EXE is passed to the CLI). Signed app updates bring new versions of
//! Cairn with them; they install on their own unless the user turns that off.
//!
//! Security: Cairn's screens (http://127.0.0.1:<port>) get no Tauri API at all; only the bundled
//! start page may call `get_state` and `retry` (capabilities/default.json). Every program runs
//! without a shell. The window only ever shows the start page or Cairn on loopback: any other
//! address opens in the default browser, and pages cannot open new windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
// Without the updater (no signing keys configured) its settings and the update phase go unused.
#![cfg_attr(not(feature = "updater"), allow(dead_code))]

mod cairn;
mod cli_shim;

use cairn::Cairn;
use serde::Serialize;
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Emitter, Manager, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_opener::OpenerExt;

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
enum Phase {
    Checking,
    Starting,
    Ready,
    Updating,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AppState {
    phase: Phase,
    app_version: String,
    cairn_version: Option<String>,
    url: Option<String>,
    error: Option<String>,
    log: Vec<String>,
    /// The version being installed while the phase is `updating`.
    update: Option<String>,
}

struct Shared {
    state: Mutex<AppState>,
    busy: Mutex<bool>,
    cairn: Mutex<Option<Cairn>>,
    autostart_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
    #[allow(dead_code)] // used by the updater build
    auto_update_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
    #[allow(dead_code)]
    update_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    /// Cairn's loopback port once it runs: the only http address the window may show.
    port: Arc<Mutex<Option<u16>>>,
}

/// What the window may show: the bundled start page, or Cairn on 127.0.0.1 at its own port.
fn allowed_in_window(url: &Url, port: Option<u16>) -> bool {
    match url.scheme() {
        "tauri" => true,
        "http" | "https" if url.host_str() == Some("tauri.localhost") => true,
        "http" => url.host_str() == Some("127.0.0.1") && url.port().is_some() && url.port() == port,
        _ => false,
    }
}

/// Web pages and mail links open in the default browser; nothing else leaves the window.
fn open_outside(app: &AppHandle, url: &Url) {
    let local_page = url.scheme() == "http" && url.host_str() == Some("127.0.0.1"); // e.g. the docs in a new window
    if matches!(url.scheme(), "https" | "mailto") || local_page {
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

fn note(app: &AppHandle, line: impl Into<String>) {
    let line = line.into();
    update(app, |s| s.log.push(line));
}

fn fail(app: &AppHandle, message: impl Into<String>) {
    let message = message.into();
    update(app, |s| {
        s.phase = Phase::Error;
        s.log.push(message.clone());
        s.error = Some(message);
    });
    show_start_page(app);
}

fn current_cairn(app: &AppHandle) -> Option<Cairn> {
    shared(app).cairn.lock().unwrap().clone()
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

/// Finds the Cairn the app ships (or a developer's clone), sets up the terminal command, starts Cairn.
fn boot(app: AppHandle) {
    update(&app, |s| {
        s.phase = Phase::Checking;
        s.error = None;
    });
    let resources = app.path().resource_dir().ok();
    let cairn = match cairn::locate(resources.as_deref()) {
        Ok(found) => found,
        Err(error) => return fail(&app, error),
    };
    if !cairn.bundled {
        let version = cairn::node_version(&cairn.node);
        if !version
            .as_deref()
            .map(cairn::node_supported)
            .unwrap_or(false)
        {
            return fail(
                &app,
                format!(
                    "Node.js {} at {} is not a supported version (22.23.4+, 24.22.1+ or 26.12.1+).",
                    version.unwrap_or_else(|| "?".into()),
                    cairn.node.display()
                ),
            );
        }
        note(
            &app,
            format!("Developer run: Cairn from {}", cairn.repo.display()),
        );
    }
    if let Err(error) = cli_shim::install(&cairn) {
        note(
            &app,
            format!("The cairn command for terminals was not set up: {error}"),
        );
    }
    *shared(&app).cairn.lock().unwrap() = Some(cairn);
    start_cairn(&app);
}

fn start_cairn(app: &AppHandle) {
    let Some(cairn) = current_cairn(app) else {
        return;
    };
    update(app, |s| {
        s.phase = Phase::Starting;
        s.log.push("Starting Cairn in the background…".into());
    });
    if let Err(error) = cairn.call(&["service", "start"]) {
        return fail(app, format!("Cairn did not start: {error}"));
    }
    match cairn::status(&cairn) {
        Ok(status) if status.running => {
            let Some(url) = status.url.as_deref().and_then(cairn::safe_hub_url) else {
                return fail(
                    app,
                    "Cairn answered with an address that is not on this computer; it was not opened.",
                );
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
            *shared(app).port.lock().unwrap() = url.port();
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.navigate(url);
            }
        }
        Ok(_) => fail(
            app,
            "Cairn started but does not answer yet. Try again in a moment.",
        ),
        Err(error) => fail(app, error),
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

// ---- window and tray ----

fn show_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn window_visible(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

/// Back to the bundled start page (an error, an update): it shows the app state.
fn show_start_page(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let on_start_page = window
            .url()
            .map(|u| u.scheme() == "tauri" || u.host_str() == Some("tauri.localhost"))
            .unwrap_or(true);
        if !on_start_page {
            if let Ok(url) = Url::parse(if cfg!(windows) {
                "http://tauri.localhost/index.html"
            } else {
                "tauri://localhost/index.html"
            }) {
                let _ = window.navigate(url);
            }
        }
    }
}

fn restart_cairn(app: &AppHandle) {
    background(app, |app| {
        let Some(cairn) = current_cairn(&app) else {
            return boot(app);
        };
        note(&app, "Restarting Cairn…");
        if let Err(e) = cairn.call(&["service", "restart"]) {
            return fail(&app, format!("Restart failed: {e}"));
        }
        start_cairn(&app);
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
            note(&app, format!("Sign-in start not changed: {e}"));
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

/// Signed app updates (feature `updater`). The signature is checked against the public key built
/// into the app, and its signed version must match the announced one (no downgrade to an old signed
/// build). Cairn's engine is stopped before the installer replaces its files.
#[cfg(feature = "updater")]
mod app_update {
    use super::*;
    use std::time::Duration;
    use tauri_plugin_updater::UpdaterExt;

    const FIRST_CHECK: Duration = Duration::from_secs(120);
    const EVERY: Duration = Duration::from_secs(6 * 3600);

    fn set_item(app: &AppHandle, text: &str) {
        if let Some(item) = shared(app).update_item.lock().unwrap().as_ref() {
            let _ = item.set_text(text);
        }
    }

    /// `install`: install what is found now (the user asked, or automatic updates allow it).
    async fn check(app: &AppHandle, install: bool) {
        let updater = match app.updater() {
            Ok(updater) => updater,
            Err(e) => return note(app, format!("Update check unavailable: {e}")),
        };
        let found = match updater.check().await {
            Ok(Some(found)) => found,
            Ok(None) => {
                set_item(app, "Check for updates (up to date)");
                return;
            }
            Err(e) => {
                set_item(app, "Check for updates (last check failed)");
                return note(app, format!("Update check failed: {e}"));
            }
        };
        let version = found.version.clone();
        if !install {
            set_item(app, &format!("Install Cairn {version} (restarts Cairn)"));
            return note(app, format!("Cairn {version} is available."));
        }
        set_item(app, &format!("Installing Cairn {version}…"));
        update(app, |s| {
            s.phase = Phase::Updating;
            s.update = Some(version.clone());
        });
        show_start_page(app);
        let bytes = match found.download(|_, _| {}, || {}).await {
            Ok(bytes) => bytes,
            Err(e) => {
                update(app, |s| s.update = None);
                set_item(app, "Check for updates (last download failed)");
                return fail(app, format!("The update could not be downloaded: {e}"));
            }
        };
        if let Some(cairn) = current_cairn(app) {
            let _ = cairn.call(&["service", "stop"]);
        }
        // On Windows the installer takes over and starts the new version when it is done.
        if let Err(e) = found.install(bytes) {
            update(app, |s| s.update = None);
            fail(app, format!("The update could not be installed: {e}"));
            return background(app, |app| start_cairn(&app));
        }
        app.restart();
    }

    fn auto_enabled() -> bool {
        cairn::read_config().auto_update
    }

    /// Checks two minutes after start, then every six hours. With automatic updates on, an update
    /// installs at once while the window is hidden; otherwise the tray offers it.
    pub fn schedule(app: &AppHandle) {
        let app = app.clone();
        thread::spawn(move || {
            thread::sleep(FIRST_CHECK);
            loop {
                let install = auto_enabled() && !window_visible(&app);
                tauri::async_runtime::block_on(check(&app, install));
                thread::sleep(EVERY);
            }
        });
    }

    pub fn check_now(app: &AppHandle) {
        let app = app.clone();
        tauri::async_runtime::spawn(async move { check(&app, true).await });
    }

    pub fn set_auto(app: &AppHandle, on: bool) {
        let mut config = cairn::read_config();
        config.auto_update = on;
        let saved = cairn::write_config(&config);
        if let Some(item) = shared(app).auto_update_item.lock().unwrap().as_ref() {
            let _ = item.set_checked(if saved.is_ok() { on } else { !on });
        }
        if let Err(e) = saved {
            note(app, format!("Setting not saved: {e}"));
        }
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open Cairn", true, None::<&str>)?;
    let restart = MenuItem::with_id(app, "restart", "Restart Cairn", true, None::<&str>)?;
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
    #[allow(unused_mut)]
    let mut items: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> =
        vec![&open, &restart, &separator, &autostart];
    #[cfg(feature = "updater")]
    let auto_update = CheckMenuItem::with_id(
        app,
        "auto-update",
        "Install updates automatically",
        true,
        cairn::read_config().auto_update,
        None::<&str>,
    )?;
    #[cfg(feature = "updater")]
    let check_update =
        MenuItem::with_id(app, "app-update", "Check for updates", true, None::<&str>)?;
    #[cfg(feature = "updater")]
    {
        items.push(&auto_update);
        items.push(&check_update);
        *shared(app).auto_update_item.lock().unwrap() = Some(auto_update.clone());
        *shared(app).update_item.lock().unwrap() = Some(check_update.clone());
    }
    items.push(&separator2);
    items.push(&quit_item);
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
            "restart" => restart_cairn(app),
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
            "app-update" => app_update::check_now(app),
            #[cfg(feature = "updater")]
            "auto-update" => {
                let on = shared(app)
                    .auto_update_item
                    .lock()
                    .unwrap()
                    .as_ref()
                    .and_then(|i| i.is_checked().ok())
                    .unwrap_or(true);
                app_update::set_auto(app, on);
            }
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
    let port = shared(app).port.clone();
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

/// Run by the uninstaller (not for updates): stop Cairn, turn sign-in start off, remove the
/// terminal command. Your Cairn home (~/.cairn) and brains are kept.
fn uninstall_cleanup() {
    let resources = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|p| p.to_path_buf()));
    if let Ok(cairn) = cairn::locate(resources.as_deref()) {
        let _ = cairn.call(&["service", "autostart", "off"]);
        let _ = cairn.call(&["service", "stop"]);
    }
    let _ = cli_shim::remove();
}

fn main() {
    if std::env::args().any(|arg| arg == "--uninstall-cleanup") {
        return uninstall_cleanup();
    }
    let background_start = std::env::args().any(|arg| arg == "--background");
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_window(app)
        }))
        .plugin(tauri_plugin_opener::init());
    #[cfg(feature = "updater")]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    builder
        .manage(Shared {
            state: Mutex::new(AppState {
                phase: Phase::Checking,
                app_version: env!("CARGO_PKG_VERSION").to_string(),
                cairn_version: None,
                url: None,
                error: None,
                log: Vec::new(),
                update: None,
            }),
            busy: Mutex::new(false),
            cairn: Mutex::new(None),
            autostart_item: Mutex::new(None),
            auto_update_item: Mutex::new(None),
            update_item: Mutex::new(None),
            port: Arc::new(Mutex::new(None)),
        })
        .invoke_handler(tauri::generate_handler![get_state, retry])
        .setup(move |app| {
            build_window(app.handle())?;
            build_tray(app.handle())?;
            if !background_start {
                show_window(app.handle());
            }
            background(app.handle(), boot);
            #[cfg(feature = "updater")]
            app_update::schedule(app.handle());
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
    fn window_shows_only_the_start_page_and_cairn() {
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
            "no local address before Cairn runs"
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
