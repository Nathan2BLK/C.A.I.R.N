# How to install the Cairn desktop app

The Cairn app installs Cairn like any other application on Windows. It puts **Cairn** in the Start menu and in the system tray, runs Cairn in the background and shows it in its own window. It brings everything it needs: Cairn itself and its Node.js runtime. There is nothing else to install, no repository to clone and no command to type. It tells you when a new version is out; you choose whether and when to install it.

The screens are the ones described in [How to use Cairn](hub.md). The app is the standard way to open them. A browser is the fallback: `cairn hub` on macOS and Linux, `cairn hub --browser` on Windows. A browser tab opened by hand at `127.0.0.1` shows no data.

## Install

1. Download [`Cairn-setup-x64.exe`](https://github.com/Nathan2BLK/C.A.I.R.N/releases/latest/download/Cairn-setup-x64.exe) from the latest release of the Cairn repository.
2. Optional: check the download. Each release lists the SHA-256 of its installer (`.sha256` file); in PowerShell, `Get-FileHash .\Cairn-setup-x64.exe` must print the same value.
3. Run it. It installs for your user only (`%LOCALAPPDATA%\Programs\Cairn`), without administrator rights.

Until the installer is code-signed, Windows may show *Windows protected your PC*: choose **More info**, then **Run anyway**. On a managed (work) computer, your organisation's policy may block applications installed in your user profile; ask your IT team, or use `cairn hub` from a clone in the meantime.

### On Linux

When a release lists Linux files, there are two; both are for 64-bit Intel and AMD computers (Ubuntu 22.04, Debian 12 or newer):

- **`Cairn-linux-x64.deb`** (Ubuntu, Debian and their relatives): open it with your software centre, or run `sudo apt install ./Cairn-linux-x64.deb`. Cairn joins your applications.
- **`Cairn-linux-x64.AppImage`** (any distribution): one file. Put it in a folder of yours, allow it to run (`chmod +x`), open it. It updates itself in place, so keep it in a folder you can write to.

To check a download, compare it with the `.sha256` file of the same package (`sha256sum`).

What differs from Windows:

- **Tray**: some desktops (GNOME without its AppIndicator extension) have none. Closing Cairn's last window then closes the app, and Cairn keeps running in the background; open it again from your applications. *Check for updates* is in **Setup** too.
- **The `cairn` command** is in `~/.local/bin`.
- **New versions** are proposed in the same window. For the `.deb`, your system then asks for your password, because the package belongs to the system: Cairn never sees it. If you close that prompt, nothing changes. The AppImage needs no password.

## What it does

- **First start**: Cairn starts in the background and opens in the window. When it is in none of your AI tools yet, the [guided setup](hub.md#the-first-time-the-guided-setup) opens by itself and takes you through your tools, the install, your brain and a first session; **Settings › Help and support › Guided setup** opens it again.
- **Workspace window**: on the **Sessions** screen, **Open the Workspace** opens a window with only your sessions ([Workspace](workspace.md)). Closing it stops nothing.
- **The `cairn` command**: the app adds `cairn` and `brain` to your user PATH (`%LOCALAPPDATA%\Cairn\bin`), for your terminal and for the tool configurations Cairn writes (the brain tools of Copilot, VS Code, Kiro and Claude Code run `cairn mcp serve`). Open a new terminal after the first start.
- **Close the window**: Cairn keeps running in the tray. Click the tray icon or the Start menu entry to open it again. A second launch never starts a second Cairn.
- **Tray menu**: *Open Cairn*, *Restart Cairn*, *Start when I sign in*, *Check for updates…*, *Tell me about new versions*, *Preview versions (test builds)*, *Older versions…*, *Quit Cairn* (stops Cairn, then the app).
- **Start when I sign in**: the app registers itself under your sign-in programs and starts hidden in the tray. The same switch is in **Settings > Running in the background**.
- **New versions, never imposed**: the app looks for a new release two minutes after it starts and every six hours (turn *Tell me about new versions* off to stop that; *Check for updates…* still works). When one is out, a window proposes it as soon as you open Cairn, with its release notes: what it brings, why it is worth installing, and what it means for your brains, packs and settings. You choose **Install now**, **Later** (asked again next time the app starts) or **Skip this version**. Nothing installs without that click. Every update is signature-checked against the key built into the app. The git update jobs in **Scheduled** show *Done by the Cairn app*.
- **Release candidates follow release candidates**: an app whose version is a release candidate (`1.0.0-rc.2`, installed by hand from the releases page) is offered the next release candidate, then the final release, without any setting. Test builds of pull requests still need *Preview versions*.
- **Preview versions (off by default)**: turn on *Preview versions (test builds)* in the tray menu, or *Get preview versions* at the bottom of the update window, to be offered the test builds of pull requests and the release candidates before they are released, as updates, in the same window and with the same signature checks. A test build has its own version (`0.12.3-preview.<build>.pr<N>`: the build number grows, so a newer build is always a higher version) and says which pull request it comes from. Turn it off (*Back to final releases* in the update window) and the app proposes the last final release at once, even though its version is lower. Apps with it off never see a test build.
- **Stay on or go back to a version**: every version stays on the [releases page](https://github.com/Nathan2BLK/C.A.I.R.N/releases) (*Older versions…* in the tray). Run an older installer over the installed app to go back; read that version's *Compatibility* notes first.

Your Cairn home (`%USERPROFILE%\.cairn`), your brains and your tool configurations live outside the app: updating or reinstalling it keeps them.

## Uninstall

Remove **Cairn** from Windows **Settings > Apps**. The uninstaller stops Cairn, turns sign-in start off, removes the `cairn` command and its PATH entry, then the app. Your Cairn home and your brains stay; delete them by hand if you want them gone. To also remove what Cairn installed in your tools, run `cairn uninstall --apply` before uninstalling the app (`cairn uninstall` alone shows what it would remove).

On Linux, run `Cairn --uninstall-cleanup` first (for the AppImage: the file itself, with that option): it does the same clean-up. Then `sudo apt remove cairn`, or delete the AppImage. Without that first step, removing the `.deb` still stops Cairn and nothing starts at sign-in any more; only the small `cairn` and `brain` commands stay in `~/.local/bin`.

## Security

- The window shows only two things: the app's own start page and Cairn on `127.0.0.1`. Other links open in your browser (web pages, mail) or are refused, and pages cannot open new windows.
- Cairn's screens cannot call the app. The start page may call two commands (`get_state`, `retry`), each granted by name, under a strict content security policy. The app has no shell, file, dialog or network plugin for pages.
- Programs run without a shell, by absolute path. The installer asks for no administrator rights.
- The Node.js runtime is pinned in `desktop/node-runtime.json` and checked against both its pinned SHA-256 and the one nodejs.org publishes before it is packed.
- App updates are signed; the app refuses an update whose signature does not match its built-in key, or one signed for another version (an attacker cannot push an old signed build as "new"). Going back to an older version is your choice, through its installer.
- On Linux, a `.deb` update is installed by the system's own tools after its password prompt (polkit). The signature is checked first, and the package then goes to the installer from sealed memory, so no other program can swap it in between.
- The update window is the app's own page: it may read the proposed version, its notes and what becomes of your packs and brains with it (`cairn compat`), install, put off or skip it, and open the releases page, nothing else. Links in the notes do not open other sites.

## For maintainers: build and release

The **Desktop app** workflow (`.github/workflows/desktop.yml`) checks the Rust side on every pull request that touches the app, and builds the installer on ready pull requests, manual runs and version tags. `scripts/desktop-stage.mjs` stages what ships: the tracked Cairn files that run (no tests, docs site or build tooling), the pinned Node.js with its licence, and `THIRD-PARTY-NOTICES.txt`, the licence and notice files of every Rust crate linked into `Cairn.exe`. `scripts/rust-notices.mjs` writes that file from `cargo metadata` of the locked build for Windows and the crates' own licence files, with no extra tool (`node scripts/rust-notices.mjs --out notices.txt` to read it); the Rust job of the workflow runs it on every pull request and keeps the file as an artifact, and the installer smoke test checks that it is installed next to `Cairn.exe`.

On a tag `v<version>` it publishes the installer on the GitHub release (created and marked latest if it does not exist), under its versioned name and as `Cairn-setup-x64.exe`, with its `.sha256`, and, when signing is on, the signature and `latest.json` that installed apps read. The release body and the notes in `latest.json` come from the version's CHANGELOG section (`scripts/release-notes.mjs`), *Why update* and *Compatibility* first; `npm run release` refuses a version without them (see CONTRIBUTING.md). The release script keeps `tauri.conf.json`, `Cargo.toml` and `Cargo.lock` at the package version; the workflow refuses a tag that does not match.

**Preview channel.** A ready pull request from this repository builds a test installer with a preview version (`scripts/preview-channel.mjs version`, passed to `desktop-stage.mjs --version`). The `sign-preview` job signs it for that version with a second key that never signs a release (environment `preview`, secrets `TAURI_PREVIEW_SIGNING_PRIVATE_KEY` and `..._PASSWORD`); its public key (variable `CAIRN_PREVIEW_PUBKEY`) is built into every app, which trusts it on the Preview channel only. The installer goes on the pre-release `test-pr-<N>` and, when it is the newest, its manifest becomes `latest.json` on the pre-release `preview`. The `publish` job puts each release candidate's and release's manifest (release key) there as `release.json`, when it is the newest. A preview app reads both and proposes the higher version. `test-builds-cleanup.yml` removes `latest.json` from the channel when its test build is gone. A manual run of the **Desktop app** workflow on `main` builds and publishes a *Preview build of main* the same way (tag `test-pr-main`, version `<version>.preview.<run>.main`), to try everything merged before a release is cut. A pull request labelled `no preview` (before the push) still gets its test build on its page, but preview apps are not offered it: use it while people should be testing a release candidate. The `preview` pre-release is never marked latest and is never removed.

**Linux.** `.github/workflows/desktop-linux.yml` builds the `.deb` and the AppImage on pull requests that touch the app, opens them on Ubuntu 22.04 and 24.04 (X11 and Wayland), Debian and Fedora, goes through every screen and window, installs and removes the `.deb`, and updates an older version of each from its own window while an AI tool uses it (the `.deb` once more behind a real password prompt). Releases ship them once the repository variable `CAIRN_LINUX_RELEASES` is `true` (**Settings > Secrets and variables > Actions > Variables**): a version tag then runs that workflow as a release build, the `sign` job signs both packages with the updater key and adds them to `latest.json` (`scripts/linux-release.mjs`), and the release is refused if one is missing. No new secret is needed. Delete the variable to go back to Windows only: Linux apps already installed then say that they could not check for a new version when a newer one is out. To rehearse the build without publishing anything, run the **Desktop app (Linux)** workflow by hand with *release* ticked. Test builds of pull requests stay Windows only, so *Preview versions* on Linux offers release candidates. An update of the `.deb` runs `dpkg`, which does not fetch packages: a version that needs a new system library must say so in its *Compatibility* notes.

Build locally on Windows (Rust stable, Node 24): `node scripts/desktop-stage.mjs`, then from `desktop/`: `npx @tauri-apps/cli@2.13.0 build --bundles nsis --config src-tauri/bundle-stage/tauri.bundle.json`. A developer run against a clone: set `CAIRN_REPO` (and `CAIRN_NODE` if Node is not on PATH). Tests: `cargo test` (and `cargo test --features updater` for the update flow) and `cargo clippy --all-targets -- -D warnings` in `desktop/src-tauri`.

To raise the bundled Node.js: change `version` and the `win-x64` and `linux-x64` hashes in `desktop/node-runtime.json` (from `https://nodejs.org/dist/v<version>/SHASUMS256.txt`).

To turn on signed updates (once):

1. On your own computer: `npx @tauri-apps/cli@2.13.0 signer generate -w "$HOME/.tauri/cairn.key"` and choose a password. Keep the private key file and its password in your password manager. **Never commit them.**
2. In the repository settings: create the environment **release** (**Environments**), limited to tags `v*`, and put the secrets `TAURI_SIGNING_PRIVATE_KEY` (the content of `cairn.key`) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` there, not at repository level. Only the signing step of the tag-only `sign` job reads them; pull-request builds never see them. Add the variable `CAIRN_UPDATER_PUBKEY` (the content of `cairn.key.pub`) under **Secrets and variables > Actions** (pull-request builds need the public key).
3. Every installer built after that carries the updater and the public key. Installers built before have no updater: install the first signed version by hand once.

Code-signing the installer (Authenticode) removes the SmartScreen warning. Cairn applies to the SignPath Foundation's free programme for open source projects; the workflow is ready for it (SignPath variables and token, then `CAIRN_REQUIRE_AUTHENTICODE=true`). See the [code signing policy](../CODE-SIGNING.md). A version tag already fails when signed self-updates are off, so a release cannot silently ship without them.
