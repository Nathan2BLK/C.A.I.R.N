//! New versions of the app (Cairn included), proposed and never imposed.
//!
//! The app looks for a new release two minutes after it starts and every six hours (unless the user
//! turned that off). When one is there, a small window proposes it with its release notes, as soon
//! as the user has Cairn's window open: Install now, Later (asks again next time the app starts) or
//! Skip this version. Nothing installs without that click. Every older version stays on the
//! releases page, and the installer accepts an older version over a newer one.
//!
//! An installed release candidate also reads the newest release candidate or release (release.json of
//! the `preview` pre-release, release key): rc testers get the next rc without any setting.
//!
//! Preview channel (tray menu › Preview versions, off by default): the app also reads the `preview`
//! pre-release, where CI puts the newest test build of a pull request (latest.json, signed with a
//! separate preview key that only this channel trusts) and the newest release candidate or release
//! (release.json, release key), see scripts/preview-channel.mjs. Same window, same checks of a
//! signature bound to its version; nothing installs by itself.
//! Turning it off while a test build is installed proposes the last final release, even though its
//! version is lower: one click back to stable.
//!
//! Signed updates: the signature is checked against the public key built into the app, and its
//! signed version must match the announced one. Cairn's engine is stopped only once the download
//! is complete, just before the installer replaces its files. On Linux an AppImage replaces its own file;
//! a .deb goes through the system's password prompt (deb.rs).

use crate::{background, cairn, current_cairn, fail, start_cairn, update, window_visible, Phase};
use serde::Serialize;
use std::sync::Mutex;
use std::thread;
use std::time::Duration;
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::{Update, UpdaterExt};

pub const RELEASES_URL: &str = "https://github.com/Nathan2BLK/C.A.I.R.N/releases";
/// The Preview channel's manifest (the `preview` pre-release); the stable one is in the app's config.
pub const PREVIEW_MANIFEST: &str =
    "https://github.com/Nathan2BLK/C.A.I.R.N/releases/download/preview/latest.json";
const FIRST_CHECK: Duration = Duration::from_secs(120);
const EVERY: Duration = Duration::from_secs(6 * 3600);
/// How often the app looks for a check asked from the hub (Setup › Updates › Check for updates).
const REQUEST_POLL: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum UpdatePhase {
    Checking,
    None,
    Available,
    Downloading,
    Installing,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateView {
    phase: UpdatePhase,
    current_version: String,
    /// "stable" or "preview".
    channel: &'static str,
    version: Option<String>,
    date: Option<String>,
    notes: Option<String>,
    error: Option<String>,
    downloaded: u64,
    total: Option<u64>,
}

pub struct Updates {
    view: Mutex<UpdateView>,
    pending: Mutex<Option<Update>>,
    /// The version the user put off with Later: not proposed again until the app restarts.
    later: Mutex<Option<String>>,
    pub notify_item: Mutex<Option<tauri::menu::CheckMenuItem<tauri::Wry>>>,
    pub check_item: Mutex<Option<tauri::menu::MenuItem<tauri::Wry>>>,
    pub preview_item: Mutex<Option<tauri::menu::CheckMenuItem<tauri::Wry>>>,
}

impl Updates {
    pub fn new() -> Self {
        Updates {
            view: Mutex::new(UpdateView {
                phase: UpdatePhase::None,
                current_version: env!("CARGO_PKG_VERSION").to_string(),
                channel: channel_name(cairn::read_config().preview_updates && preview_available()),
                version: None,
                date: None,
                notes: None,
                error: None,
                downloaded: 0,
                total: None,
            }),
            pending: Mutex::new(None),
            later: Mutex::new(None),
            notify_item: Mutex::new(None),
            check_item: Mutex::new(None),
            preview_item: Mutex::new(None),
        }
    }
}

/// The app's real version (a test build carries a preview version that Cargo.toml does not know).
pub fn init(app: &AppHandle) {
    let version = app.package_info().version.to_string();
    state(app).view.lock().unwrap().current_version = version;
}

fn channel_name(preview: bool) -> &'static str {
    if preview {
        "preview"
    } else {
        "stable"
    }
}

/// Test builds carry a `preview` pre-release identifier (0.12.3-preview.57.pr98).
fn is_preview_build(version: &semver::Version) -> bool {
    version.pre.split('.').any(|part| part == "preview")
}

/// A release candidate (1.0.0-rc.2), not a test build.
fn is_release_candidate(version: &semver::Version) -> bool {
    !version.pre.is_empty() && !is_preview_build(version)
}

/// Whether the app should propose `remote`. Higher versions only, except one case: on the stable
/// channel with a test build installed, the last final release is proposed even if it is lower,
/// so turning Preview versions off is one click back to stable.
fn wanted(preview: bool, current: &semver::Version, remote: &semver::Version) -> bool {
    if !preview && is_preview_build(current) {
        return remote != current && !is_preview_build(remote);
    }
    remote > current
}

fn state(app: &AppHandle) -> tauri::State<'_, Updates> {
    app.state::<Updates>()
}

fn set_view(app: &AppHandle, change: impl FnOnce(&mut UpdateView)) {
    let snapshot = {
        let s = state(app);
        let mut view = s.view.lock().unwrap();
        change(&mut view);
        view.clone()
    };
    let _ = app.emit_to("update", "cairn://update", snapshot);
}

fn set_tray_text(app: &AppHandle, text: &str) {
    if let Some(item) = state(app).check_item.lock().unwrap().as_ref() {
        let _ = item.set_text(text);
    }
}

/// Opens (or brings back) the update window: the bundled update page only, nothing else.
pub fn open_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("update") {
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let built = crate::with_browser_args(WebviewWindowBuilder::new(
        app,
        "update",
        WebviewUrl::App("update.html".into()),
    ))
    .title("Cairn update")
    .inner_size(620.0, 720.0)
    .min_inner_size(480.0, 520.0)
    .on_navigation(|url| url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost"))
    .on_new_window(|_, _| NewWindowResponse::Deny)
    .build();
    if let Ok(window) = built {
        let _ = window.set_focus();
    }
}

fn close_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("update") {
        let _ = window.close();
    }
}

/// Whether a found version should be proposed now: notifications on, not skipped, not put off.
fn worth_proposing(app: &AppHandle, version: &str) -> bool {
    let config = cairn::read_config();
    config.notify_updates
        && config.skipped_version.as_deref() != Some(version)
        && state(app).later.lock().unwrap().as_deref() != Some(version)
}

/// Called when Cairn's window is shown: proposes a waiting version, once.
pub fn offer(app: &AppHandle) {
    let waiting = {
        let s = state(app);
        let view = s.view.lock().unwrap();
        (view.phase == UpdatePhase::Available)
            .then(|| view.version.clone())
            .flatten()
    };
    if let Some(version) = waiting {
        if worth_proposing(app, &version) {
            open_window(app);
        }
    }
}

/// `asked`: the user chose Check for updates, so the window opens whatever the answer.
pub async fn check(app: &AppHandle, asked: bool) {
    if matches!(
        state(app).view.lock().unwrap().phase,
        UpdatePhase::Downloading | UpdatePhase::Installing
    ) {
        return open_window(app);
    }
    set_view(app, |v| {
        v.phase = UpdatePhase::Checking;
        v.error = None;
    });
    if asked {
        open_window(app);
    }
    let result = find(app).await;
    match result {
        Ok(Some(found)) => {
            let version = found.version.clone();
            let date = found.date.and_then(|d| {
                d.format(&time::format_description::well_known::Rfc3339)
                    .ok()
            });
            let notes = found.body.clone();
            *state(app).pending.lock().unwrap() = Some(found);
            set_view(app, |v| {
                v.phase = UpdatePhase::Available;
                v.version = Some(version.clone());
                v.date = date;
                v.notes = notes;
            });
            set_tray_text(app, &format!("Cairn {version} is available…"));
            if asked || (worth_proposing(app, &version) && window_visible(app)) {
                open_window(app);
            }
        }
        Ok(None) => {
            *state(app).pending.lock().unwrap() = None;
            set_view(app, |v| {
                v.phase = UpdatePhase::None;
                v.version = None;
                v.notes = None;
            });
            set_tray_text(app, "Check for updates…");
        }
        Err(error) => set_view(app, |v| {
            v.phase = UpdatePhase::Error;
            v.error = Some(format!("Could not check for a new version: {error}"));
        }),
    }
}

/// The Preview channel's public key, built in by CI (variable CAIRN_PREVIEW_PUBKEY). Test builds are
/// signed with its private key, which never signs a release: only apps on the Preview channel trust it.
/// Without it (a local build) the channel is not offered.
pub const PREVIEW_PUBKEY: Option<&str> = option_env!("CAIRN_PREVIEW_PUBKEY");

pub fn preview_available() -> bool {
    PREVIEW_PUBKEY.is_some_and(|key| !key.trim().is_empty())
}

/// The newest release candidate or final release, signed with the release key (the `preview`
/// pre-release's release.json), then the last final release if that file is not there.
const PREVIEW_RELEASES: &str =
    "https://github.com/Nathan2BLK/C.A.I.R.N/releases/download/preview/release.json";
const STABLE_MANIFEST: &str =
    "https://github.com/Nathan2BLK/C.A.I.R.N/releases/latest/download/latest.json";

fn url(text: &str) -> Result<tauri::Url, String> {
    text.parse().map_err(|e| format!("{e}"))
}

async fn ask(
    app: &AppHandle,
    preview: bool,
    endpoints: Option<Vec<tauri::Url>>,
    pubkey: Option<&str>,
) -> Result<Option<Update>, String> {
    let comparator = move |current: semver::Version,
                           release: tauri_plugin_updater::RemoteRelease| {
        wanted(preview, &current, &release.version)
    };
    let mut builder = app.updater_builder().version_comparator(comparator);
    if let Some(endpoints) = endpoints {
        builder = builder.endpoints(endpoints).map_err(|e| e.to_string())?;
    }
    if let Some(key) = pubkey {
        builder = builder.pubkey(key.trim());
    }
    let updater = builder.build().map_err(|e| e.to_string())?;
    updater.check().await.map_err(|e| e.to_string())
}

/// Stable: the configured endpoint (the last final release). Preview: the newest test build (signed
/// with the preview key) and the newest release (signed with the release key); the higher wins.
async fn find(app: &AppHandle) -> Result<Option<Update>, String> {
    let preview = cairn::read_config().preview_updates && preview_available();
    if !preview {
        // A release candidate installed by hand belongs to the testers of that release: it is offered the
        // next release candidate (and then the final release), signed with the release key, without
        // turning Preview versions on. Test builds of pull requests stay behind Preview versions.
        let current = state(app).view.lock().unwrap().current_version.clone();
        if semver::Version::parse(&current).is_ok_and(|v| is_release_candidate(&v)) {
            return ask(
                app,
                false,
                Some(vec![url(PREVIEW_RELEASES)?, url(STABLE_MANIFEST)?]),
                None,
            )
            .await;
        }
        return ask(app, false, None, None).await;
    }
    let releases = ask(
        app,
        true,
        Some(vec![url(PREVIEW_RELEASES)?, url(STABLE_MANIFEST)?]),
        None,
    )
    .await;
    let builds = ask(
        app,
        true,
        Some(vec![url(PREVIEW_MANIFEST)?]),
        PREVIEW_PUBKEY,
    )
    .await;
    match (releases, builds) {
        (Ok(a), Ok(b)) => Ok(match (a, b) {
            (Some(a), Some(b)) => Some(if newer(&b.version, &a.version) { b } else { a }),
            (a, b) => a.or(b),
        }),
        // One source unreachable (no test build published yet, say): the other one answers.
        (Ok(found), Err(_)) | (Err(_), Ok(found)) => Ok(found),
        (Err(e), Err(_)) => Err(e),
    }
}

fn newer(a: &str, b: &str) -> bool {
    match (semver::Version::parse(a), semver::Version::parse(b)) {
        (Ok(a), Ok(b)) => a > b,
        _ => false,
    }
}

/// Starts an install only from Available, and moves to Downloading in the same step (under the view's
/// lock), so a second click, a second window or the tray can never start a second download.
fn begin_install(view: &mut UpdateView) -> bool {
    if view.phase != UpdatePhase::Available {
        return false;
    }
    view.phase = UpdatePhase::Downloading;
    view.downloaded = 0;
    view.total = None;
    view.error = None;
    true
}

/// Runs after `begin_install` said yes: the view is already Downloading.
async fn install(app: &AppHandle) {
    let Some(found) = state(app).pending.lock().unwrap().clone() else {
        return set_view(app, |v| {
            v.phase = UpdatePhase::Error;
            v.error = Some("The new version is no longer known; check for updates again.".into());
        });
    };
    let version = found.version.clone();
    let mut downloaded: u64 = 0;
    let progress_app = app.clone();
    let bytes = match found
        .download(
            move |chunk, total| {
                downloaded += chunk as u64;
                let now = downloaded;
                set_view(&progress_app, |v| {
                    v.downloaded = now;
                    v.total = total;
                });
            },
            || {},
        )
        .await
    {
        Ok(bytes) => bytes,
        Err(e) => {
            return set_view(app, |v| {
                v.phase = UpdatePhase::Error;
                v.error = Some(format!(
                    "The download stopped: {e}. Nothing changed; you still have Cairn {}.",
                    v.current_version
                ));
            })
        }
    };
    set_view(app, |v| v.phase = UpdatePhase::Installing);
    #[cfg(target_os = "linux")]
    if matches!(
        tauri::utils::platform::bundle_type(),
        Some(tauri::utils::config::BundleType::Deb)
    ) {
        return install_deb(app, &found, bytes).await;
    }
    update(app, |s| {
        s.phase = Phase::Updating;
        s.update = Some(version.clone());
    });
    crate::show_start_page(app);
    if let Some(cairn) = current_cairn(app) {
        let _ = cairn.call(&["service", "stop"]);
    }
    // On Windows the installer takes over here and starts the new version when it is done.
    if let Err(e) = found.install(bytes) {
        set_view(app, |v| {
            v.phase = UpdatePhase::Error;
            v.error = Some(format!("The new version could not be installed: {e}"));
        });
        crate::journal::event(
            "app.update",
            "error",
            serde_json::json!({ "ok": false, "error": "install-failed" }),
        );
        fail(app, format!("The update could not be installed: {e}"));
        return background(app, |app| start_cairn(&app));
    }
    app.restart();
}

/// A .deb: Cairn goes on working while the system asks for the password, and restarts once the new
/// version is in place. Refused or failed, nothing changed and nothing has to start again.
#[cfg(target_os = "linux")]
async fn install_deb(app: &AppHandle, found: &Update, bytes: Vec<u8>) {
    use crate::deb::Failure;
    let installed = match found.verify(&bytes) {
        Ok(()) => tauri::async_runtime::spawn_blocking(move || crate::deb::install(&bytes))
            .await
            .unwrap_or_else(|e| Err(Failure::Failed(format!("{e}.")))),
        Err(e) => Err(Failure::Failed(format!("{e}."))),
    };
    let message = match installed {
        Ok(()) => {
            if let Some(cairn) = current_cairn(app) {
                let _ = cairn.call(&["service", "stop"]);
            }
            app.restart();
        }
        // The window already says that nothing changed, and which version stays.
        Err(Failure::Refused) => {
            "The system did not get your permission to install it.".to_string()
        }
        Err(Failure::Failed(why)) => {
            crate::journal::event(
                "app.update",
                "error",
                serde_json::json!({ "ok": false, "error": "install-failed" }),
            );
            format!("{why} You can download the .deb from the releases page and open it.")
        }
    };
    set_view(app, |v| {
        v.phase = UpdatePhase::Error;
        v.error = Some(message);
    });
}

/// Background checks: two minutes after start, then every six hours, while the user wants to hear
/// about new versions. A check never installs anything.
pub fn schedule(app: &AppHandle) {
    let app = app.clone();
    // Debug builds may shorten the first wait (CAIRN_UPDATE_FIRST_CHECK_SECS) for manual testing.
    let first = if cfg!(debug_assertions) {
        std::env::var("CAIRN_UPDATE_FIRST_CHECK_SECS")
            .ok()
            .and_then(|s| s.parse().ok())
            .map(Duration::from_secs)
            .unwrap_or(FIRST_CHECK)
    } else {
        FIRST_CHECK
    };
    thread::spawn(move || {
        thread::sleep(first);
        loop {
            if cairn::read_config().notify_updates {
                tauri::async_runtime::block_on(check(&app, false));
            }
            thread::sleep(EVERY);
        }
    });
}

/// The hub's Setup › Updates › Check for updates writes a request file (the hub page has no access to
/// the app): the app takes it, removes it and checks as if Check for updates was chosen in the tray menu.
pub fn watch_requests(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || loop {
        thread::sleep(REQUEST_POLL);
        let request = cairn::update_request_path();
        if request.exists() && std::fs::remove_file(&request).is_ok() {
            tauri::async_runtime::block_on(check(&app, true));
        }
    });
}

pub fn check_now(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move { check(&app, true).await });
}

pub fn set_notify(app: &AppHandle, on: bool) {
    let mut config = cairn::read_config();
    config.notify_updates = on;
    let saved = cairn::write_config(&config);
    if let Some(item) = state(app).notify_item.lock().unwrap().as_ref() {
        let _ = item.set_checked(if saved.is_ok() { on } else { !on });
    }
}

/// Tray menu › Preview versions, or the update window's link: saves the channel and checks at once,
/// so turning it on shows the newest test build and turning it off proposes the last final release.
pub fn set_preview(app: &AppHandle, on: bool) {
    let on = on && preview_available();
    let mut config = cairn::read_config();
    config.preview_updates = on;
    config.skipped_version = None;
    let saved = cairn::write_config(&config);
    let now = if saved.is_ok() { on } else { !on };
    if let Some(item) = state(app).preview_item.lock().unwrap().as_ref() {
        let _ = item.set_checked(now);
    }
    *state(app).later.lock().unwrap() = None;
    set_view(app, |v| v.channel = channel_name(now));
    if saved.is_ok() {
        check_now(app);
    }
}

pub fn open_releases_url(app: &AppHandle) {
    let _ = app.opener().open_url(RELEASES_URL, None::<&str>);
}

// ---- commands for the bundled update page only (capabilities/update.json) ----

#[tauri::command]
pub fn get_update(app: AppHandle) -> UpdateView {
    state(&app).view.lock().unwrap().clone()
}

/// The Cairn version inside a proposed app version. A test build's app version carries a preview part
/// (1.1.0-rc.3.preview.70.pr101) that the Cairn it ships does not: packs are judged against the rest.
fn cairn_version(proposed: &str) -> Option<String> {
    semver::Version::parse(proposed).ok()?;
    let end = ["-preview.", ".preview."]
        .iter()
        .filter_map(|mark| proposed.find(mark))
        .min()
        .unwrap_or(proposed.len());
    Some(proposed[..end].to_string())
}

/// What becomes of the user's packs and brains with the proposed version (`cairn compat`, read-only and
/// offline), asked to the Cairn installed now. The page gives no argument: the version is the one the app
/// found. None when it cannot be told (no version, no Cairn yet, no readable answer): the page says so.
#[tauri::command]
pub async fn get_compat(app: AppHandle) -> Option<serde_json::Value> {
    let proposed = state(&app).view.lock().unwrap().version.clone()?;
    let version = cairn_version(&proposed)?;
    let cairn = current_cairn(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let args = ["compat", "--for", &version, "--json"];
        // Exit 1 means "something is blocked", with the same report on stdout.
        let output =
            cairn::run_with_timeout(&mut cairn.command(&args), cairn::timeout_for(&args)).ok()?;
        serde_json::from_slice(&output.stdout).ok()
    })
    .await
    .ok()?
}

#[tauri::command]
pub fn check_update(app: AppHandle) {
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move { check(&app2, true).await });
}

#[tauri::command]
pub fn install_update(app: AppHandle) {
    if !install_once(&app) {
        return;
    }
    tauri::async_runtime::spawn(async move { install(&app).await });
}

/// The guard every install goes through: true for the one caller that moved Available to Downloading.
fn install_once(app: &AppHandle) -> bool {
    let snapshot = {
        let s = state(app);
        let mut view = s.view.lock().unwrap();
        if !begin_install(&mut view) {
            return false;
        }
        view.clone()
    };
    let _ = app.emit_to("update", "cairn://update", snapshot);
    true
}

#[tauri::command]
pub fn later_update(app: AppHandle) {
    let version = state(&app).view.lock().unwrap().version.clone();
    *state(&app).later.lock().unwrap() = version;
    close_window(&app);
}

#[tauri::command]
pub fn skip_update(app: AppHandle) -> Result<(), String> {
    let Some(version) = state(&app).view.lock().unwrap().version.clone() else {
        close_window(&app);
        return Ok(());
    };
    let mut config = cairn::read_config();
    config.skipped_version = Some(version);
    cairn::write_config(&config)?;
    set_tray_text(&app, "Check for updates…");
    close_window(&app);
    Ok(())
}

#[tauri::command]
pub fn open_releases(app: AppHandle) {
    open_releases_url(&app);
}

#[tauri::command]
pub fn set_update_channel(app: AppHandle, preview: bool) {
    set_preview(&app, preview);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn view(phase: UpdatePhase) -> UpdateView {
        UpdateView {
            phase,
            current_version: "0.0.0".into(),
            channel: "stable",
            version: Some("9.9.9".into()),
            date: None,
            notes: None,
            error: Some("old".into()),
            downloaded: 42,
            total: Some(100),
        }
    }

    #[test]
    fn install_starts_once_from_available() {
        let mut v = view(UpdatePhase::Available);
        assert!(begin_install(&mut v));
        assert_eq!(v.phase, UpdatePhase::Downloading);
        assert_eq!(v.downloaded, 0);
        assert_eq!(v.total, None);
        assert_eq!(v.error, None);
        // A second click while downloading (or installing) starts nothing.
        assert!(!begin_install(&mut v));
        v.phase = UpdatePhase::Installing;
        assert!(!begin_install(&mut v));
    }

    #[test]
    fn install_never_starts_without_a_proposed_version() {
        for phase in [
            UpdatePhase::Checking,
            UpdatePhase::None,
            UpdatePhase::Downloading,
            UpdatePhase::Installing,
            UpdatePhase::Error,
        ] {
            let mut v = view(phase);
            assert!(!begin_install(&mut v), "{phase:?}");
            assert_eq!(v.phase, phase);
        }
    }

    fn v(text: &str) -> semver::Version {
        semver::Version::parse(text).unwrap()
    }

    #[test]
    fn packs_are_judged_against_the_cairn_a_build_ships() {
        assert_eq!(cairn_version("1.2.0").as_deref(), Some("1.2.0"));
        assert_eq!(cairn_version("1.1.0-rc.4").as_deref(), Some("1.1.0-rc.4"));
        assert_eq!(
            cairn_version("1.1.0-rc.3.preview.70.pr101").as_deref(),
            Some("1.1.0-rc.3")
        );
        assert_eq!(
            cairn_version("0.12.3-preview.57.pr98").as_deref(),
            Some("0.12.3")
        );
        assert_eq!(cairn_version("--json"), None);
    }

    #[test]
    fn stable_channel_proposes_higher_final_releases_only() {
        assert!(wanted(false, &v("0.12.2"), &v("0.12.3")));
        assert!(!wanted(false, &v("0.12.2"), &v("0.12.2")));
        assert!(!wanted(false, &v("0.12.2"), &v("0.12.1")));
        // A release candidate installed by hand is not pushed back to the last final release.
        assert!(!wanted(false, &v("1.0.0-rc.1"), &v("0.12.2")));
    }

    #[test]
    fn preview_channel_proposes_newer_test_builds_and_releases() {
        assert!(wanted(true, &v("0.12.2"), &v("0.12.3-preview.57.pr98")));
        assert!(wanted(
            true,
            &v("0.12.3-preview.57.pr98"),
            &v("0.12.3-preview.60.pr99")
        ));
        assert!(wanted(true, &v("0.12.3-preview.57.pr98"), &v("0.12.3")));
        assert!(!wanted(
            true,
            &v("0.12.3-preview.57.pr98"),
            &v("0.12.3-preview.57.pr98")
        ));
        assert!(!wanted(true, &v("0.12.3-preview.57.pr98"), &v("0.12.2")));
        assert!(wanted(
            true,
            &v("1.0.0-rc.1"),
            &v("1.0.0-rc.1.preview.70.pr101")
        ));
    }

    #[test]
    fn a_release_candidate_follows_release_candidates() {
        assert!(is_release_candidate(&v("1.0.0-rc.1")));
        assert!(!is_release_candidate(&v("1.0.0")));
        assert!(!is_release_candidate(&v("1.0.1-preview.70.pr101")));
        assert!(wanted(false, &v("1.0.0-rc.1"), &v("1.0.0-rc.2")));
        assert!(wanted(false, &v("1.0.0-rc.2"), &v("1.0.0")));
        assert!(!wanted(false, &v("1.0.0-rc.2"), &v("1.0.0-rc.1")));
    }

    #[test]
    fn leaving_preview_goes_back_to_the_last_final_release() {
        assert!(wanted(false, &v("0.12.3-preview.57.pr98"), &v("0.12.2")));
        assert!(wanted(false, &v("0.12.3-preview.57.pr98"), &v("0.12.3")));
        assert!(!wanted(
            false,
            &v("0.12.3-preview.57.pr98"),
            &v("0.12.3-preview.60.pr99")
        ));
    }

    #[test]
    fn concurrent_clicks_start_one_install() {
        let shared = std::sync::Arc::new(Mutex::new(view(UpdatePhase::Available)));
        let started: usize = (0..16)
            .map(|_| {
                let shared = shared.clone();
                thread::spawn(move || begin_install(&mut shared.lock().unwrap()))
            })
            .collect::<Vec<_>>()
            .into_iter()
            .map(|handle| usize::from(handle.join().unwrap()))
            .sum();
        assert_eq!(started, 1);
    }
}
