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

### Link raw working files into the graph

Ticket and workstream folders collect raw working files (drafts, analysis, notes) that nothing links to; they show as loose dots in the Obsidian graph. `cairn brain link-raw` lists them in the folder's hub note:

```powershell
cairn brain link-raw [--vault <dir>]           # dry run: prints the links it would add, writes nothing
cairn brain link-raw [--vault <dir>] --write   # applies them
cairn brain link-raw --exclude "Tickets/K-1 - t/vendor/" --no-obsidian-ignore
```

Back up the vault first (copy the folder, or commit it in git): the command edits hub notes. It looks for `Tickets/<KEY - title>/<KEY>.md` and `Workstreams/<name>/<name>.md` (a ticket folder nested at any depth with its own `<KEY>.md` is a hub of its own). For each hub it adds or refreshes one section between `<!-- cairn:working-files:begin -->` and `<!-- cairn:working-files:end -->`: a `## Working files` heading and one link per raw `.md` file in that folder that no note links to, grouped by subfolder and sorted. Links use the full path from the vault root (`[[Tickets/K-1 - t/drafts/notes|notes]]`), so files with the same name stay distinct; a name that cannot be a wikilink (`[ ] | # ^`) becomes a markdown link. Files under `docs/agent/` (machine logs) and the hub itself are never listed, and neither are files already linked from anywhere (the hub's own section does not count, so a second run changes nothing). Files the vault already ignores are skipped too: the folder prefixes of Obsidian's "Excluded files" setting (`userIgnoreFilters` in `.obsidian/app.json`, for example `docs/pages/` or `node_modules/`; a missing or unreadable `app.json` means no filters, and `/regex/` filters are not interpreted). A prefix matches from the vault root and from any folder below it (`docs/pages/` matches `Tickets/K-1/docs/pages/x.md`). Add your own with `--exclude <path-prefix>` (repeatable), or turn the app.json filters off with `--no-obsidian-ignore`. The output counts the excluded files. A folder without a hub note is reported and left alone; no hub is created.

Everything outside the markers, the front matter included, is kept byte for byte (BOM and line endings too). The raw files are never touched, links and junctions are never followed, a hub that is a link or resolves outside the vault is refused, text that looks like a secret is refused, and the write is all or nothing. A hub is refused, alone (the others still apply and the exit code is 2), when its new text would contain something that looks like a secret, when its line endings are mixed (CRLF and LF in one file: make them uniform first), or when it already has its own `Working files` heading outside the markers. A write also appends one entry to `log.md` and to today's `Journal/<date>.md` (created if it does not exist yet), and refreshes the search index; a dry run writes none of these. `--json` prints the plan as JSON; the exit code is 2 when `--write` refused a hub.

Search is always current: every write through Cairn updates the index, and each search first picks up notes added, edited, renamed or deleted elsewhere (Obsidian, git, sync). When that happened, `cairn brain search` says so on stderr; if the index cannot be refreshed it answers from the last index and prints `Index may be stale: <reason>`. `cairn brain index` is only needed to re-hash every note on purpose.

## Multiple brains

Register another vault (your own, or one a teammate published) as a brain, pick one as the active default, or read any registered brain for a single command with `--brain`:

```powershell
cairn brain add team-docs --kind team --path \\share\team-brain --access read
cairn brain list
cairn brain use team-docs
cairn brain search "deployment rollback"          # now reads team-docs by default
cairn brain search "deployment rollback" --brain own   # one-off override, back to your own vault
cairn brain use own                               # reset the default
```

`add`/`list` are aliases of `brains add`/`brains list` (below). `search`, `get`, and `context` default to the active brain when `--brain` is not given; an explicit `--brain <id>` always overrides it for that one call. A brain set with `brain use` must stay in the registry and reachable: if it is removed or its folder disappears, every command that would read it refuses with a clear message (`Active brain '<id>' is no longer registered; run \`cairn brain use own\`` or `... is not reachable ...`) instead of silently falling back to your own vault or returning nothing.

Reading any brain other than your own (the active default, or an explicit `--brain <id>`) only ever returns notes labelled `classification: public` or `internal` with `privacy` other than `red`; unlabeled, `confidential`, and `restricted` notes, and anything privacy `red`, never cross the boundary. This is the same ceiling the MCP server and the hub apply, and it matches what a share proposal selects. Reading is read-only and never writes a search-index cache into the other brain's folder.

`--brain <path>` (an explicit path that is not a registered id) is also accepted ad hoc, useful for a folder you have not registered yet; the stored active default, by contrast, is always a registered id — it is never resolved as a raw path.

URL-backed brains (`--url` instead of `--path`) can be registered for bookkeeping, but are not reachable in this release: any attempt to read or write one is refused with "is URL-backed and is not supported".

The Brain page in `cairn hub` has a brain switcher (kind and access shown per brain) that does the same thing as `cairn brain use`; the health drawer and the page header both show which brain is active, and the content shown (search, note counts, recent notes) is that brain's, under the same classification ceiling as the CLI and MCP.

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

`brains add`/`brains list`/`brains remove` manage the registry (`cairn brain add`/`cairn brain list` are shorter aliases for the first two). `propose` is read-only and selects notes that pass classification, privacy, visibility, and secret checks. `apply` requires explicit IDs (or `all`) and refuses a dirty git target or changed proposal content; it also requires the target brain to be registered with `--access write` (a brain registered read-only, such as one you only read from, refuses every write). Every write is recorded in `_brain/share-log.jsonl`.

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

Every tool takes an optional `brain: "<id>"` argument naming a registered brain (see Multiple brains above) instead of the vault the server was started on. Reading another brain applies the same public/internal classification ceiling as the CLI and never writes a search-index cache into it; writing to another brain (`brain_new`, `brain_append`, `brain_link`, `brain_log`) additionally requires that brain to be registered with `access: write` — a read-only brain refuses every write. A URL-backed brain is refused with "is URL-backed and is not supported"; an unregistered or unreachable brain id is refused without ever naming its filesystem path back to the model.

| Host | Installed integration | Practical use |
|---|---|---|
| Copilot | User agents, instructions, brain skill, and MCP config | Use a Cairn agent or ask Copilot to search/read/write the brain. |
| VS Code agent mode | Agent-mode prompt files, shared instructions, and MCP config | Select a Cairn agent and enable the `cairn` tools in Agent mode. |
| Kiro | Always-on steering, Cairn steering files, brain skill, MCP config, and session hooks | Ask Kiro to use the brain tools; hooks provide a compact vault/session digest. |

MCP hides personal and red-privacy notes. It never provides the broader ingest, sharing, update, or install command surface.
