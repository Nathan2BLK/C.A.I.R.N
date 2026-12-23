//! Installs an update of the .deb. The package belongs to the system, so the system asks for permission:
//! polkit's own password prompt (`pkexec`), and nothing else. The updater plugin's installer is not used
//! for a .deb: when that prompt is refused it asks for the password in a window of its own, then runs
//! `sudo`. A refusal here is an answer: nothing changes.
//!
//! dpkg reads the package from a sealed memory file on its standard input, never from a folder: between
//! the signature check and the install, no other program of the user can swap what root installs.

use std::fs::File;
use std::io::{Seek, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::process::{Command, Output, Stdio};

const PKEXEC: &str = "/usr/bin/pkexec";
const DPKG: &str = "/usr/bin/dpkg";

#[derive(Debug, PartialEq)]
pub enum Failure {
    /// The person closed the password prompt, or may not install software on this computer.
    Refused,
    /// No prompt could be shown (no pkexec, no session that can ask), or dpkg failed: what to tell.
    Failed(String),
}

/// `package` must already be verified against its signature.
pub fn install(package: &[u8]) -> Result<(), Failure> {
    let sealed = sealed(package)
        .map_err(|e| Failure::Failed(format!("The package could not be prepared: {e}.")))?;
    let output = Command::new(PKEXEC)
        // Without a desktop prompt, pkexec would ask in the terminal the app was opened from.
        .args(["--disable-internal-agent", DPKG, "-i", "/dev/stdin"])
        .stdin(Stdio::from(sealed))
        .output();
    match output {
        Ok(output) => outcome(&output),
        Err(_) => Err(cannot_ask()),
    }
}

fn cannot_ask() -> Failure {
    Failure::Failed("This computer has no password prompt for installing software (polkit).".into())
}

/// pkexec answers 126 when the prompt is closed and 127 when it could not ask or is not allowed to;
/// anything else is dpkg's own answer.
fn outcome(output: &Output) -> Result<(), Failure> {
    let said = String::from_utf8_lossy(&output.stderr);
    match output.status.code() {
        Some(0) => Ok(()),
        Some(126) => Err(Failure::Refused),
        Some(127) if said.contains("No authentication agent") => Err(cannot_ask()),
        Some(127) => Err(Failure::Refused),
        _ => {
            let last = said.lines().rev().find(|line| !line.trim().is_empty());
            Err(Failure::Failed(match last {
                Some(line) => format!("The system said: {}.", line.trim().trim_end_matches('.')),
                None => "The system stopped without saying why.".into(),
            }))
        }
    }
}

/// A file in memory that holds `bytes` and that nobody can change any more, read from its start.
fn sealed(bytes: &[u8]) -> std::io::Result<File> {
    // SAFETY: the name is a valid C string; the descriptor is checked, then owned by the File alone.
    let mut file = unsafe {
        let fd = libc::memfd_create(
            c"cairn-update".as_ptr(),
            libc::MFD_CLOEXEC | libc::MFD_ALLOW_SEALING,
        );
        if fd == -1 {
            return Err(std::io::Error::last_os_error());
        }
        File::from_raw_fd(fd)
    };
    file.write_all(bytes)?;
    file.rewind()?;
    let seals = libc::F_SEAL_SEAL | libc::F_SEAL_SHRINK | libc::F_SEAL_GROW | libc::F_SEAL_WRITE;
    // SAFETY: a plain fcntl on a descriptor this function owns.
    if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_ADD_SEALS, seals) } == -1 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::os::unix::process::ExitStatusExt;

    fn answer(code: i32, stderr: &str) -> Result<(), Failure> {
        outcome(&Output {
            status: std::process::ExitStatus::from_raw(code << 8),
            stdout: vec![],
            stderr: stderr.into(),
        })
    }

    #[test]
    fn a_sealed_package_reads_back_and_cannot_change() {
        let mut file = sealed(b"package").unwrap();
        let mut text = String::new();
        file.read_to_string(&mut text).unwrap();
        assert_eq!(text, "package");
        assert!(file
            .rewind()
            .and_then(|()| file.write_all(b"other"))
            .is_err());
        assert!(file.set_len(0).is_err());
    }

    #[test]
    fn a_closed_prompt_is_a_refusal_not_a_failure() {
        assert_eq!(answer(0, ""), Ok(()));
        assert_eq!(answer(126, "Request dismissed"), Err(Failure::Refused));
        assert_eq!(answer(127, "Not authorized"), Err(Failure::Refused));
        assert_eq!(
            answer(127, "Error: No authentication agent found."),
            Err(cannot_ask())
        );
        assert_eq!(
            answer(2, "dpkg: error: the frontend lock is held\n\n"),
            Err(Failure::Failed(
                "The system said: dpkg: error: the frontend lock is held.".into()
            ))
        );
    }
}
