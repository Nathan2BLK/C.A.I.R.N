# How to install the Cairn desktop app

The Cairn desktop app installs Cairn like any other application. It puts a **Cairn** entry in the Start menu and an icon in the system tray, keeps the Cairn Hub running in the background, and opens it in its own window. You no longer type `cairn hub`, stop it with Ctrl+C or start it again after an update.

The app is a thin shell around the Cairn you already know: the hub, its settings and its background jobs are the ones described in [How to use the Cairn Hub](hub.md). Nothing leaves your computer except the git fetches you turn on.

Windows 10 or 11 for now. On macOS and Linux, use `cairn service install` (see the hub guide).

## Install

1. Install **Node.js** 22 or 24 (LTS) and **Git for Windows** if you do not have them. The app tells you if one is missing and links to the official download pages.
2. Download `Cairn_<version>_x64-setup.exe` from the latest release of the Cairn repository on GitHub (or, for a build of a pull request, from the **Desktop app** workflow run, artifact `cairn-desktop-windows`).
3. Optional: check the download. The `.sha256` file next to it holds its SHA-256; in PowerShell, `Get-FileHash .\Cairn_*_x64-setup.exe` must print the same value.
4. Run the installer. It installs for your user only (`%LOCALAPPDATA%\Programs\Cairn`), without administrator rights. Windows may show *Windows protected your PC* because the installer is not code-signed yet: choose **More info**, then **Run anyway**.

## First start

The app looks for Cairn in this order: the folder it used last time, then its own copy in `%LOCALAPPDATA%\Cairn\cairn`.

- **Download Cairn** clones the official repository (`main` branch) into that folder. The repository is public, so no sign-in is asked; git never prompts and links inside the repository are checked out as plain files.
- **Use an existing folder…** points the app at a clone you already have (for example `E:\Code\cairn-public`). It must be a Cairn repository.

The app then starts the hub in the background (`cairn service start`) and shows it in its window.

## Everyday use

- **Close the window**: Cairn keeps running in the tray. Click the tray icon, or the Start menu entry, to open it again. A second launch never starts a second Cairn: it brings the window back.
- **Tray menu**: *Open Cairn*, *Restart the hub*, *Start when I sign in* (on or off), *Check for app updates* (when the app was built with signed updates), *Quit Cairn* (stops the background hub, then the app).
- **Start when I sign in**: the app registers itself (not a console) under your user's sign-in programs and starts hidden in the tray. The same switch is in the hub's **Settings > Background and maintenance**.
- **Keeping Cairn up to date**: turn on *Check for Cairn updates* and *Install Cairn updates* in **Settings > Background and maintenance**. The hub restarts on its own after an update, and the window reloads.

## Uninstall

Turn off *Start when I sign in*, choose *Quit Cairn*, then remove **Cairn** from Windows **Settings > Apps**. The uninstaller removes the app only. Your Cairn home (`%USERPROFILE%\.cairn`), your brains and the Cairn clone in `%LOCALAPPDATA%\Cairn` stay; delete them by hand if you want them gone.

## Security

- The window shows only two things: the app's own start page and the hub on `127.0.0.1`. Any other link opens in your browser (web pages, mail) or is refused. The hub page cannot call the app.
- The start page may call five app commands, each granted by name; the app has no shell, file or network plugin for pages. A strict content security policy applies (no inline script, no remote script).
- The installer installs per user and asks for no administrator rights. The background hub keeps its usual protections (loopback only, per-run token, preview before every action).
- Signed self-updates of the app are off until the maintainer adds the update keys (below). Without them, the app is updated by installing the new setup; Cairn itself updates from the hub.

## For maintainers: build and release

The **Desktop app** workflow (`.github/workflows/desktop.yml`) checks the Rust side on every pull request that touches `desktop/` and builds the Windows installer on ready pull requests, manual runs and version tags. On a tag `v<version>` it attaches the installer (and its `.sha256`) to the GitHub release, creating a draft release if none exists. The release script keeps `desktop/src-tauri/tauri.conf.json`, `Cargo.toml` and `Cargo.lock` at the package version, and the workflow refuses a tag that does not match.

Build locally (Rust stable, Node 24): `npx @tauri-apps/cli@2.13.0 build --bundles nsis` from `desktop/`. Tests: `cargo test`, `cargo clippy --all-targets -- -D warnings` in `desktop/src-tauri`.

To turn on signed self-updates:

1. On your own computer, generate a key pair: `npx @tauri-apps/cli@2.13.0 signer generate -w "$HOME/.tauri/cairn.key"` and choose a password. Keep the private key file and its password in your password manager. **Never commit it.**
2. In the repository settings (**Secrets and variables > Actions**): secret `TAURI_SIGNING_PRIVATE_KEY` (the private key file's content), secret `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, and variable `CAIRN_UPDATER_PUBKEY` (the content of `cairn.key.pub`).
3. The next tag builds the app with its updater, signs the installer and publishes `latest.json` with the release. Installed apps check `releases/latest/download/latest.json`, verify the signature against the public key built into them, and refuse a signature made for another version.

Code-signing the installer (Authenticode) removes the SmartScreen warning; it needs a certificate and is not set up.
