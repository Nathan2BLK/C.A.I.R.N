# Cairn user guide

Cairn is a local, dependency-free CLI and MCP server for a Markdown knowledge brain. Commands below use `cairn`; if no launcher is on `PATH`, use `node path\to\cairn\cli\bin\cairn.mjs`.

## Start and install

```powershell
cairn init --vault C:\path\brain --owner "Your Name" --git
cairn config set vault C:\path\brain
cairn doctor
cairn pack list
cairn install --dry-run
cairn install --apply
```

`CAIRN_BRAIN` also selects a vault. `init` refuses a non-empty directory. Install is user-level and backs up changed files; `rollback` restores the latest backup or `--to <timestamp>`. Review conflicts before using `install --force`.

## Daily brain use

```powershell
cairn brain search "deployment rollback"
cairn brain get <note> --summary
cairn brain get <note> --outline
cairn brain get <note> --section "Notes"
cairn brain index
cairn brain lint
```

Create and update notes with:

```powershell
cairn brain new --type howto --title "..." --summary "..."
cairn brain append <note> --section Log --text "..."
cairn brain set <note> key=value
cairn brain link <note> <target>
cairn brain log "..."
```

Writes validate notes and refuse secret-like content. Use `--json` on supported read commands when a script needs structured output.

Search is always current: every write through Cairn updates the index, and each search first picks up notes added, edited, renamed or deleted elsewhere (Obsidian, git, sync). When that happened, `cairn brain search` says so on stderr; if the index cannot be refreshed it answers from the last index and prints `Index may be stale: <reason>`. `cairn brain index` is only needed to re-hash every note on purpose.

## Packs and usage

```powershell
cairn pack list
cairn pack info <name>
cairn pack enable <name>
cairn pack disable <name>
cairn install --apply
cairn usage collect --since 30d
cairn usage report --by day
```

Usage is local. Reports group by `day`, `model`, or `tool` and do not convert native cost units.

## Share

Register another brain, then propose and review a share:

```powershell
cairn brain brains add partner --kind cairn --path C:\path\brain --access write
cairn brain share propose --to partner --min-classification internal
cairn brain share apply <proposal.json> --approve all
```

`propose` is read-only and selects notes that pass classification, privacy, visibility, and secret checks. `apply` requires explicit IDs (or `all`) and refuses a dirty git target or changed proposal content. Every write is recorded in `_brain/share-log.jsonl`.

## Ingest

After connectors are configured in `_brain/config.json` with credentials stored in environment variables:

```powershell
cairn brain ingest list
cairn brain ingest plan [id] [--connector confluence|jira]
cairn brain ingest show <id>
cairn brain ingest done <id>
cairn brain ingest status
```

`list` syncs unless `--cached` is used. `plan` previews source content, and `done` writes a validated note; `--skip` marks an item without writing a note and `--hub` creates a hub-oriented output.

## Update and recover

For a git-clone install:

```powershell
cairn update --check   # fetch tags/remotes, show ahead/behind and release notes
cairn update          # same read-only check
cairn update --apply  # fast-forward, then install with a backup
cairn rollback
```

The clone must be clean. `--apply` only fast-forwards and runs `install --apply`; it never forces or rebases. `update --check --manifest <file>` remains an offline manifest check and cannot be applied.

## Agent and MCP tools

All three agent integrations expose the same local `cairn` MCP server:

| Tool | What it does |
|---|---|
| `brain_context` | Returns note counts, top topics, and recent eligible notes. |
| `brain_search` | Searches metadata and summaries without returning note bodies. |
| `brain_get` | Reads a summary, outline, or selected section. |
| `brain_new` | Creates a validated, deduplicated, secret-checked note. |
| `brain_append` | Appends secret-checked text to a note section. |
| `brain_link` | Links two existing notes. |
| `brain_log` | Adds a compact activity log entry. |

| Host | Installed integration | Practical use |
|---|---|---|
| Copilot | User agents, instructions, brain skill, and MCP config | Use a Cairn agent or ask Copilot to search/read/write the brain. |
| VS Code agent mode | Agent-mode prompt files, shared instructions, and MCP config | Select a Cairn agent and enable the `cairn` tools in Agent mode. |
| Kiro | Always-on steering, Cairn steering files, brain skill, MCP config, and session hooks | Ask Kiro to use the brain tools; hooks provide a compact vault/session digest. |

MCP hides personal and red-privacy notes. It never provides the broader ingest, sharing, update, or install command surface.
