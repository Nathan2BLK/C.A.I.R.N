# Getting started with Cairn

Cairn gives Claude Code, Copilot, VS Code agent mode and Kiro the same AI team and a shared local knowledge brain. Everything is installed at user level and can be rolled back.

Pick your path:

- **Windows**: install the app and follow the guided setup (below). No terminal, no Node, no clone.
- **macOS, Linux, or Windows without the app**: work from a clone, from [step 1](#1-prerequisites). There is no app for macOS, and no Linux download is published.

## Windows: install the app (recommended)

You need at least one AI tool on this computer (Claude Code, GitHub Copilot, VS Code with Copilot, or Kiro). Install [Git](https://git-scm.com) too if you want Cairn to make your brain or back it up.

1. Download [`Cairn-setup-x64.exe`](https://github.com/Nathan2BLK/C.A.I.R.N/releases/latest/download/Cairn-setup-x64.exe) and run it. It installs for your user only, without administrator rights, and brings its own Node.js.
2. If Windows shows *Windows protected your PC* (the installer is not code-signed yet), choose **More info**, then **Run anyway**.
3. Cairn opens in its own window. When it is in none of your AI tools yet, the **guided setup** opens by itself: seven steps, one per screen, and every change is shown before it is written.

| Step | What you do |
|---|---|
| Welcome | Your name (optional) and the theme |
| Your AI tools | Check the tools found; switch off one Cairn should leave alone; **Sign in** to one that is signed out |
| Install the team | Read the list of files, then install (a backup is kept) |
| Your brain (optional) | **No, make me one**, or point at your GitHub repository, Obsidian vault or folder; then back it up to a private GitHub repository if you wish |
| First session | Say hello to the coordinator, in the Workspace or in your own tool |
| Usage and checks (optional) | Count your usage, run the behaviour checks, turn on background jobs |
| You are set | What is done, what is left, and a 60-second tour |

**Finish later** keeps your place; **Settings › Help and support › Guided setup** opens the guide again (also when Cairn was already installed and it did not open by itself). Then [check your agent](#5-verify-an-agent). The app adds a `cairn` command to your PATH: open a new terminal to use it. More: [the desktop app](howto/desktop.md) and [the screens](howto/hub.md).

## 1. Prerequisites

- Node 22.23.4, 24.22.1 or 26.12.1 or later on its line (`node --version`); `cairn doctor` names the patched minimum for your Node line
- Git
- At least one supported agent host: Claude Code, GitHub Copilot, VS Code with Copilot, or Kiro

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

A clone adds no `cairn` command: where this guide says `cairn`, type `node cli/bin/cairn.mjs` from the clone, or add your own launcher. Prefer screens to questions? `node cli/bin/cairn.mjs hub` opens Cairn in your browser, with the same guided setup as the app when Cairn is in none of your tools yet ([how](howto/hub.md#start-it-from-a-terminal)).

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
cairn pack card creative        # what it needs and can do
cairn pack enable creative
cairn install --dry-run
cairn install --apply
```

In your tools, Cairn writes beneath `~/.claude`, `~/.copilot` and `~/.kiro` (VS Code reads the Copilot files), and beneath `~/.codex` and `~/.agents/skills` when Codex is there, and keeps its own state in `~/.cairn`. Apply creates a backup before changing files. `cairn rollback` restores the latest one, and `cairn uninstall` lists (then, with `--apply`, removes after a backup) everything Cairn wrote in your tools; unowned file conflicts require review and, only if intended, `--force`.

## 5. Verify an agent

| Host | Check |
|---|---|
| Claude Code | Start a new session with `claude --agent cairn:coordinator`; `/mcp` should list `plugin:cairn:cairn`. See [Claude Code](howto/claude-code.md). |
| Codex | Start a new session with `codex --profile cairn`, then trust the Cairn hooks once with `/hooks`. See [Codex](howto/codex.md). |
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

The Windows app tells you when a new version is out and installs it only if you choose **Install now**. From a clone:

```powershell
cairn update --check
cairn update --apply
```

Git-clone updates require a clean tree. Check fetches and reports ahead/behind status and release notes without changing the clone; apply fast-forwards with `git pull --ff-only`, then reruns the backed-up install.

## Next

- In the app (or `cairn hub`): [schedule tasks](howto/schedule.md), [run sessions from the Workspace](howto/workspace.md), and add packs or make your own agents on **Packs** and **Create**.
- Open the brain folder in Obsidian if desired.
- Run `cairn usage collect --since 30d` for local usage reporting.
- Keep personal and sensitive notes gated by classification, privacy, and visibility.
- Use [Troubleshooting](TROUBLESHOOTING.md) before sharing diagnostic output.
