## [Upcoming 1.2.0]

### Why update
- **Cairn installs on Linux.** Each release brings a `.deb` for Ubuntu and Debian, and an AppImage, one file that runs on other distributions. Both tell you when a new version is out and install it when you say so, with the same signature checks as on Windows.

### Added
- **Linux downloads on every release**: `Cairn-linux-x64.deb` and `Cairn-linux-x64.AppImage`, with their checksums. The AppImage updates its own file. For the `.deb`, your system asks for your password; close that prompt and nothing changes.

### Fixed
- On Linux, `Cairn --uninstall-cleanup` stops Cairn and turns off its start at sign-in, and removing the `.deb` stops the Cairn that runs from it. A removed app no longer leaves a sign-in entry that fails.
- On Linux, the `.deb` installs what checking for new versions needs on a minimal system, and Cairn sits in a category of your applications menu.
- `cairn service stop` answers once Cairn has stopped, not before: started again right after, by you or by an app that updates itself, Cairn could stay closed.
