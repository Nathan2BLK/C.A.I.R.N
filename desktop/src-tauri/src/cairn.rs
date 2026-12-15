//! Where Cairn and its Node runtime live, and running the Cairn CLI without a console window.
//!
//! The installer ships both inside the app (`<resources>/cairn` and `<resources>/node`), so the app
//! needs nothing else on the computer. A developer can point the app at a Cairn clone instead with
//! `CAIRN_REPO` (and Node on PATH, or `CAIRN_NODE`). Nothing here goes through a shell: every
//! program is called by its absolute path with an argument list.

use serde::{Deserialize, Serialize};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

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
}

impl Default for AppConfig {
    fn default() -> Self {
        AppConfig {
            notify_updates: true,
            skipped_version: None,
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

fn exe_names(name: &str) -> Vec<String> {
    if cfg!(windows) {
        vec![format!("{name}.exe"), format!("{name}.cmd")]
    } else {
        vec![name.to_string()]
    }
}

/// A program on PATH, as an absolute path (never a bare name handed to the OS to resolve later).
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

/// The Cairn the app runs: the copy shipped in its resources, or a developer's clone.
pub fn locate(resources: Option<&Path>) -> Result<Cairn, String> {
    if let Some(repo) = env::var_os("CAIRN_REPO").map(PathBuf::from) {
        if !is_cairn_repo(&repo) {
            return Err(format!(
                "CAIRN_REPO={} is not a Cairn folder.",
                repo.display()
            ));
        }
        let node =
            find_node().ok_or("CAIRN_REPO is set but Node.js was not found (set CAIRN_NODE).")?;
        return Ok(Cairn {
            node,
            repo,
            bundled: false,
        });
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

pub fn run(command: &mut Command) -> Result<Output, String> {
    quiet(command).output().map_err(|e| e.to_string())
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).trim().to_string()
}

/// `node --version` as "22.23.5", or None when it does not run.
pub fn node_version(node: &Path) -> Option<String> {
    let output = run(Command::new(node).arg("--version")).ok()?;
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
        if let Ok(exe) = env::current_exe() {
            command.env("CAIRN_APP_EXE", plain_path(&exe));
        }
        if self.bundled {
            command.env("CAIRN_DISTRIBUTION", DISTRIBUTION);
        }
        command
    }

    pub fn call(&self, args: &[&str]) -> Result<String, String> {
        let output = run(&mut self.command(args))?;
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
        quiet(&mut command)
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
    fn hub_url_is_loopback_only() {
        assert!(safe_hub_url("http://127.0.0.1:4777/").is_some());
        assert!(safe_hub_url("http://localhost:4777/").is_none());
        assert!(safe_hub_url("https://127.0.0.1:4777/").is_none());
        assert!(safe_hub_url("http://127.0.0.1.evil.example:4777/").is_none());
        assert!(safe_hub_url("http://127.0.0.1/").is_none());
        assert!(safe_hub_url("javascript:alert(1)").is_none());
    }
}
