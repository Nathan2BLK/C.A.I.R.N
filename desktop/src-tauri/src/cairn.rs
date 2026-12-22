//! Where Cairn and its Node runtime live, and running the Cairn CLI without a console window.
//!
//! The installer ships both inside the app (`<resources>/cairn` and `<resources>/node`), so the app
//! needs nothing else on the computer. In a debug build (`cargo run`, `tauri dev`) a developer can point
//! the app at a Cairn clone instead with `CAIRN_REPO` (and Node on PATH, or `CAIRN_NODE`); release builds,
//! the ones that ship, ignore both. Nothing here goes through a shell: every
//! program is called by its absolute path with an argument list.

use serde::{Deserialize, Serialize};
use std::env;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

/// Set for everything the app starts: Cairn is then updated with the app, never by git.
pub const DISTRIBUTION: &str = "desktop-app";

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// App settings (app.json in the app's data folder).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AppConfig {
    /// Tell me when a new version is out (never installs anything by itself). On by default.
    pub notify_updates: bool,
    /// A version the user chose to skip: it is not proposed again.
    pub skipped_version: Option<String>,
    /// The Preview channel: also offer test builds and release candidates. Off by default.
    pub preview_updates: bool,
}

impl Default for AppConfig {
    fn default() -> Self {
        AppConfig {
            notify_updates: true,
            skipped_version: None,
            preview_updates: false,
        }
    }
}

pub fn data_dir() -> PathBuf {
    if cfg!(windows) {
        if let Some(local) = env::var_os("LOCALAPPDATA") {
            return PathBuf::from(local).join("Cairn");
        }
    }
    let home = env::var_os("HOME")
        .or_else(|| env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    if cfg!(target_os = "macos") {
        home.join("Library")
            .join("Application Support")
            .join("Cairn")
    } else {
        env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".local").join("share"))
            .join("cairn-desktop")
    }
}

/// Cairn's own home (~/.cairn, or CAIRN_HOME), as core/install/state.mjs `cairnHome` computes it.
pub fn cairn_home() -> PathBuf {
    if let Some(explicit) = env::var_os("CAIRN_HOME") {
        return PathBuf::from(explicit);
    }
    env::var_os("USERPROFILE")
        .or_else(|| env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".cairn")
}

/// The file the hub writes when the person chooses Check for updates in Setup (core/install/update.mjs
/// `requestAppUpdateCheck`): the app checks at once and opens its update window.
pub fn update_request_path() -> PathBuf {
    cairn_home().join("state").join("app-update-request.json")
}

pub fn config_path() -> PathBuf {
    data_dir().join("app.json")
}

pub fn read_config() -> AppConfig {
    fs::read_to_string(config_path())
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

pub fn write_config(config: &AppConfig) -> Result<(), String> {
    let path = config_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Cannot create {}: {e}", parent.display()))?;
    }
    let text = serde_json::to_string_pretty(config).map_err(|e| e.to_string())?;
    let temporary = path.with_extension("json.tmp");
    fs::write(&temporary, text)
        .map_err(|e| format!("Cannot write {}: {e}", temporary.display()))?;
    fs::rename(&temporary, &path).map_err(|e| format!("Cannot write {}: {e}", path.display()))
}

pub fn cli_path(repo: &Path) -> PathBuf {
    repo.join("cli").join("bin").join("cairn.mjs")
}

pub fn is_cairn_repo(repo: &Path) -> bool {
    cli_path(repo).is_file()
        && repo.join("package.json").is_file()
        && repo
            .join("core")
            .join("service")
            .join("supervisor.mjs")
            .is_file()
}

// Used only for a developer's clone, which release builds do not accept (see `developer_clone`).
#[cfg_attr(not(debug_assertions), allow(dead_code))]
fn exe_names(name: &str) -> Vec<String> {
    if cfg!(windows) {
        vec![format!("{name}.exe"), format!("{name}.cmd")]
    } else {
        vec![name.to_string()]
    }
}

/// A program on PATH, as an absolute path (never a bare name handed to the OS to resolve later).
#[cfg_attr(not(debug_assertions), allow(dead_code))]
pub fn which(name: &str) -> Option<PathBuf> {
    let path = env::var_os("PATH")?;
    for dir in env::split_paths(&path) {
        if !dir.is_absolute() {
            continue; // a relative PATH entry would resolve against the current folder
        }
        for candidate in exe_names(name) {
            let full = dir.join(&candidate);
            if full.is_file() && !candidate.ends_with(".cmd") {
                return Some(full);
            }
        }
    }
    None
}

/// Node for a developer run against a clone: CAIRN_NODE, then PATH, then the usual install folders.
#[cfg_attr(not(debug_assertions), allow(dead_code))]
pub fn find_node() -> Option<PathBuf> {
    if let Some(node) = env::var_os("CAIRN_NODE").map(PathBuf::from) {
        if node.is_absolute() && node.is_file() {
            return Some(node);
        }
    }
    if let Some(found) = which("node") {
        return Some(found);
    }
    let mut fallbacks: Vec<PathBuf> = Vec::new();
    if cfg!(windows) {
        for var in ["ProgramFiles", "ProgramW6432", "LOCALAPPDATA"] {
            if let Some(base) = env::var_os(var) {
                fallbacks.push(PathBuf::from(&base).join("nodejs").join("node.exe"));
            }
        }
    } else {
        fallbacks.extend(
            [
                "/usr/local/bin/node",
                "/opt/homebrew/bin/node",
                "/usr/bin/node",
            ]
            .map(PathBuf::from),
        );
    }
    fallbacks.into_iter().find(|path| path.is_file())
}

fn node_exe_name() -> &'static str {
    if cfg!(windows) {
        "node.exe"
    } else {
        "node"
    }
}

/// A Windows path without the `\\?\` extended-length prefix (`\\?\UNC\server\share` becomes
/// `\\server\share`). Tauri's resource folder comes back with that prefix, and Node's own check that a
/// script is the main module then fails: the CLI exits 0 printing nothing. Other paths are unchanged.
pub fn plain_path(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    match text.strip_prefix(r"\\?\") {
        // Only drive paths (C:\...): other \\?\ forms (volume GUIDs) have no plain spelling.
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => path.to_path_buf(),
    }
}

/// A developer's clone (`CAIRN_REPO`, Node from `CAIRN_NODE` or PATH), in debug builds only.
#[cfg(debug_assertions)]
fn developer_clone() -> Result<Option<Cairn>, String> {
    let Some(repo) = env::var_os("CAIRN_REPO").map(PathBuf::from) else {
        return Ok(None);
    };
    if !is_cairn_repo(&repo) {
        return Err(format!(
            "CAIRN_REPO={} is not a Cairn folder.",
            repo.display()
        ));
    }
    let node =
        find_node().ok_or("CAIRN_REPO is set but Node.js was not found (set CAIRN_NODE).")?;
    Ok(Some(Cairn {
        node,
        repo,
        bundled: false,
    }))
}

/// Release builds (what the installer ships) always run the Cairn and Node.js of their own install
/// folder. An environment value (a user-level `HKCU\Environment` entry needs no admin) must not turn
/// the signed app into a launcher for any Node script, so `CAIRN_REPO` and `CAIRN_NODE` are ignored.
#[cfg(not(debug_assertions))]
fn developer_clone() -> Result<Option<Cairn>, String> {
    Ok(None)
}

/// A path list without its entries under an AppImage's `mount`; None when nothing is left.
fn without_mount(value: &str, mount: &str) -> Option<String> {
    let kept: Vec<&str> = value
        .split(':')
        .filter(|entry| !entry.is_empty() && !entry.contains(mount))
        .collect();
    (!kept.is_empty()).then(|| kept.join(":"))
}

/// The Cairn the app runs: the copy shipped in its resources, or a developer's clone.
pub fn locate(resources: Option<&Path>) -> Result<Cairn, String> {
    if let Some(cairn) = developer_clone()? {
        return Ok(cairn);
    }
    let resources = plain_path(resources.ok_or("The app cannot find its own files.")?);
    let repo = resources.join("cairn");
    let node = resources.join("node").join(node_exe_name());
    if !is_cairn_repo(&repo) || !node.is_file() {
        return Err(format!(
            "This copy of the app is incomplete ({} is missing files). Install Cairn again from its download page.",
            resources.display()
        ));
    }
    Ok(Cairn {
        node,
        repo,
        bundled: true,
    })
}

pub fn quiet(command: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command.stdin(Stdio::null())
}

/// Puts a program in a session of its own. On Linux, a program the app starts stays tied to the terminal
/// the app was opened from: when that closes, the system hangs up on the whole session, and the
/// background hub would stop with the window.
fn own_session(command: &mut Command) -> &mut Command {
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::process::CommandExt;
        // SAFETY: setsid is async-signal-safe and touches no memory of the parent.
        unsafe {
            command.pre_exec(|| {
                if libc::setsid() == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }
    command
}

/// Runs a program and waits at most `limit`. A CLI call that hangs (a locked file, an antivirus scan,
/// a stuck git) must never freeze the app's start, Retry or Quit: on timeout the program is killed
/// and an error says so. Output is read on helper threads so a full pipe cannot block the wait.
pub fn run_with_timeout(command: &mut Command, limit: Duration) -> Result<Output, String> {
    let mut child = quiet(command)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let stdout = child.stdout.take().map(read_in_background);
    let stderr = child.stderr.take().map(read_in_background);
    let deadline = Instant::now() + limit;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!(
                    "The Cairn command did not answer within {} seconds and was stopped.",
                    limit.as_secs()
                ));
            }
            Ok(None) => thread::sleep(Duration::from_millis(25)),
            Err(e) => {
                let _ = child.kill();
                return Err(e.to_string());
            }
        }
    };
    // The program has exited; a process it started may still hold the pipe open, so the output is
    // waited for only briefly (what was printed before the exit is already there).
    let collect = |pipe: Option<mpsc::Receiver<Vec<u8>>>| {
        pipe.and_then(|rx| rx.recv_timeout(Duration::from_secs(2)).ok())
            .unwrap_or_default()
    };
    Ok(Output {
        status,
        stdout: collect(stdout),
        stderr: collect(stderr),
    })
}

fn read_in_background(mut pipe: impl Read + Send + 'static) -> mpsc::Receiver<Vec<u8>> {
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = pipe.read_to_end(&mut bytes);
        let _ = sender.send(bytes);
    });
    receiver
}

/// How long one Cairn CLI call may take before the app gives up on it. `service status` reads a
/// file and asks the hub; stopping waits for the hub to close; a restart stops then starts. Anything
/// else (sign-in start, which runs the Windows task scheduler with its own 30 s limits) gets 60 s.
pub fn timeout_for(args: &[&str]) -> Duration {
    let seconds = match args {
        ["service", "status", ..] => 20,
        ["service", "stop", ..] => 30,
        ["service", "restart", ..] => 90,
        _ => 60,
    };
    Duration::from_secs(seconds)
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).trim().to_string()
}

/// `node --version` as "22.23.5", or None when it does not run (or does not answer in 15 s).
pub fn node_version(node: &Path) -> Option<String> {
    let output =
        run_with_timeout(Command::new(node).arg("--version"), Duration::from_secs(15)).ok()?;
    output
        .status
        .success()
        .then(|| text(&output.stdout).trim_start_matches('v').to_string())
}

/// Node lines Cairn supports (package.json engines): 22.23.4+, 24.22.1+, 26.12.1+.
pub fn node_supported(version: &str) -> bool {
    let parts: Vec<u64> = version.split('.').map(|p| p.parse().unwrap_or(0)).collect();
    let (major, minor, patch) = (
        parts.first().copied().unwrap_or(0),
        parts.get(1).copied().unwrap_or(0),
        parts.get(2).copied().unwrap_or(0),
    );
    let at_least = |m: u64, p: u64| (minor, patch) >= (m, p);
    match major {
        22 => at_least(23, 4),
        24 => at_least(22, 1),
        26 => at_least(12, 1),
        m if m > 26 => true,
        _ => false,
    }
}

#[derive(Debug, Clone)]
pub struct Cairn {
    pub node: PathBuf,
    pub repo: PathBuf,
    /// The copy shipped with the app (updated with it), not a developer's clone.
    pub bundled: bool,
}

impl Cairn {
    /// The Cairn CLI with this app's path in CAIRN_APP_EXE, so sign-in start launches the app (not a bare node).
    pub fn command(&self, args: &[&str]) -> Command {
        let mut command = Command::new(&self.node);
        command
            .arg(cli_path(&self.repo))
            .args(args)
            .current_dir(&self.repo);
        // The hub and the tools it starts outlive the AppImage's mount: none of its paths go to them.
        if let Some(mount) = env::var("APPDIR").ok().filter(|dir| !dir.is_empty()) {
            for (name, value) in env::vars_os() {
                let Some(value) = value.to_str().filter(|value| value.contains(&mount)) else {
                    continue;
                };
                match without_mount(value, &mount) {
                    Some(kept) => command.env(&name, kept),
                    None => command.env_remove(&name),
                };
            }
            command.env_remove("APPIMAGE");
        }
        // An AppImage is mounted at a different path on every run: sign-in start must launch the
        // AppImage file itself (APPIMAGE), never the binary inside the mount.
        let appimage = env::var_os("APPIMAGE")
            .map(PathBuf::from)
            .filter(|path| path.is_absolute() && path.is_file());
        if let Some(exe) = appimage {
            command.env("CAIRN_APP_EXE", exe);
        } else if let Ok(exe) = env::current_exe() {
            command.env("CAIRN_APP_EXE", plain_path(&exe));
        }
        if self.bundled {
            command.env("CAIRN_DISTRIBUTION", DISTRIBUTION);
        }
        command
    }

    /// Runs the CLI and returns its stdout, or its stderr as the error. Never waits longer than
    /// `timeout_for(args)`.
    pub fn call(&self, args: &[&str]) -> Result<String, String> {
        let output = run_with_timeout(&mut self.command(args), timeout_for(args))
            .map_err(|e| format!("cairn {}: {e}", args.join(" ")))?;
        if output.status.success() {
            Ok(text(&output.stdout))
        } else {
            let err = text(&output.stderr);
            Err(if err.is_empty() {
                text(&output.stdout)
            } else {
                err
            })
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceStatus {
    pub running: bool,
    pub url: Option<String>,
    /// The hub address with its launch key: the screens get their token only when opened from it (the
    /// hub then keeps a cookie). A plain address shows a page that says to open Cairn from the app.
    #[serde(default)]
    pub open_url: Option<String>,
    pub version: Option<String>,
    pub installed_version: Option<String>,
    pub state: Option<String>,
    /// The supervisor process is alive (it may still be starting the hub).
    pub supervisor: Option<bool>,
    pub autostart: Option<bool>,
    /// The service log (~/.cairn/hub/service.log).
    pub log: Option<String>,
}

impl Cairn {
    /// Starts the background supervisor (`cairn service run`) from the app itself, without waiting.
    ///
    /// `cairn service start` relays through `conhost --headless`, which on recent Windows builds does
    /// not start its child when the caller has no interactive console (the app's case): the hub never
    /// started. Here the app starts Node itself with CREATE_NO_WINDOW, so the supervisor gets a hidden
    /// console that the git and hub processes it starts inherit: no window flashes.
    pub fn spawn_supervisor(&self) -> Result<(), String> {
        let mut command = self.command(&["service", "run"]);
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        own_session(quiet(&mut command))
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Cannot start {}: {e}", self.node.display()))
    }
}

pub fn status(cairn: &Cairn) -> Result<ServiceStatus, String> {
    let out = cairn.call(&["service", "status", "--json"])?;
    if out.trim().is_empty() {
        return Err(format!(
            "The Cairn CLI printed nothing for its status ({} {}). Install Cairn again from its download page.",
            cairn.node.display(),
            cli_path(&cairn.repo).display()
        ));
    }
    serde_json::from_str(&out).map_err(|e| format!("Unexpected status from the Cairn CLI: {e}"))
}

/// Only a loopback hub address is ever shown in the window.
pub fn safe_hub_url(url: &str) -> Option<tauri::Url> {
    let parsed = tauri::Url::parse(url).ok()?;
    let loopback = matches!(parsed.host_str(), Some("127.0.0.1"));
    (parsed.scheme() == "http" && loopback && parsed.port().is_some()).then_some(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_of_an_appimage_mount_are_left_out() {
        let mount = "/tmp/.mount_CairnX";
        assert_eq!(
            without_mount("/tmp/.mount_CairnX/usr/share:/usr/share::/opt/share", mount).as_deref(),
            Some("/usr/share:/opt/share")
        );
        assert_eq!(without_mount("/tmp/.mount_CairnX//usr", mount), None);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn the_supervisor_gets_its_own_session() {
        // Field 6 of /proc/<pid>/stat is the session id: a leader's is its own process id.
        let mut command = Command::new("sh");
        command.args(["-c", "cut -d' ' -f1,6 /proc/$$/stat"]);
        let output = own_session(&mut command).output().unwrap();
        let line = text(&output.stdout);
        let ids: Vec<&str> = line.split_whitespace().collect();
        assert_eq!(ids.len(), 2, "{line}");
        assert_eq!(ids[0], ids[1]);
    }

    #[test]
    fn plain_paths() {
        let plain = |s: &str| plain_path(Path::new(s)).to_string_lossy().into_owned();
        assert_eq!(plain(r"\\?\E:\Code\Cairn"), r"E:\Code\Cairn");
        assert_eq!(
            plain(r"\\?\UNC\server\share\Cairn"),
            r"\\server\share\Cairn"
        );
        assert_eq!(plain(r"C:\Users\me\Cairn"), r"C:\Users\me\Cairn");
        assert_eq!(plain(r"\\?\Volume{abc}\Cairn"), r"\\?\Volume{abc}\Cairn");
        assert_eq!(plain("/opt/cairn"), "/opt/cairn");
    }

    #[test]
    fn node_lines() {
        assert!(node_supported("22.23.5"));
        assert!(!node_supported("22.23.3"));
        assert!(node_supported("24.22.1"));
        assert!(!node_supported("20.19.0"));
        assert!(!node_supported("23.9.0"));
        assert!(node_supported("28.0.0"));
    }

    #[test]
    fn call_timeouts() {
        assert_eq!(timeout_for(&["service", "status", "--json"]).as_secs(), 20);
        assert_eq!(timeout_for(&["service", "stop"]).as_secs(), 30);
        assert_eq!(timeout_for(&["service", "restart"]).as_secs(), 90);
        assert_eq!(timeout_for(&["doctor"]).as_secs(), 60);
    }

    #[cfg(unix)]
    #[test]
    fn a_hung_program_is_stopped_at_its_timeout() {
        let started = Instant::now();
        let result = run_with_timeout(
            Command::new("sh").args(["-c", "sleep 30"]),
            Duration::from_millis(300),
        );
        assert!(result.unwrap_err().contains("did not answer"));
        assert!(started.elapsed() < Duration::from_secs(10));
        let done = run_with_timeout(
            Command::new("sh").args(["-c", "echo out; echo err >&2; exit 3"]),
            Duration::from_secs(10),
        )
        .unwrap();
        assert_eq!(done.status.code(), Some(3));
        assert_eq!(text(&done.stdout), "out");
        assert_eq!(text(&done.stderr), "err");
    }

    #[cfg(unix)]
    #[test]
    fn a_child_that_keeps_the_pipe_open_does_not_hold_the_call() {
        // The program exits at once but leaves a background process holding stdout.
        let started = Instant::now();
        let done = run_with_timeout(
            Command::new("sh").args(["-c", "echo ready; (sleep 20 &) ; exit 0"]),
            Duration::from_secs(10),
        )
        .unwrap();
        assert!(done.status.success());
        assert!(started.elapsed() < Duration::from_secs(8));
    }

    #[test]
    fn hub_url_is_loopback_only() {
        assert!(safe_hub_url("http://127.0.0.1:4777/").is_some());
        assert!(safe_hub_url("http://localhost:4777/").is_none());
        assert!(safe_hub_url("https://127.0.0.1:4777/").is_none());
        assert!(safe_hub_url("http://127.0.0.1.evil.example:4777/").is_none());
        assert!(safe_hub_url("http://127.0.0.1/").is_none());
        assert!(safe_hub_url("javascript:alert(1)").is_none());
    }
}
