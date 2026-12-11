//! The `cairn` and `brain` commands in a terminal, for the Cairn the app ships.
//!
//! On Windows the app writes two small launchers (`cairn.cmd`, `brain.cmd`) into its data folder's
//! `bin` and adds that folder to the user's PATH (HKCU\Environment, no admin rights). The tool
//! configurations Cairn writes (`cairn mcp serve` for Copilot, VS Code, Kiro) need them. Uninstalling
//! the app removes both. Other platforms keep using a clone and `npm link`.

use crate::cairn::{self, Cairn};
use std::fs;
use std::path::{Path, PathBuf};

pub fn shim_dir() -> PathBuf {
    cairn::data_dir().join("bin")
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
