//! Cairn desktop: Cairn as an installed app.
//!
//! The installer ships Cairn and its Node runtime. On start the app runs Cairn's engine in the
//! background (`cairn service start`) and shows its screens in the window. It lives in the tray:
//! closing the window hides it, Quit stops the engine too. Sign-in start launches this app with
//! `--background` (CAIRN_APP_EXE is passed to the CLI). New versions (Cairn included) are proposed
//! with their release notes and installed only when the user says so (updates.rs).
//!
//! Security: Cairn's screens (http://127.0.0.1:<port>) get no Tauri API at all; only the bundled
//! start page may call `get_state` and `retry` (capabilities/default.json), and the bundled update
//! page its six update commands (capabilities/update.json). Every program runs
//! without a shell. The window only ever shows the start page or Cairn on loopback, and the
//! documentation (/docs) and the Workspace (/?window=workspace) each open in a Cairn window of their
//! own, without any Tauri API: any other address opens in the default browser, and pages cannot open
//! any other window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
// Without the updater (no signing keys configured) its settings and the update phase go unused.
#![cfg_attr(not(feature = "updater"), allow(dead_code))]

mod cairn;
mod cli_shim;
#[cfg(all(feature = "updater", target_os = "linux"))]
mod deb;
mod journal;
#[cfg(feature = "updater")]
mod updates;

use cairn::Cairn;
use serde::Serialize;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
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

/// A page of the documentation that Cairn serves at /docs on its own loopback port.
fn is_docs(url: &Url, port: Option<u16>) -> bool {
    url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port().is_some()
        && url.port() == port
        && (url.path() == "/docs" || url.path().starts_with("/docs/"))
}

/// The Workspace window's address: Cairn's own page on its loopback port, asked for with `window=workspace`.
fn is_workspace(url: &Url, port: Option<u16>) -> bool {
    url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port().is_some()
        && url.port() == port
        && url.path() == "/"
        && url
            .query_pairs()
            .any(|(k, v)| k == "window" && v == "workspace")
}

/// Cairn's own address with the mark that tells its screens they run inside the app (they offer to open
/// the Workspace in its window instead of drawing it inside the control board).
fn with_app_mark(mut url: Url) -> Url {
    if !url.query_pairs().any(|(k, _)| k == "app") {
        url.query_pairs_mut().append_pair("app", "1");
    }
    url
}

/// Web pages and mail links open in the default browser; nothing else leaves the window.
/// A failure (no default browser, a policy that blocks it) is kept in the diagnostic journal.
fn open_outside(app: &AppHandle, url: &Url) {
    let local_page = url.scheme() == "http" && url.host_str() == Some("127.0.0.1");
    if matches!(url.scheme(), "https" | "mailto") || local_page {
        if let Err(error) = app.opener().open_url(url.as_str(), None::<&str>) {
            journal::event(
                "app.open",
                "warn",
                serde_json::json!({ "what": "browser", "ok": false, "error": "opener-failed" }),
            );
            note(app, format!("The default browser did not open: {error}"));
        }
    }
}

/// The documentation opens in its own Cairn window, not in a browser: it works offline and on
/// computers where the app cannot start the default browser (a work policy, no browser set).
/// The window shows only /docs pages; it gets no Tauri API (no capability names it).
fn open_docs(app: &AppHandle, url: Url) {
    let app = app.clone();
    // Not inside the new-window callback: WebView2 must not create a webview while it waits on it.
    thread::spawn(move || {
        if let Some(window) = app.get_webview_window("docs") {
            let _ = window.navigate(url);
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
            return;
        }
        let port = shared(&app).port.clone();
        let nav_port = port.clone();
        let nav_app = app.clone();
        let new_app = app.clone();
        let builder = with_browser_args(WebviewWindowBuilder::new(
            &app,
            "docs",
            WebviewUrl::External(url.clone()),
        ))
        .title("Cairn documentation")
        .inner_size(1100.0, 860.0)
        .min_inner_size(600.0, 400.0)
        .on_navigation(move |target| {
            let port = *nav_port.lock().unwrap();
            if is_docs(target, port) {
                return true;
            }
            if allowed_in_window(target, port) {
                // A link back to Cairn's screens: show them in the main window.
                if let Some(main) = nav_app.get_webview_window("main") {
                    let _ = main.navigate(target.clone());
                    let _ = main.show();
                    let _ = main.set_focus();
                }
            } else {
                open_outside(&nav_app, target);
            }
            false
        })
        .on_new_window(move |target, _features| {
            if is_docs(&target, *port.lock().unwrap()) {
                open_docs(&new_app, target);
            } else {
                open_outside(&new_app, &target);
            }
            NewWindowResponse::Deny
        });
        match builder.build() {
            Ok(_) => journal::event(
                "app.open",
                "info",
                serde_json::json!({ "what": "docs", "ok": true }),
            ),
            Err(error) => {
                journal::event(
                    "app.open",
                    "warn",
                    serde_json::json!({ "what": "docs", "ok": false, "error": "window-failed" }),
                );
                note(
                    &app,
                    format!("The documentation window did not open: {error}"),
                );
                // Last resort: the default browser.
                open_outside(&app, &url);
            }
        }
    });
}

/// The Workspace opens in a window of its own, with only the Workspace in it (no rail, no top bar): a
/// near-standalone app launched from the control board. It shows Cairn's own page and gets no Tauri API
/// (no capability names it); its links back to the control board open in the main window, and the
/// documentation in the docs window. Closing it closes it: the sessions live in Cairn, not in the window.
fn open_workspace(app: &AppHandle, url: Url) {
    let app = app.clone();
    // Not inside the new-window callback: WebView2 must not create a webview while it waits on it.
    thread::spawn(move || {
        if let Some(window) = app.get_webview_window("workspace") {
            let _ = window.navigate(url);
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
            return;
        }
        let port = shared(&app).port.clone();
        let nav_port = port.clone();
        let nav_app = app.clone();
        let new_app = app.clone();
        let builder = with_browser_args(WebviewWindowBuilder::new(
            &app,
            "workspace",
            WebviewUrl::External(url.clone()),
        ))
        .title("Cairn Workspace")
        .inner_size(1240.0, 860.0)
        .min_inner_size(720.0, 480.0)
        .on_navigation(move |target| {
            let port = *nav_port.lock().unwrap();
            if is_workspace(target, port) {
                return true;
            }
            route_out_of_window(&nav_app, target, port);
            false
        })
        .on_new_window(move |target, _features| {
            let port = *port.lock().unwrap();
            if is_workspace(&target, port) {
                open_workspace(&new_app, target);
            } else {
                route_out_of_window(&new_app, &target, port);
            }
            NewWindowResponse::Deny
        });
        match builder.build() {
            Ok(_) => journal::event(
                "app.open",
                "info",
                serde_json::json!({ "what": "workspace", "ok": true }),
            ),
            Err(error) => {
                journal::event(
                    "app.open",
                    "warn",
                    serde_json::json!({ "what": "workspace", "ok": false, "error": "window-failed" }),
                );
                note(&app, format!("The Workspace window did not open: {error}"));
            }
        }
    });
}

/// Where a link clicked in the Workspace window goes: the documentation to its window, Cairn's other
/// screens to the main window, anything else to the default browser (web and mail only).
fn route_out_of_window(app: &AppHandle, target: &Url, port: Option<u16>) {
    if is_docs(target, port) {
        open_docs(app, target.clone());
    } else if allowed_in_window(target, port) {
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.navigate(with_app_mark(target.clone()));
            let _ = main.unminimize();
            let _ = main.show();
            let _ = main.set_focus();
        }
    } else {
        open_outside(app, target);
    }
}

/// When the app process started: `app.start` records how long Cairn took to be ready.
static STARTED: std::sync::LazyLock<std::time::Instant> =
    std::sync::LazyLock::new(std::time::Instant::now);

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
    fail_as(app, "start-failed", message);
}

/// The start page shows the message; the diagnostic journal keeps only `code` (never the message, which
/// can hold paths).
fn fail_as(app: &AppHandle, code: &str, message: impl Into<String>) {
    journal::event(
        "app.hub.fail",
        "error",
        serde_json::json!({ "error": code }),
    );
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
        Err(error) => return fail_as(&app, "not-found", error),
    };
    if !cairn.bundled {
        let version = cairn::node_version(&cairn.node);
        if !version
            .as_deref()
            .map(cairn::node_supported)
            .unwrap_or(false)
        {
            return fail_as(
                &app,
                "node-unsupported",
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
    let version = app.package_info().version.to_string();
    let cairn = match cli_shim::settle(cairn, &version) {
        Ok(settled) => settled,
        Err(error) => return fail(&app, error),
    };
    if let Err(error) = cli_shim::install(&cairn) {
        note(
            &app,
            format!("The cairn command for terminals was not set up: {error}"),
        );
    }
    *shared(&app).cairn.lock().unwrap() = Some(cairn);
    start_cairn(&app);
}

/// Starts the background supervisor unless it already runs, then waits until the hub answers.
fn ensure_running(cairn: &cairn::Cairn) -> Result<(), String> {
    start_and_wait(
        || cairn::status(cairn),
        || cairn.spawn_supervisor(),
        // The first start builds the brain index and can take a while on a large brain.
        std::time::Duration::from_secs(60),
        std::time::Duration::from_millis(500),
    )
}

fn start_and_wait(
    status: impl Fn() -> Result<cairn::ServiceStatus, String>,
    mut spawn: impl FnMut() -> Result<(), String>,
    limit: std::time::Duration,
    pause: std::time::Duration,
) -> Result<(), String> {
    let first = status()?;
    if first.running {
        return Ok(());
    }
    // A supervisor that is alive is already starting the hub (sign-in start, a second click): wait for it.
    let mut spawned = first.supervisor != Some(true);
    if spawned {
        spawn()?;
    }
    let until = std::time::Instant::now() + limit;
    while std::time::Instant::now() < until {
        std::thread::sleep(pause);
        let now = status()?;
        if now.running {
            return Ok(());
        }
        // It was not starting, it was leaving (the Cairn an update has just replaced): start ours.
        if !spawned && now.supervisor != Some(true) {
            spawn()?;
            spawned = true;
        }
    }
    Err(format!(
        "The background hub did not answer within a minute. See {}, or run cairn service run in a terminal to see it.",
        first.log.as_deref().unwrap_or("~/.cairn/hub/service.log")
    ))
}

fn start_cairn(app: &AppHandle) {
    let Some(cairn) = current_cairn(app) else {
        return;
    };
    update(app, |s| {
        s.phase = Phase::Starting;
        s.log.push("Starting Cairn in the background…".into());
    });
    if let Err(error) = ensure_running(&cairn) {
        return fail_as(
            app,
            "start-timeout",
            format!("Cairn did not start: {error}"),
        );
    }
    match cairn::status(&cairn) {
        Ok(status) if status.running => {
            // The launch address first (it opens the screens with access), the plain one from an older CLI.
            let address = status.open_url.as_deref().or(status.url.as_deref());
            let Some(url) = address.and_then(cairn::safe_hub_url) else {
                return fail_as(
                    app,
                    "bad-address",
                    "Cairn answered with an address that is not on this computer; it was not opened.",
                );
            };
            if let Some(item) = shared(app).autostart_item.lock().unwrap().as_ref() {
                let _ = item.set_checked(status.autostart.unwrap_or(false));
            }
            // Shown and logged without the launch key.
            let mut shown = url.clone();
            shown.set_query(None);
            update(app, |s| {
                s.phase = Phase::Ready;
                s.url = Some(shown.to_string());
                s.cairn_version = status.version.clone();
                s.log.push(format!(
                    "Cairn {} is running.",
                    status.version.clone().unwrap_or_default()
                ));
            });
            *shared(app).port.lock().unwrap() = url.port();
            journal::event(
                "app.start",
                "info",
                serde_json::json!({ "ms": STARTED.elapsed().as_millis() as u64 }),
            );
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.navigate(with_app_mark(url));
            }
        }
        Ok(_) => fail_as(
            app,
            "no-answer",
            "Cairn started but does not answer yet. Try again in a moment.",
        ),
        Err(error) => fail_as(app, "status-failed", error),
    }
}

// ---- watching the hub once it runs ----

/// How often the app asks the background engine whether the hub still answers, while it shows it.
const HEALTH_EVERY: Duration = Duration::from_secs(15);
/// Checks in a row without an answer (while the engine itself is alive) before the app gives up:
/// about a minute and a half, longer than the supervisor's restart back-off.
const MISSES_BEFORE_DOWN: u32 = 6;

/// What one health check means for the window (pure, so it is unit-tested below).
#[derive(Debug, PartialEq)]
enum HubHealth {
    /// The hub answers where the window already is.
    Fine,
    /// The hub answers on another port: the supervisor restarted it while the old port was taken.
    Moved(Url),
    /// No answer yet; the engine is alive and may bring the hub back.
    Waiting,
    /// The hub is gone: back to the start page with the reason and Retry.
    Down(String),
}

fn hub_health(
    port: Option<u16>,
    status: &Result<cairn::ServiceStatus, String>,
    misses: u32,
) -> HubHealth {
    let log = |s: &cairn::ServiceStatus| {
        s.log
            .clone()
            .unwrap_or_else(|| "~/.cairn/hub/service.log".into())
    };
    match status {
        Ok(s) if s.running => match s.url.as_deref().and_then(cairn::safe_hub_url) {
            Some(url) if url.port() != port => HubHealth::Moved(url),
            Some(_) => HubHealth::Fine,
            None => HubHealth::Down(
                "Cairn answered with an address that is not on this computer; it was not opened."
                    .into(),
            ),
        },
        Ok(s) if s.supervisor != Some(true) => HubHealth::Down(format!(
            "Cairn stopped running in the background. Retry starts it again; what happened is in {}.",
            log(s)
        )),
        _ if misses + 1 < MISSES_BEFORE_DOWN => HubHealth::Waiting,
        Ok(s) => HubHealth::Down(format!(
            "Cairn has not answered for over a minute. Retry, or Restart Cairn in the tray menu; see {}.",
            log(s)
        )),
        Err(error) => HubHealth::Down(format!("Cairn does not answer: {error}")),
    }
}

/// Is the app showing a running Cairn with nothing else in progress (no start, restart or update)?
fn watching(app: &AppHandle) -> bool {
    let s = shared(app);
    let ready = s.state.lock().unwrap().phase == Phase::Ready;
    ready && !*s.busy.lock().unwrap()
}

/// The hub came back on another port: allow that port in the window and go there, on the same screen.
fn follow_hub(app: &AppHandle, url: Url) {
    *shared(app).port.lock().unwrap() = url.port();
    update(app, |s| {
        s.url = Some(url.to_string());
        s.log.push(format!("Cairn restarted at {url}."));
    });
    // Every window on a hub page follows it: the Workspace window would stay on the old port.
    for window in ["main", "workspace"]
        .into_iter()
        .filter_map(|label| app.get_webview_window(label))
    {
        let mut target = url.clone();
        if let Ok(current) = window.url() {
            if current.scheme() == "http" && current.host_str() == Some("127.0.0.1") {
                target.set_path(current.path());
                target.set_query(current.query());
                target.set_fragment(current.fragment());
            }
        }
        let _ = window.navigate(target);
    }
}

/// Runs for the life of the app: while Cairn is shown, checks every HEALTH_EVERY that the hub still
/// answers (each check is bounded by the CLI timeout). Follows a port change after a restart, and
/// shows the start page with the error and Retry when the hub is gone, instead of leaving the window
/// on a page that waits forever.
fn watch_hub(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || {
        let mut misses = 0;
        loop {
            thread::sleep(HEALTH_EVERY);
            if !watching(&app) {
                misses = 0;
                continue;
            }
            let Some(cairn) = current_cairn(&app) else {
                continue;
            };
            let status = cairn::status(&cairn);
            // A start, restart or update may have begun while the status ran: it decides, not this check.
            if !watching(&app) {
                misses = 0;
                continue;
            }
            let port = *shared(&app).port.lock().unwrap();
            match hub_health(port, &status, misses) {
                HubHealth::Fine => misses = 0,
                HubHealth::Waiting => misses += 1,
                HubHealth::Moved(url) => {
                    misses = 0;
                    follow_hub(&app, url);
                }
                HubHealth::Down(message) => {
                    misses = 0;
                    fail_as(&app, "hub-down", message);
                }
            }
        }
    });
}

// ---- diagnostics ----

/// Writes the support report (`cairn doctor --report`: versions, doctor, packs, the diagnostic journal,
/// recent logs; names, paths and tokens replaced) and shows it in the file manager. Works while the hub
/// is down: the report needs only Node and Cairn's files. Returns the report's path.
fn export_report(app: &AppHandle) -> Result<String, String> {
    let Some(cairn) = current_cairn(app) else {
        journal::event(
            "app.export",
            "error",
            serde_json::json!({ "ok": false, "error": "no-cairn" }),
        );
        return Err("Cairn's files were not found, so the report cannot be written. Reinstall Cairn, then try again.".into());
    };
    let answer = cairn
        .call(&["doctor", "--report", "--json"])
        .map_err(|error| {
            journal::event(
                "app.export",
                "error",
                serde_json::json!({ "ok": false, "error": "report-failed" }),
            );
            format!(
                "The report could not be written: {}",
                error.lines().next().unwrap_or("unknown error")
            )
        })?;
    let path = serde_json::from_str::<serde_json::Value>(&answer)
        .ok()
        .and_then(|value| value.get("path").and_then(|p| p.as_str()).map(String::from))
        .ok_or_else(|| {
            journal::event(
                "app.export",
                "error",
                serde_json::json!({ "ok": false, "error": "bad-answer" }),
            );
            "The report was written, but Cairn did not say where.".to_string()
        })?;
    journal::event("app.export", "info", serde_json::json!({ "ok": true }));
    let _ = app.opener().reveal_item_in_dir(&path);
    Ok(path)
}

/// Tray menu: Export diagnostics… The start page shows where the file went.
fn export_from_tray(app: &AppHandle) {
    background(app, |app| match export_report(&app) {
        Ok(path) => note(
            &app,
            format!("Diagnostics saved to {path}. Read it before you share it."),
        ),
        Err(error) => note(&app, error),
    });
}

// ---- commands for the bundled start page only (see capabilities/default.json) ----

/// The start page's Export diagnostics button (shown when Cairn could not start).
#[tauri::command]
async fn export_diagnostics(app: AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || export_report(&app))
        .await
        .map_err(|error| error.to_string())?
}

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
    #[cfg(feature = "updater")]
    updates::offer(app);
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
            return fail_as(&app, "restart-failed", format!("Restart failed: {e}"));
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

/// Stops Cairn, then exits. `service stop` is bounded by its timeout (cairn::timeout_for), so Quit
/// always ends the app, even when the engine does not answer.
/// Is there a tray to put an icon in? GNOME shows none unless an extension provides the
/// StatusNotifier service; without one, hiding the window would leave Cairn with no way back in.
/// Only a clear "no owner" answer counts as no tray: if the question cannot be asked, the tray is assumed.
fn tray_available() -> bool {
    static AVAILABLE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *AVAILABLE.get_or_init(|| {
        if !cfg!(target_os = "linux") {
            return true;
        }
        let mut command = std::process::Command::new("gdbus");
        command.args([
            "call",
            "--session",
            "--dest",
            "org.freedesktop.DBus",
            "--object-path",
            "/org/freedesktop/DBus",
            "--method",
            "org.freedesktop.DBus.NameHasOwner",
            "org.kde.StatusNotifierWatcher",
        ]);
        match command.output() {
            Ok(out) if out.status.success() => {
                !name_has_no_owner(&String::from_utf8_lossy(&out.stdout))
            }
            _ => true,
        }
    })
}

/// True when closing this window only hides it. Without a tray, the main window still hides while another
/// one is open: that window's links lead back to it.
fn hides_on_close(label: &str, tray: bool, other_visible: bool) -> bool {
    label != "workspace" && (tray || (label == "main" && other_visible))
}

/// A window of the app other than `label` is on screen.
fn other_window_visible(app: &AppHandle, label: &str) -> bool {
    app.webview_windows()
        .iter()
        .any(|(other, window)| other != label && window.is_visible().unwrap_or(false))
}

/// `gdbus call ... NameHasOwner` prints `(true,)` or `(false,)`.
fn name_has_no_owner(output: &str) -> bool {
    output.trim().starts_with("(false")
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
    let export = MenuItem::with_id(app, "export", "Export diagnostics…", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit Cairn", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let separator2 = PredefinedMenuItem::separator(app)?;
    #[allow(unused_mut)]
    let mut items: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> =
        vec![&open, &restart, &separator, &autostart];
    #[cfg(feature = "updater")]
    let notify = CheckMenuItem::with_id(
        app,
        "notify-updates",
        "Tell me about new versions",
        true,
        cairn::read_config().notify_updates,
        None::<&str>,
    )?;
    #[cfg(feature = "updater")]
    let check_update =
        MenuItem::with_id(app, "app-update", "Check for updates…", true, None::<&str>)?;
    #[cfg(feature = "updater")]
    let preview = CheckMenuItem::with_id(
        app,
        "preview-updates",
        "Preview versions (test builds)",
        true,
        cairn::read_config().preview_updates,
        None::<&str>,
    )?;
    #[cfg(feature = "updater")]
    let older = MenuItem::with_id(app, "older-versions", "Older versions…", true, None::<&str>)?;
    #[cfg(feature = "updater")]
    {
        items.push(&check_update);
        items.push(&notify);
        if updates::preview_available() {
            items.push(&preview);
        }
        items.push(&older);
        let updates = app.state::<updates::Updates>();
        *updates.notify_item.lock().unwrap() = Some(notify.clone());
        *updates.check_item.lock().unwrap() = Some(check_update.clone());
        *updates.preview_item.lock().unwrap() = Some(preview.clone());
    }
    items.push(&separator2);
    items.push(&export);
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
            "export" => export_from_tray(app),
            "quit" => quit(app),
            #[cfg(feature = "updater")]
            "app-update" => updates::check_now(app),
            #[cfg(feature = "updater")]
            "older-versions" => updates::open_releases_url(app),
            #[cfg(feature = "updater")]
            "preview-updates" => {
                let on = app
                    .state::<updates::Updates>()
                    .preview_item
                    .lock()
                    .unwrap()
                    .as_ref()
                    .and_then(|i| i.is_checked().ok())
                    .unwrap_or(false);
                updates::set_preview(app, on);
            }
            #[cfg(feature = "updater")]
            "notify-updates" => {
                let on = app
                    .state::<updates::Updates>()
                    .notify_item
                    .lock()
                    .unwrap()
                    .as_ref()
                    .and_then(|i| i.is_checked().ok())
                    .unwrap_or(true);
                updates::set_notify(app, on);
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

/// CI only: the window's DevTools port on loopback, so the installer smoke test can check that the
/// Home screen shows (scripts/desktop-ui-smoke.mjs). That port is unauthenticated: any local program or
/// user could drive the window and the hub token through it. So an environment value alone
/// (`CAIRN_WEBVIEW_DEBUG_PORT`, which a user-level `HKCU\Environment` entry sets with no admin rights)
/// is not enough: the machine must also carry the marker `HKLM\SOFTWARE\Cairn` `CiWebviewDebug` = 1,
/// which only an administrator can write (the GitHub runner is one; the CI workflow sets it).
/// This is not a separate CI build on purpose: the smoke test keeps opening the very binary that the
/// installer ships to users.
fn webview_debug_port() -> Option<u16> {
    let port = std::env::var("CAIRN_WEBVIEW_DEBUG_PORT")
        .ok()?
        .trim()
        .parse::<u16>()
        .ok()?;
    machine_allows_webview_debug().then_some(port)
}

#[cfg(windows)]
fn machine_allows_webview_debug() -> bool {
    use winreg::enums::{HKEY_LOCAL_MACHINE, KEY_READ};
    use winreg::RegKey;
    RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey_with_flags(r"SOFTWARE\Cairn", KEY_READ)
        .and_then(|key| key.get_value::<u32, _>("CiWebviewDebug"))
        .is_ok_and(|value| value == 1)
}

#[cfg(not(windows))]
fn machine_allows_webview_debug() -> bool {
    false
}

fn build_window(app: &AppHandle) -> tauri::Result<()> {
    let port = shared(app).port.clone();
    let nav_app = app.clone();
    let new_app = app.clone();
    let new_port = port.clone();
    let builder = with_browser_args(WebviewWindowBuilder::new(
        app,
        "main",
        WebviewUrl::App("index.html".into()),
    ));
    builder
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
            let port = *new_port.lock().unwrap();
            if is_docs(&url, port) {
                open_docs(&new_app, url);
            } else if is_workspace(&url, port) {
                open_workspace(&new_app, url);
            } else {
                open_outside(&new_app, &url);
            }
            NewWindowResponse::Deny
        })
        .build()?;
    Ok(())
}

/// Every window of the app shares one WebView2 environment, so they all get the same browser
/// arguments (WebView2 refuses a second webview created with other ones).
fn with_browser_args<'a>(
    builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    // CI only (see webview_debug_port): the installer smoke test opens the window's DevTools port.
    if let Some(port) = webview_debug_port() {
        return builder.additional_browser_args(&format!(
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port={port}"
        ));
    }
    builder
}

/// Run by the uninstaller (not for updates), and by hand on Linux before removing the app: stop Cairn, turn sign-in start off, remove the
/// terminal command. Your Cairn home (~/.cairn) and brains are kept.
fn uninstall_cleanup() {
    let resources = std::env::current_exe().ok().and_then(|exe| {
        let folder = exe.parent()?;
        // On Linux the program is in usr/bin and its files in usr/lib/Cairn (.deb and AppImage).
        Some(if cfg!(target_os = "linux") {
            folder.parent()?.join("lib").join("Cairn")
        } else {
            folder.to_path_buf()
        })
    });
    if let Ok(cairn) = cairn::locate(resources.as_deref()) {
        let _ = cairn.call(&["service", "autostart", "off"]);
        let _ = cairn.call(&["service", "stop"]);
    }
    let _ = cli_shim::remove();
}

#[cfg(not(feature = "updater"))]
fn handlers() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![get_state, retry, export_diagnostics]
}

#[cfg(feature = "updater")]
fn handlers() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        get_state,
        retry,
        export_diagnostics,
        updates::get_update,
        updates::get_compat,
        updates::check_update,
        updates::install_update,
        updates::later_update,
        updates::skip_update,
        updates::open_releases,
        updates::set_update_channel
    ]
}

/// `Cairn.exe --smoke-test <report file>`: what the window does at start, without a window. Used by
/// CI on the installed app: find the bundled Cairn the way the window does (with the Windows long-path
/// prefix it gets from Tauri), read its status, start the background hub, check it answers on
/// loopback, stop it. Writes one line per step to the report file; exit code 0 only when all pass.
fn smoke_test(report: &str) -> i32 {
    let mut lines = Vec::new();
    let result = (|| -> Result<(), String> {
        let dir = std::env::current_exe()
            .map_err(|e| e.to_string())?
            .parent()
            .ok_or("no app folder")?
            .to_path_buf();
        let prefixed = if cfg!(windows) {
            std::path::PathBuf::from(format!(r"\\?\{}", dir.display()))
        } else if cfg!(target_os = "linux") {
            // deb, rpm and AppImage put the resources in <prefix>/lib/<product>, next to <prefix>/bin.
            let lib = dir.join("..").join("lib").join("Cairn");
            if lib.is_dir() {
                lib
            } else {
                dir.clone()
            }
        } else {
            dir.clone()
        };
        let cairn = cairn::locate(Some(&prefixed))?;
        lines.push(format!("locate: ok ({})", cairn.repo.display()));
        let before = cairn::status(&cairn)?;
        lines.push(format!("status: ok (running: {})", before.running));
        ensure_running(&cairn)?;
        let after = cairn::status(&cairn)?;
        let url = after
            .url
            .as_deref()
            .and_then(cairn::safe_hub_url)
            .ok_or("the hub runs but gave no loopback address")?;
        lines.push(format!(
            "hub: ok ({url}, Cairn {})",
            after.version.unwrap_or_default()
        ));
        cairn.call(&["service", "stop"])?;
        lines.push("stop: ok".into());
        Ok(())
    })();
    let code = match result {
        Ok(()) => 0,
        Err(error) => {
            lines.push(format!("FAILED: {error}"));
            1
        }
    };
    let _ = std::fs::write(report, lines.join("\n") + "\n");
    code
}

fn main() {
    if std::env::args().any(|arg| arg == "--uninstall-cleanup") {
        return uninstall_cleanup();
    }
    let args: Vec<String> = std::env::args().collect();
    if let Some(at) = args.iter().position(|arg| arg == "--smoke-test") {
        let report = args
            .get(at + 1)
            .cloned()
            .unwrap_or_else(|| "cairn-smoke.txt".into());
        std::process::exit(smoke_test(&report));
    }
    std::sync::LazyLock::force(&STARTED);
    let background_start = std::env::args().any(|arg| arg == "--background");
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_window(app)
        }))
        .plugin(
            // Without the plugin's click script: it takes every target="_blank" click on any page and
            // asks for a command Cairn's screens are not allowed (they get no Tauri API), so the click
            // did nothing at all. The window's own handler (build_window) decides where such links open.
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        );
    #[cfg(feature = "updater")]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updates::Updates::new());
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
            port: Arc::new(Mutex::new(None)),
        })
        .invoke_handler(handlers())
        .setup(move |app| {
            // The version the app was built with (a test build carries a preview version).
            let version = app.package_info().version.to_string();
            update(app.handle(), |s| s.app_version = version);
            #[cfg(feature = "updater")]
            updates::init(app.handle());
            build_window(app.handle())?;
            let tray = tray_available();
            if tray {
                build_tray(app.handle())?;
            } else {
                note(
                    app.handle(),
                    "No system tray on this desktop: closing the window closes the app, Cairn keeps running in the background.",
                );
            }
            if !background_start {
                show_window(app.handle());
            }
            background(app.handle(), boot);
            watch_hub(app.handle());
            #[cfg(feature = "updater")]
            updates::schedule(app.handle());
            #[cfg(feature = "updater")]
            updates::watch_requests(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window keeps Cairn in the tray; Quit in the tray menu stops it.
            // The Workspace window really closes: its sessions live in Cairn, not in the window.
            // With no tray (GNOME without the extension) nothing could bring a hidden window back: the
            // app closes with its last window, the background hub keeps running, and opening Cairn
            // again shows it.
            match event {
                WindowEvent::CloseRequested { api, .. }
                    if hides_on_close(
                        window.label(),
                        tray_available(),
                        other_window_visible(window.app_handle(), window.label()),
                    ) =>
                {
                    api.prevent_close();
                    let _ = window.hide();
                }
                WindowEvent::Destroyed
                    if !tray_available()
                        && !other_window_visible(window.app_handle(), window.label()) =>
                {
                    window.app_handle().exit(0);
                }
                _ => {}
            }
        })
        .run(tauri::generate_context!())
        .expect("Cairn could not start");
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Plays a list of (running, supervisor alive) and counts the starts.
    fn starts(seen: &[(bool, bool)]) -> (Result<(), String>, usize) {
        let at = std::cell::Cell::new(0);
        let mut spawned = 0;
        let ended = start_and_wait(
            || {
                let (running, supervisor) = seen[at.get().min(seen.len() - 1)];
                at.set(at.get() + 1);
                Ok(cairn::ServiceStatus {
                    running,
                    supervisor: Some(supervisor),
                    ..Default::default()
                })
            },
            || {
                spawned += 1;
                Ok(())
            },
            std::time::Duration::from_millis(200),
            std::time::Duration::from_millis(1),
        );
        (ended, spawned)
    }

    #[test]
    fn cairn_is_started_once_even_when_the_one_found_was_leaving() {
        assert_eq!(starts(&[(true, true)]), (Ok(()), 0));
        assert_eq!(
            starts(&[(false, false), (false, false), (true, true)]),
            (Ok(()), 1)
        );
        assert_eq!(
            starts(&[(false, true), (false, true), (true, true)]),
            (Ok(()), 0)
        );
        // An update stopped the old Cairn, which is still ending when the new app looks.
        assert_eq!(
            starts(&[(false, true), (false, false), (false, false), (true, true)]),
            (Ok(()), 1)
        );
        let (ended, spawned) = starts(&[(false, false)]);
        assert!(ended.is_err());
        assert_eq!(spawned, 1);
    }

    #[test]
    fn closing_hides_only_a_window_that_can_come_back() {
        assert!(hides_on_close("main", true, false));
        assert!(!hides_on_close("workspace", true, true));
        assert!(!hides_on_close("main", false, false));
        assert!(hides_on_close("main", false, true));
        assert!(!hides_on_close("workspace", false, true));
        assert!(!hides_on_close("docs", false, true));
    }

    #[test]
    fn only_a_clear_no_owner_answer_means_no_tray() {
        assert!(name_has_no_owner("(false,)\n"));
        assert!(!name_has_no_owner("(true,)\n"));
        assert!(!name_has_no_owner(""));
        assert!(!name_has_no_owner("Error: no session bus"));
    }

    fn status(running: bool, url: Option<&str>, supervisor: Option<bool>) -> cairn::ServiceStatus {
        cairn::ServiceStatus {
            running,
            url: url.map(String::from),
            supervisor,
            ..Default::default()
        }
    }

    #[test]
    fn hub_health_follows_the_hub_and_gives_up_only_when_it_is_gone() {
        let at = |port| {
            Ok(status(
                true,
                Some(&format!("http://127.0.0.1:{port}/")),
                Some(true),
            ))
        };
        assert_eq!(hub_health(Some(4777), &at(4777), 0), HubHealth::Fine);
        assert_eq!(
            hub_health(Some(4777), &at(4778), 3),
            HubHealth::Moved(Url::parse("http://127.0.0.1:4778/").unwrap()),
            "restarted on another port: follow it"
        );
        assert!(matches!(
            hub_health(
                Some(4777),
                &Ok(status(true, Some("http://example.com:80/"), Some(true))),
                0
            ),
            HubHealth::Down(_)
        ));
        let restarting = Ok(status(false, None, Some(true)));
        assert_eq!(hub_health(Some(4777), &restarting, 0), HubHealth::Waiting);
        assert_eq!(
            hub_health(Some(4777), &restarting, MISSES_BEFORE_DOWN - 2),
            HubHealth::Waiting
        );
        assert!(matches!(
            hub_health(Some(4777), &restarting, MISSES_BEFORE_DOWN - 1),
            HubHealth::Down(m) if m.contains("Restart Cairn")
        ));
        let gave_up = Ok(status(false, None, Some(false)));
        assert!(
            matches!(
                hub_health(Some(4777), &gave_up, 0),
                HubHealth::Down(m) if m.contains("Retry")
            ),
            "the supervisor gave up: no point waiting"
        );
        let unknown = Ok(status(false, None, None));
        assert!(matches!(
            hub_health(Some(4777), &unknown, 0),
            HubHealth::Down(_)
        ));
        let silent: Result<cairn::ServiceStatus, String> = Err("timed out".into());
        assert_eq!(hub_health(Some(4777), &silent, 0), HubHealth::Waiting);
        assert!(matches!(
            hub_health(Some(4777), &silent, MISSES_BEFORE_DOWN - 1),
            HubHealth::Down(m) if m.contains("timed out")
        ));
    }

    #[test]
    fn workspace_window_is_cairns_own_page_asked_for_by_name() {
        let url = |s: &str| Url::parse(s).unwrap();
        let port = Some(4777);
        assert!(is_workspace(
            &url("http://127.0.0.1:4777/?window=workspace#/workspace"),
            port
        ));
        assert!(is_workspace(
            &url("http://127.0.0.1:4777/?app=1&window=workspace#/workspace/abc"),
            port
        ));
        assert!(!is_workspace(
            &url("http://127.0.0.1:4777/#/workspace"),
            port
        ));
        assert!(!is_workspace(
            &url("http://127.0.0.1:4777/docs/?window=workspace"),
            port
        ));
        assert!(!is_workspace(
            &url("http://127.0.0.1:5000/?window=workspace"),
            port
        ));
        assert!(!is_workspace(
            &url("http://127.0.0.1:4777/?window=workspace"),
            None
        ));
        assert!(!is_workspace(
            &url("https://example.com/?window=workspace"),
            port
        ));
    }

    #[test]
    fn app_mark_is_added_once() {
        let url = Url::parse("http://127.0.0.1:4777/?x=1").unwrap();
        let marked = with_app_mark(url);
        assert_eq!(marked.query(), Some("x=1&app=1"));
        assert_eq!(with_app_mark(marked.clone()), marked);
    }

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
