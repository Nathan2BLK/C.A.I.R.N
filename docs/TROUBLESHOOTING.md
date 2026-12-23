# Troubleshooting

## Start with a report

```powershell
cairn --version
cairn doctor --json
cairn brain info --json
```

Do not include credentials, tokens, private note bodies, or full private config files when sharing diagnostics.

To report a bug or an idea to the project, the **Feedback** screen (`g f`) removes secrets, emails, paths and your own words, shows what will be sent and opens GitHub's issue form. See [Send feedback](USER-GUIDE.md#send-feedback-without-leaking-anything).

To send everything at once, write a support bundle:

```powershell
cairn doctor --report                      # ~/.cairn/support/cairn-report-<time>.json
cairn doctor --report --out report.json    # or a file you choose; --json prints where and what was redacted
```

It is one JSON file (schema `cairn.support-bundle/1`). It opens with `summary`: a few plain sentences to read first (the version, the worst problems of the last 7 days, what the health check found, what is missing). Then come the Cairn, Node and OS versions, `findings` (the problems the diagnostic journal recorded, `LOG-01`, `LOG-02`..., errors first, then the most frequent), the `cairn doctor --json` report, the install state (installed files, changed blocks, drift, lock, tools present and configured), the enabled packs with their versions, a brain summary (registered brain ids, kinds, access, location, note counts; never note titles, bodies or brain paths), `journal` (its status, the summary and the events of the last 7 days, at most 5,000), the last 50 lines of the hub service log (and of its previous file) and the last background job results (`hub/maintenance-state.json`). Hub job logs live in memory only; each job's end and outcome is in the journal. What it could not include is listed in `omitted`.

Everything is redacted before it is written. Names you chose become aliases first: the main brain's folder `<main-brain>`, each registered brain `<brain b…>` and its folder `<brain b… folder>` (the same `b…` alias as in the journal), and every pack that does not ship with Cairn `<pack p…>`, with the agents `<agent a…>`, skills `<skill s…>`, MCP servers `<mcp m…>` and modes it brings, unless a shipped pack uses the same name (plain words such as `work` or `personal` keep their name). Then your home folder becomes `~` (a Cairn home outside it `<cairn-home>`), your user name `<user>` (a common account name such as `user` or `admin` only inside paths), the machine name `<machine>`, emails `<email>`, and every match of Cairn's secret rules (tokens, keys, connection strings, URL logins) `[redacted: <kind>]`. The file is then scanned again with `cairn security scan`'s rules, and a leftover finding refuses the write. `redaction` in the file counts what was replaced. Read it before you share it: only you know what else in it is private, such as a project name in a folder.

In the app: Settings › Help and support › **Create a support report**. When Cairn does not start, the start page has an **Export diagnostics** button, and the tray menu an **Export diagnostics…** item: both write the same file and show it in your file manager. After Settings › Create a support report, the drawer has **Show in Explorer** (Finder on macOS, the file manager on Linux) with the file selected, and **Open the file**.

## The diagnostic journal

Cairn keeps a local journal of what it does and what goes wrong, so a problem can be traced after the fact without sharing anything private:

```powershell
cairn logs                          # the last day, info and above
cairn logs --level error --since 7d # errors of the week
cairn logs --source hub --follow    # hub lines as they come (cli, hub, service, job, workspace, update, backup, brain, app...)
cairn logs summary                  # problems as findings LOG-01, LOG-02..., most frequent first
cairn logs status                   # on or off, size, where (~/.cairn/logs)
cairn logs detailed                 # every hub request and step for 24 h (--hours N, up to 72), then back to normal by itself
cairn logs off                      # stop recording; cairn logs on starts again
```

One JSON line per event in `~/.cairn/logs/events-<day>.jsonl` (the app writes `app-<day>.jsonl`): the time, the level, an event code from a closed list (`cli.command`, `hub.request`, `service.hub.exit`, `job.end`, `workspace.session.end`, `update.apply`, `backup.run`, `brain.sync`, `app.hub.fail`, `hub.warm`, `hub.doctor`, `hub.install`...), the Cairn version and typed fields: numbers (exit code, status, milliseconds), yes/no values, error codes (`ENOENT`, `git-auth`) and names from Cairn's own code (a command, a hub route, a job kind, a tool id). **It never holds** a note, a note title, a path, a brain name (a brain is `b` and six letters, only meaningful on your computer), a search, a message or a value you typed: an error keeps its code, its kind and the Cairn source lines it came from, never its message. A field that is not declared for its event is dropped, and the tests plant fake notes, emails and tokens and fail if one reaches a log file. The journal is never sent anywhere.

Kept 14 days and at most 20 MB (5 MB a file); the oldest files go first. A full disk or a read-only folder never stops Cairn: the line is skipped. Settings › Help and support › **Diagnostic journal** shows its state and the recent problems, turns it on or off and starts detailed mode. `CAIRN_LOG=off` turns it off for a process.

## Let doctor fix what is safe

```powershell
cairn doctor --fix            # the plan: what would run, what it fixes, what it writes; nothing is changed
cairn doctor --fix --apply    # runs the safe steps one by one and reports each result
```

`--fix` gathers the findings of `cairn doctor` and, when a brain is found (or given with `--vault`), of `cairn brain doctor`. Only these Cairn commands are ever run for you, in this order:

| Step | Fixes | Writes | Network |
|---|---|---|---|
| `cairn install --apply` | installed files missing or changed (`installed-drift`, `installed-blocks-changed`), `pack-lock-drift`, `pack-unlocked`, `mcp-missing` for a server Cairn manages | rendered tool files, manifest, `packs.lock.json`; every changed file is backed up first (`cairn rollback`) | no |
| `cairn pack sync` | an external pack that no longer matches its pin (`pack-pin-mismatch`) | the pack's folder, replaced by the pinned content (to keep your changes, run `cairn pack update <id>` instead) | yes: git download from the pack's repository, no paid service |
| `cairn brain card sync` | `card-copy-stale` | the brain's `_brain/brains.json` | no |
| `cairn brain index` | `index-missing`, `index-outdated` | the brain's `_brain/cache/` | no |

Everything else is listed under **Manual** with its `fix` line and why Cairn does not run it (not on the allowlist, no automatic fix, or needs a brain). A failing step is reported with its exit code and output, and the next step still runs; the command then exits 1. After `--apply`, doctor runs again and reports how many findings are left and how many still have a safe fix. `--json` gives `steps`, `manual`, `results` and `after`.

## Common problems

| Symptom | Action |
|---|---|
| `cairn` is not found | Run `node <clone>\cli\bin\cairn.mjs ...`, or add a local launcher to `PATH`. |
| A session says the tool is signed out | Choose **Sign in** where Cairn shows it, or run `cairn workspace signin <tool>`, then send your message again. See [Workspace](howto/workspace.md#sign-in-to-a-tool-again). |
| The guided setup did not open | It opens by itself only when Cairn is in no AI tool yet. Open it from **Settings › Help and support › Guided setup**. |
| An agent is missing from a tool or from Team | It, or its pack, may be off: check **Packs** (or `cairn pack agent <pack> <agent> on`), then start a new session. |
| A scheduled task did not run | Things run only while Cairn runs: turn on **Start when I sign in** in Settings. A task also turns itself off after 3 failures, waits when its script file changed, and skips a folder with uncommitted changes. Its page in **Scheduled** lists each run. See [Schedule](howto/schedule.md). |
| `Vault: ...` missing or wrong | Set `CAIRN_BRAIN` to the vault root and restart the terminal/editor, or run inside that vault. Verify with `cairn brain info`. |
| Vault is not v2 | Preview `cairn brain migrate --to 2`, then apply on a clean git tree. Use `migrate --rollback` if needed. |
| Search returns nothing | Check note eligibility and privacy filters (`cairn brain index` lists typed notes left out). Read the stderr of `cairn brain search`: `Index may be stale: <reason>` means the index could not be refreshed (often another process holding `_brain/cache/index.sqlite`); retry, or run `cairn brain index`. |
| `cairn` MCP is not listed | Run `cairn install --apply`, restart or reload the agent tool, and check its MCP panel. |
| Copilot or Kiro says the command is missing | Ensure the same `cairn` launcher visible in the terminal is also visible to the desktop process; restart it after changing `PATH`. |
| Install reports an unowned conflict | Inspect the existing file. Only use `--force` if overwriting it is intentional. |
| A tool does not show a Cairn agent, or the coordinator cannot start a role | Run `cairn verify` (or `cairn verify <tool>`): each failing row names the file and the fix, usually `cairn install --apply`. |
| You lost a brain, or set up a new computer | `cairn backup restore --to <empty folder>` (add `--from <remote>` on a computer without your Cairn config) rebuilds it from its last backup and lints it; `cairn backup status --vault <brain>` shows what the last backup lacks. |
| An install changed the wrong thing | Run `cairn rollback`, or target a known timestamp with `rollback --to <timestamp>`. |
| You want Cairn out of your tools | `cairn uninstall` lists what it wrote; `cairn uninstall --apply` removes it after a backup (`cairn rollback` undoes it). Edited files are kept unless `--force`. |
| `cairn doctor` shows a `Drift` row | An installed file was modified or removed since Cairn wrote it (warning only). Review the diff against the rendered copy under `rendered/`, then run `cairn install --apply` to restore it; the previous bytes are backed up. |
| `cairn doctor` reports `engine-missing` or `engine-version` | A tool an enabled pack needs (Slidev, python-pptx, Pandoc, Playwright's Chromium) is absent or outside the required versions. Cairn installs nothing: run the commands on the `fix` line, then `cairn doctor` again. `cairn doctor --engines` lists every known engine. |
| `cairn doctor` says `vault-git-refused`, or Health says "Cairn does not run git in it" for a brain that is a git repo | Cairn refuses to run git in a repository whose own `.git/config` names a program or another file for git to use (for example `core.sshCommand`, `credential.helper`, a filter, `core.fsmonitor` set to a program path). The finding lists each key and the command that removes it: `git -C "<brain>" config --local --unset <key>`. If you set it yourself and trust it, put it in your global git config (`git config --global ...`) instead. `core.fsmonitor = true` or `false` (set by Git for Windows and by `feature.manyFiles`) is not a program and is not refused. Key names are shown in lower case: `git -C "<brain>" config --local --list` shows the exact spelling when a key has a sub-name (`remote.<name>.uploadpack`). |
| Update reports a dirty clone | Commit or stash Cairn clone changes. `cairn update --apply` never commits or discards them. |
| Update cannot fast-forward | The local clone is ahead or diverged. Reconcile the branch manually, then rerun `cairn update --check`. |
| Share apply is refused | Confirm the proposal still matches, the target is clean, the selected brain is registered with write access, and `--approve` names proposal IDs or `all`. |
| Ingest cannot authenticate | Keep credentials in environment variables named by the connector config; do not put tokens in `_brain/config.json`. |
| MCP cannot read a note | Personal-visibility and red-privacy notes are intentionally hidden from MCP. Try the local CLI if the vault owner should see them. |

## Desktop app: install and updates

### Installing on a computer without internet (WebView2)

The Cairn app draws its window with Microsoft Edge WebView2. Windows 11 and an up-to-date Windows 10 already have it. When it is missing, the installer downloads it, so a computer that is offline (or behind a proxy that blocks Microsoft's download) stops there.

1. Check whether WebView2 is installed (PowerShell): `Get-ItemProperty 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}' -ErrorAction SilentlyContinue | Select-Object pv`. A version number means it is there.
2. If not: on a connected computer, download the **Evergreen Standalone Installer** (x64) of the WebView2 Runtime from Microsoft's WebView2 page, copy it with the Cairn installer, and run it first.
3. Run the Cairn installer. It finds WebView2 and downloads nothing.

Cairn itself never needs the network: the installer carries Node.js and Cairn, and the hub listens on `127.0.0.1` only.

### An update failed

The update window says *The download stopped* or *could not be installed*. Nothing is lost: your settings, brains and `~/.cairn` are kept, and a failed download changes nothing.

1. Quit the app (tray icon › Quit).
2. Download the installer of the version you want (`Cairn-setup-x64.exe` under that version) from the [releases page](https://github.com/Nathan2BLK/C.A.I.R.N/releases).
3. Run it. It installs over the current app, whichever version that is.
4. Open the app; `cairn doctor` in a terminal confirms the result.

If the app does not start at all after an update, do the same: the installer of the previous version installs over a broken one.

### All hub ports are in use

The hub listens on port 4777, or the next free one up to 4782. When all six are taken, `cairn hub` and `cairn service start` stop with *Ports 4777 to 4782 are all in use*, and the app shows its start page with the reason.

1. See who holds them. Windows: `netstat -ano | findstr ":477 :478"`, then `Get-Process -Id <PID>`. macOS and Linux: `lsof -nP -iTCP:4777-4782 -sTCP:LISTEN`.
2. Often they are old Cairn hubs (another Cairn home, a demo, a hub started with `cairn hub --foreground` in a forgotten terminal): stop them with `cairn service stop` (add `--home <dir>` for another home) or Ctrl+C in their terminal.
3. Otherwise choose another port: `cairn service stop`, then `cairn service start --port 4790`. The app uses the background hub that is running and follows its port. For a hub in the foreground: `cairn hub --port 4790`.

## Going back to an older version

Every release says under **Compatibility** in the [changelog](https://github.com/Nathan2BLK/C.A.I.R.N/blob/main/CHANGELOG.md) whether going back is safe and what to undo. Within 1.x an older Cairn reads what a newer one wrote: it keeps the keys it does not know and says so in `cairn doctor` (see [What Cairn 1.0 keeps stable](STABILITY.md)). Going back to 0.12 or older takes one manual step, because those versions refuse a config key they do not know.

1. **Keep a copy of your Cairn home first.** It holds your config, the hub settings and the install backups (your brains are separate folders and are not changed).
   - macOS and Linux: `cp -R ~/.cairn ~/.cairn-before-downgrade`
   - Windows (PowerShell): `Copy-Item -Recurse $HOME\.cairn $HOME\.cairn-before-downgrade`
2. **Install the older version.** App: run its installer from the [releases page](https://github.com/Nathan2BLK/C.A.I.R.N/releases) (it installs over a newer one). From a clone: `git checkout v<version>`.
3. **Going back to 0.12.x or older only: remove the keys it does not know** from `~/.cairn/config.json`. From 1.0 that is `schema`, the line `"schema": "cairn.config/1"` (to 0.11 or older, also `ignoredTools` and `brainsFolder`; the Compatibility notes of each release name its keys). With a text editor, delete those lines; or:
   - macOS and Linux: `node -e 'const fs=require("fs"),f=require("os").homedir()+"/.cairn/config.json",c=JSON.parse(fs.readFileSync(f,"utf8"));for(const k of ["schema"])delete c[k];fs.writeFileSync(f,JSON.stringify(c,null,2)+"\n")'`
   - Windows (PowerShell): `$f="$HOME\.cairn\config.json"; $c=Get-Content $f -Raw | ConvertFrom-Json; $c.PSObject.Properties.Remove('schema'); $c | ConvertTo-Json -Depth 20 | Set-Content $f -Encoding utf8`
4. **Check:** `cairn doctor`, then `cairn install --apply` to render your tools' files with that version (`cairn rollback` undoes it).

What the older version does with the rest:

- **Hub settings** it cannot read: it uses its defaults and keeps the newer file as `settings.json.broken-<time>` before its first save. To get them back after updating again, copy that file over `~/.cairn/hub/settings.json`.
- **Install manifest** of a newer format: read for the files it lists, rewritten at the next `cairn install --apply` with the newer one kept in the backup.
- **Packs** made for the newer version: skipped with a finding that says to update Cairn; the others keep working.
- **Brains**: `cairn brain migrate` never rewrites a brain's layout down; a brain made by a newer Cairn is refused with "update Cairn".

To return to the newer version, install it again: it reads everything the older one left.

## Narrow the failure

Test MCP with a fresh agent session and one simple prompt: “Use Cairn to show the brain context.” If that fails, test the command directly:

```powershell
cairn mcp serve --vault C:\path\brain
```

That command waits for MCP JSON-RPC on standard input, so no prompt or normal shell output is expected. Stop it with Ctrl+C.
