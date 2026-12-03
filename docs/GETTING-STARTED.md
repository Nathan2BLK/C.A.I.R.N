# Getting started with Cairn

Cairn gives your AI tools (GitHub Copilot, VS Code agent mode, Kiro) one shared set of agents and one searchable brain (a folder of Markdown notes you can also open in Obsidian). Everything is local, user-level, and reversible.

## 1. Prerequisites

- Node 24 or later (`node --version`)
- Git
- At least one of: GitHub Copilot CLI or desktop app, VS Code with Copilot Chat, Kiro

## 2. Install Cairn

```powershell
git clone https://github.com/Nathan2BLK/cairn.git
cd Cairn
cairn doctor          # or: node cli/bin/cairn.mjs doctor
```

To get a `cairn` command, put a small launcher on your PATH (for example `cairn.cmd` in your npm folder that runs `node <clone>\cli\bin\cairn.mjs %*`).

`cairn doctor` shows which tools it found and whether your brain is detected.

## 3. Point Cairn at your brain

Set the folder of your notes once, for your user:

```powershell
[Environment]::SetEnvironmentVariable('CAIRN_BRAIN', 'C:\path\to\Brain', 'User')
```

Restart your terminals and editors afterwards. New brain? Create a folder, add `_brain/config.json`, or ask `cairn brain info`.

Existing v1 brain? Preview with `cairn brain migrate --to 2` (changes nothing), then `--apply` on a clean git tree. `--rollback` undoes it.

## 4. Install into your tools

```powershell
cairn install --dry-run   # shows every file it would write
cairn install --apply     # writes them, after a backup
```

What it writes, and only there: `~/.cairn`, `~/.copilot`, `~/.kiro`, and the VS Code user folder. Files it does not own are never overwritten unless you pass `--force`. `cairn rollback` restores the backup.

## 5. Check it works in each tool

| Tool | How to check |
|---|---|
| Copilot CLI / desktop app | Start a new session. Ask: "search my brain for sheriff". The agent should call `brain_search`. MCP servers are listed by `/mcp`. |
| VS Code | Open Copilot Chat, switch to **Agent** mode, pick the **cairn-coordinator** agent, click the tools icon: `cairn` tools must be listed. Reload the window after installing. |
| Kiro | Open the MCP panel: the `cairn` server must be connected. Ask Kiro to search the brain. |

## 6. Open the brain in Obsidian

Obsidian > **Open folder as vault** > choose your brain folder. The `_brain/cache` folder is generated and git-ignored. Do not edit it.

## 7. Everyday commands

```powershell
cairn brain search "sql failover"      # ranked results with summaries
cairn brain get <note> --summary       # read cheaply; --outline, --section
cairn brain new / set / append / link  # guarded writes (refuse secrets)
cairn brain lint                       # check notes follow the schema
cairn usage report                     # local tool usage totals
```

## 8. Sharing safely

Nothing leaves your brain by itself. `cairn brain export` only includes notes labelled `public` or `internal` and not marked `privacy: red`, and it scans for secrets. Missing labels count as restricted.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `cairn` not found | Add the launcher to PATH, or use the full `node ...\cli\bin\cairn.mjs` path. |
| Tool shows no cairn MCP server | Re-run `cairn install --apply`, then restart the tool. |
| `Vault: not found` in doctor | Set `CAIRN_BRAIN` and restart the terminal. |
| Search returns nothing | Run `cairn brain index`. |
| Install refuses a file | It exists and is not Cairn's. Review it, then use `--force` if you accept the overwrite. |
| Want it all gone | `cairn rollback`. |
