//! The `cairn` and `brain` commands in a terminal, for the Cairn the app ships.
//!
//! On Windows the app writes two small launchers (`cairn.cmd`, `brain.cmd`) into its data folder's
//! `bin` and adds that folder to the user's PATH (HKCU\Environment, no admin rights). The tool
//! configurations Cairn writes (`cairn mcp serve` for Copilot, VS Code, Kiro) need them. Uninstalling
//! the app removes both. On Linux it writes two small shell scripts (`cairn`, `brain`) into
//! `~/.local/bin` (on most distributions' PATH already; the app never edits shell startup files). A
//! deb or rpm install lives in a fixed folder, so the scripts point there; an AppImage runs a copy of its
//! Node and Cairn in the data folder's `runtime` (see `settle`).
//! macOS keeps using a clone and `npm link`.

use crate::cairn::{self, Cairn};
use std::fs;
use std::path::{Path, PathBuf};

pub fn shim_dir() -> PathBuf {
    if cfg!(target_os = "linux") {
        if let Some(home) = std::env::var_os("HOME") {
            return PathBuf::from(home).join(".local").join("bin");
        }
    }
    cairn::data_dir().join("bin")
}

/// Marks the scripts the app wrote, so removing them never touches a `cairn` the user made.
const SH_MARKER: &str = "# Written by the Cairn app; it is rewritten on each start.";

/// A POSIX shell launcher: the bundled Node runs the bundled script, with the app's distribution
/// marker. Paths go in single quotes (a `'` inside becomes `'\''`), so nothing in them is expanded.
pub fn shim_text_sh(node: &Path, script: &Path) -> String {
    let quote = |p: &Path| format!("'{}'", p.display().to_string().replace('\'', "'\\''"));
    format!(
        "#!/bin/sh\n{SH_MARKER}\nCAIRN_DISTRIBUTION={} exec {} {} \"$@\"\n",
        cairn::DISTRIBUTION,
        quote(node),
        quote(script)
    )
}

/// The Cairn an AppImage runs. Its own files are in a mount (`/tmp/.mount_*`) that moves on every start
/// and is gone when the app closes, while the background hub, the terminal commands and the AI tools'
/// `cairn mcp serve` go on: Node and Cairn are copied to the data folder's `runtime/<version>`, once per
/// app version, and everything runs from there. `version` is the app's own (`package_info`), which test
/// builds have and Cargo.toml does not. Any other install is used where it is.
pub fn settle(cairn: Cairn, version: &str) -> Result<Cairn, String> {
    if !cfg!(target_os = "linux") || !cairn.bundled || std::env::var_os("APPIMAGE").is_none() {
        return Ok(cairn);
    }
    let resources = cairn
        .repo
        .parent()
        .ok_or("The app cannot find its own files.")?;
    let runtimes = cairn::data_dir().join("runtime");
    let (repo, fresh) = place_runtime(resources, &runtimes, version)?;
    let settled = Cairn {
        node: repo.with_file_name("node").join("node"),
        repo,
        bundled: true,
    };
    if fresh && other_runtimes(&runtimes, version).next().is_some() {
        // A hub of the version before may still run from the folder about to go.
        let _ = settled.call(&["service", "stop"]);
    }
    for old in other_runtimes(&runtimes, version) {
        let _ = fs::remove_dir_all(old);
    }
    Ok(settled)
}

fn other_runtimes(runtimes: &Path, version: &str) -> impl Iterator<Item = PathBuf> {
    let keep = runtimes.join(version);
    fs::read_dir(runtimes)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(move |path| *path != keep)
}

/// Copies `resources`' Cairn and Node to `runtimes/<version>` unless they are there; returns the Cairn
/// folder and whether it was copied now. Renamed into place last: a copy cut short is never used.
fn place_runtime(
    resources: &Path,
    runtimes: &Path,
    version: &str,
) -> Result<(PathBuf, bool), String> {
    let target = runtimes.join(version);
    if target.is_dir() {
        return Ok((target.join("cairn"), false));
    }
    let part = runtimes.join(format!("{version}.part"));
    let _ = fs::remove_dir_all(&part);
    copy_tree(&resources.join("cairn"), &part.join("cairn"))?;
    copy_tree(&resources.join("node"), &part.join("node"))?;
    fs::rename(&part, &target).map_err(|e| format!("Cannot place {}: {e}", target.display()))?;
    Ok((target.join("cairn"), true))
}

fn copy_tree(from: &Path, to: &Path) -> Result<(), String> {
    fs::create_dir_all(to).map_err(|e| format!("Cannot create {}: {e}", to.display()))?;
    for entry in fs::read_dir(from).map_err(|e| format!("Cannot read {}: {e}", from.display()))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let target = to.join(entry.file_name());
        if entry.file_type().map_err(|e| e.to_string())?.is_dir() {
            copy_tree(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), &target)
                .map_err(|e| format!("Cannot copy {}: {e}", entry.path().display()))?;
        }
    }
    Ok(())
}

#[cfg(unix)]
fn make_executable(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o755))
        .map_err(|e| format!("Cannot make {} executable: {e}", path.display()))
}

#[cfg(not(unix))]
fn make_executable(_path: &Path) -> Result<(), String> {
    Ok(())
}

fn install_linux(cairn: &Cairn) -> Result<(), String> {
    let dir = shim_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("Cannot create {}: {e}", dir.display()))?;
    let bin = cairn.repo.join("cli").join("bin");
    for (name, script) in [("cairn", "cairn.mjs"), ("brain", "brain.mjs")] {
        let path = dir.join(name);
        // A `cairn` the user wrote themselves is theirs: only scripts carrying the marker are rewritten.
        if path.exists() && !fs::read_to_string(&path).is_ok_and(|text| text.contains(SH_MARKER)) {
            continue;
        }
        write_if_changed(&path, &shim_text_sh(&cairn.node, &bin.join(script)))?;
        make_executable(&path)?;
    }
    Ok(())
}

/// A batch launcher: the bundled Node runs the bundled script, with the app's distribution marker.
/// `%` is doubled so a path is never expanded as a variable.
pub fn shim_text(node: &Path, script: &Path) -> String {
    let quote = |p: &Path| p.display().to_string().replace('%', "%%");
    format!(
        "@echo off\r\nrem Written by the Cairn app; it is rewritten on each start.\r\nsetlocal\r\nset \"CAIRN_DISTRIBUTION={}\"\r\n\"{}\" \"{}\" %*\r\n",
        cairn::DISTRIBUTION,
        quote(node),
        quote(script)
    )
}

#[cfg_attr(not(windows), allow(dead_code))]
fn same_dir(a: &str, b: &str) -> bool {
    let norm = |s: &str| s.trim().trim_end_matches(['\\', '/']).to_lowercase();
    !a.trim().is_empty() && norm(a) == norm(b)
}

/// PATH with `dir` appended, or None when it is already there.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn path_with(existing: &str, dir: &str) -> Option<String> {
    if existing.split(';').any(|entry| same_dir(entry, dir)) {
        return None;
    }
    let base = existing.trim_end_matches(';');
    Some(if base.is_empty() {
        dir.to_string()
    } else {
        format!("{base};{dir}")
    })
}

/// PATH without `dir`, or None when it was not there.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn path_without(existing: &str, dir: &str) -> Option<String> {
    let kept: Vec<&str> = existing
        .split(';')
        .filter(|entry| !same_dir(entry, dir))
        .collect();
    (kept.len() != existing.split(';').count()).then(|| kept.join(";"))
}

fn write_if_changed(path: &Path, text: &str) -> Result<(), String> {
    if fs::read_to_string(path).ok().as_deref() == Some(text) {
        return Ok(());
    }
    fs::write(path, text).map_err(|e| format!("Cannot write {}: {e}", path.display()))
}

/// Writes the launchers and puts their folder on the user's PATH. Only for the bundled Cairn.
pub fn install(cairn: &Cairn) -> Result<(), String> {
    if cfg!(target_os = "linux") && cairn.bundled {
        return install_linux(cairn);
    }
    if !cfg!(windows) || !cairn.bundled {
        return Ok(());
    }
    let dir = shim_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("Cannot create {}: {e}", dir.display()))?;
    let bin = cairn.repo.join("cli").join("bin");
    write_if_changed(
        &dir.join("cairn.cmd"),
        &shim_text(&cairn.node, &bin.join("cairn.mjs")),
    )?;
    write_if_changed(
        &dir.join("brain.cmd"),
        &shim_text(&cairn.node, &bin.join("brain.mjs")),
    )?;
    user_path::add(&dir.display().to_string())
}

/// Removes the launchers and their PATH entry (uninstall).
pub fn remove() -> Result<(), String> {
    let dir = shim_dir();
    if cfg!(target_os = "linux") {
        for name in ["cairn", "brain"] {
            let path = dir.join(name);
            if fs::read_to_string(&path).is_ok_and(|text| text.contains(SH_MARKER)) {
                let _ = fs::remove_file(path);
            }
        }
        let _ = fs::remove_dir_all(cairn::data_dir().join("runtime"));
        return Ok(());
    }
    for name in ["cairn.cmd", "brain.cmd"] {
        let _ = fs::remove_file(dir.join(name));
    }
    let _ = fs::remove_dir(&dir);
    if cfg!(windows) {
        user_path::remove(&dir.display().to_string())
    } else {
        Ok(())
    }
}

#[cfg(windows)]
mod user_path {
    use super::{path_with, path_without};
    use winreg::enums::{RegType, HKEY_CURRENT_USER, KEY_READ, KEY_WRITE};
    use winreg::{RegKey, RegValue};

    fn read() -> Result<(RegKey, String, RegType), String> {
        let key = RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey_with_flags("Environment", KEY_READ | KEY_WRITE)
            .map_err(|e| format!("Cannot open the user environment: {e}"))?;
        match key.get_raw_value("Path") {
            Ok(raw) => {
                let wide: Vec<u16> = raw
                    .bytes
                    .chunks_exact(2)
                    .map(|c| u16::from_le_bytes([c[0], c[1]]))
                    .take_while(|&u| u != 0)
                    .collect();
                Ok((key, String::from_utf16_lossy(&wide), raw.vtype))
            }
            Err(_) => Ok((key, String::new(), RegType::REG_EXPAND_SZ)),
        }
    }

    /// Keeps the value's type (REG_EXPAND_SZ keeps %USERPROFILE%-style entries working).
    fn write(key: &RegKey, value: &str, vtype: RegType) -> Result<(), String> {
        let vtype = match vtype {
            RegType::REG_SZ => RegType::REG_SZ,
            _ => RegType::REG_EXPAND_SZ,
        };
        let bytes: Vec<u8> = value
            .encode_utf16()
            .chain(std::iter::once(0))
            .flat_map(|u| u.to_le_bytes())
            .collect();
        key.set_raw_value(
            "Path",
            &RegValue {
                bytes: bytes.into(),
                vtype,
            },
        )
        .map_err(|e| format!("Cannot update the user PATH: {e}"))?;
        broadcast();
        Ok(())
    }

    /// Tells open programs (Explorer, new terminals) that the environment changed.
    fn broadcast() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
        };
        let name: Vec<u16> = "Environment\0".encode_utf16().collect();
        let mut result = 0usize;
        unsafe {
            SendMessageTimeoutW(
                HWND_BROADCAST,
                WM_SETTINGCHANGE,
                0,
                name.as_ptr() as isize,
                SMTO_ABORTIFHUNG,
                3000,
                &mut result,
            );
        }
    }

    pub fn add(dir: &str) -> Result<(), String> {
        let (key, current, vtype) = read()?;
        match path_with(&current, dir) {
            Some(next) => write(&key, &next, vtype),
            None => Ok(()),
        }
    }

    pub fn remove(dir: &str) -> Result<(), String> {
        let (key, current, vtype) = read()?;
        match path_without(&current, dir) {
            Some(next) => write(&key, &next, vtype),
            None => Ok(()),
        }
    }
}

#[cfg(not(windows))]
mod user_path {
    pub fn add(_dir: &str) -> Result<(), String> {
        Ok(())
    }
    pub fn remove(_dir: &str) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_entries_are_added_once_and_removed_cleanly() {
        let dir = r"C:\Users\a\AppData\Local\Cairn\bin";
        assert_eq!(
            path_with(r"C:\x;%USERPROFILE%\y", dir).as_deref(),
            Some(r"C:\x;%USERPROFILE%\y;C:\Users\a\AppData\Local\Cairn\bin")
        );
        assert_eq!(path_with("", dir).as_deref(), Some(dir));
        assert_eq!(
            path_with(r"C:\x;", dir).as_deref(),
            Some(&*format!(r"C:\x;{dir}"))
        );
        assert_eq!(
            path_with(r"C:\x;c:\users\a\appdata\local\cairn\BIN\", dir),
            None
        );
        assert_eq!(
            path_without(&format!(r"C:\x;{dir};C:\z"), dir).as_deref(),
            Some(r"C:\x;C:\z")
        );
        assert_eq!(path_without(r"C:\x;C:\z", dir), None);
    }

    #[test]
    fn an_appimage_runtime_is_copied_once_per_app_version() {
        let root = std::env::temp_dir().join(format!("cairn-runtime-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let (mount, runtimes) = (root.join("mount"), root.join("runtime"));
        fs::create_dir_all(mount.join("cairn/cli")).unwrap();
        fs::create_dir_all(mount.join("node")).unwrap();
        fs::write(mount.join("cairn/cli/a.mjs"), "one").unwrap();
        fs::write(mount.join("node/node"), "node").unwrap();
        // A copy cut short earlier is started over, not used.
        fs::create_dir_all(runtimes.join("1.0.0-preview.7.pr9.part/cairn")).unwrap();

        let (repo, fresh) = place_runtime(&mount, &runtimes, "1.0.0-preview.7.pr9").unwrap();
        assert!(fresh);
        assert_eq!(fs::read_to_string(repo.join("cli/a.mjs")).unwrap(), "one");
        assert!(repo.with_file_name("node").join("node").is_file());
        assert!(
            !place_runtime(&mount, &runtimes, "1.0.0-preview.7.pr9")
                .unwrap()
                .1
        );

        // The next test build of the same base version gets its own copy.
        fs::write(mount.join("cairn/cli/a.mjs"), "two").unwrap();
        let (repo, fresh) = place_runtime(&mount, &runtimes, "1.0.0-preview.8.pr9").unwrap();
        assert!(fresh);
        assert_eq!(fs::read_to_string(repo.join("cli/a.mjs")).unwrap(), "two");
        assert_eq!(
            other_runtimes(&runtimes, "1.0.0-preview.8.pr9").collect::<Vec<_>>(),
            vec![runtimes.join("1.0.0-preview.7.pr9")]
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn shell_launcher_quotes_paths_and_never_expands_them() {
        let text = shim_text_sh(
            Path::new("/opt/Cairn app/node/node"),
            Path::new("/home/o'neil/$HOME/cairn.mjs"),
        );
        assert!(text.starts_with("#!/bin/sh\n"));
        assert!(text.contains(SH_MARKER));
        assert!(text.contains(
            "CAIRN_DISTRIBUTION=desktop-app exec '/opt/Cairn app/node/node' '/home/o'\\''neil/$HOME/cairn.mjs' \"$@\""
        ));
    }

    #[test]
    fn launcher_quotes_paths_and_never_expands_them() {
        let text = shim_text(
            Path::new(r"C:\Program Files\Cairn\node\node.exe"),
            Path::new(r"C:\Users\100%\cairn.mjs"),
        );
        assert!(text.contains(
            "\"C:\\Program Files\\Cairn\\node\\node.exe\" \"C:\\Users\\100%%\\cairn.mjs\" %*"
        ));
        assert!(text.contains("set \"CAIRN_DISTRIBUTION=desktop-app\""));
        assert!(text.starts_with("@echo off\r\n"));
    }
}
