# Getting started with Cairn

Cairn gives Copilot, VS Code agent mode, and Kiro a shared local knowledge brain. Everything is installed at user level and can be rolled back.

## 1. Prerequisites

- Node 22.23.4, 24.22.1 or 26.12.1 or later on its line (`node --version`); `cairn doctor` names the patched minimum for your Node line
- Git
- At least one supported agent host

## 2. Guided setup (recommended)

```powershell
git clone https://github.com/Nathan2BLK/C.A.I.R.N.git
cd C.A.I.R.N
node cli/bin/cairn.mjs setup --dry-run
node cli/bin/cairn.mjs setup
```

`cairn setup` runs the first-run steps in order, each through the command that already does it:

1. **Checks**: Node and the AI tools found on this computer (`cairn doctor`), the leading tool first. Only tools that are really installed are listed; `--tools copilot,claude-code` picks them yourself.
2. **Brain**: the brain already configured is kept. Otherwise it asks for a folder: an existing brain is attached, an empty or new folder gets a brain from a template (`work`, `life` or `base`). `--brain <folder>` and `--template <id>` answer without asking; with `--yes` and no `--brain`, the brain goes in `Documents/cairn-brain` (or `cairn-brain` in your home folder when there is no Documents folder), and the output says where.
3. **Preset**: the presets of your packs, one line each (`--preset <id>`; none keeps the default packs). See `cairn preset list`.
4. **Install**: what would be written, per tool, then the install after you confirm (a backup first; `cairn rollback` restores it).
5. **Verify**: `cairn verify` for each tool installed.
6. **Next steps**: `cairn hub` and `cairn brief`.

It asks questions only in a terminal. Without a terminal and without `--yes` it prints the plan and exits with code 2, writing nothing; `--dry-run` never writes. `--json` gives each step's id, status (`done`, `skipped`, `failed`) and what it wrote or would write. Running it again is safe: a step already done says *already set up*. The sections below do the same steps by hand.

## 3. Clone and initialize by hand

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

## 4. Choose packs and install

```powershell
cairn pack list
cairn pack info dev
cairn pack enable creative
cairn install --dry-run
cairn install --apply
```

Cairn writes only beneath `~/.cairn`, `~/.copilot`, `~/.kiro`, and the VS Code user directory. Apply creates a backup before changing files. `cairn rollback` restores the latest one, and `cairn uninstall` lists (then, with `--apply`, removes after a backup) everything Cairn wrote in your tools; unowned file conflicts require review and, only if intended, `--force`.

## 5. Verify an agent

| Host | Check |
|---|---|
| Copilot | Start a new session and ask it to search the brain. `/mcp` should list Cairn. |
| VS Code | Reload the window, open Copilot Chat in Agent mode, select a Cairn agent, and confirm the `cairn` tools are available. |
| Kiro | Open the MCP view and confirm `cairn` is connected, then ask Kiro to show the brain context. |

Kiro's installed session hooks call `cairn hook`; they provide a compact, secret-redacted vault digest at session start. Before opening a host, `cairn verify` checks statically that each installed tool sees its agents, the coordinator's dispatch list, the `cairn` MCP server and the models of your tiers, and prints a fix for each failing row. Test `cairn doctor --json` if any host remains unconfigured.

## 6. Use the brain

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
