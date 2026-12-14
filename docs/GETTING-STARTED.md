# Getting started with Cairn

Cairn gives Copilot, VS Code agent mode, and Kiro a shared local knowledge brain. Everything is installed at user level and can be rolled back.

## 1. Prerequisites

- Node 22.23.4, 24.22.1 or 26.12.1 or later on its line (`node --version`); `cairn doctor` names the patched minimum for your Node line
- Git
- At least one supported agent host

## 2. Clone and initialize

```powershell
git clone https://github.com/Nathan2BLK/C.A.I.R.N.git
cd C.A.I.R.N
node cli/bin/cairn.mjs doctor
node cli/bin/cairn.mjs init --vault C:\path\brain --owner "Your Name" --git
```

`init` copies the v2 brain template and refuses a non-empty destination. The template includes an Obsidian baseline (typed properties, graph colours, callouts, table views); see [Obsidian with Cairn](OBSIDIAN.md) to open the vault in Obsidian. Point Cairn to the brain in user config or an environment variable:

```powershell
cairn config set vault C:\path\brain
# alternatively, set CAIRN_BRAIN and restart the terminal/editor
```

For convenience, add a `cairn` launcher to `PATH`; otherwise use `node <clone>\cli\bin\cairn.mjs`.

## 3. Choose packs and install

```powershell
cairn pack list
cairn pack info dev
cairn pack enable creative
cairn install --dry-run
cairn install --apply
```

Cairn writes only beneath `~/.cairn`, `~/.copilot`, `~/.kiro`, and the VS Code user directory. Apply creates a backup before changing files. `cairn rollback` restores the latest one, and `cairn uninstall` lists (then, with `--apply`, removes after a backup) everything Cairn wrote in your tools; unowned file conflicts require review and, only if intended, `--force`.

## 4. Verify an agent

| Host | Check |
|---|---|
| Copilot | Start a new session and ask it to search the brain. `/mcp` should list Cairn. |
| VS Code | Reload the window, open Copilot Chat in Agent mode, select a Cairn agent, and confirm the `cairn` tools are available. |
| Kiro | Open the MCP view and confirm `cairn` is connected, then ask Kiro to show the brain context. |

Kiro's installed session hooks call `cairn hook`; they provide a compact, secret-redacted vault digest at session start. Before opening a host, `cairn verify` checks statically that each installed tool sees its agents, the coordinator's dispatch list, the `cairn` MCP server and the models of your tiers, and prints a fix for each failing row. Test `cairn doctor --json` if any host remains unconfigured.

## 5. Use the brain

```powershell
cairn brain index
cairn brain search "rollback"
cairn brain get <note> --summary
cairn brain lint
```

See the [user guide](USER-GUIDE.md) for writes, packs, usage, ingest, sharing, updates, rollback, and agent tool details.

## Update

```powershell
cairn update --check
cairn update --apply
```

Git-clone updates require a clean tree. Check fetches and reports ahead/behind status and release notes without changing the clone; apply fast-forwards with `git pull --ff-only`, then reruns the backed-up install.

## Next

- Open the brain folder in Obsidian if desired.
- Run `cairn usage collect --since 30d` for local usage reporting.
- Keep personal and sensitive notes gated by classification, privacy, and visibility.
- Use [Troubleshooting](TROUBLESHOOTING.md) before sharing diagnostic output.
