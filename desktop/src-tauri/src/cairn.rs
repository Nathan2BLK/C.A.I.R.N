//! Finding Node, git and the Cairn clone, and running the Cairn CLI without a console window.
//! Nothing here goes through a shell: every program is called by its absolute path with an argument list.

use serde::{Deserialize, Serialize};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

/// The only repository the app clones on its own (https, the public Cairn repository).
pub const REPO_URL: &str = "https://github.com/Nathan2BLK/C.A.I.R.N.git";

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// ~/.cairn-desktop settings the user may edit: which clone and which Node to use.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AppConfig {
    pub repo: Option<PathBuf>,
    pub node: Option<PathBuf>,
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

/// The clone Cairn manages itself when the user does not pick one: always clean, so updates can fast-forward.
pub fn default_repo() -> PathBuf {
    data_dir().join("cairn")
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

pub fn find_node(config: &AppConfig) -> Option<PathBuf> {
    if let Some(node) = &config.node {
        if node.is_absolute() && node.is_file() {
            return Some(node.clone());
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
                fallbacks.push(
                    PathBuf::from(&base)
                        .join("Programs")
                        .join("nodejs")
                        .join("node.exe"),
                );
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

pub fn find_git() -> Option<PathBuf> {
    which("git").or_else(|| {
        if cfg!(windows) {
            env::var_os("ProgramFiles")
                .map(|base| PathBuf::from(base).join("Git").join("cmd").join("git.exe"))
                .filter(|p| p.is_file())
        } else {
            None
        }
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

pub struct Cairn {
    pub node: PathBuf,
    pub repo: PathBuf,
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
            command.env("CAIRN_APP_EXE", exe);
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
    pub autostart: Option<bool>,
}

pub fn status(cairn: &Cairn) -> Result<ServiceStatus, String> {
    let out = cairn.call(&["service", "status", "--json"])?;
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
