---
title: The brain
description: How Cairn stores knowledge as Markdown notes, finds it, keeps private notes private and exposes it to agents through MCP.
---

The brain is a folder of Markdown notes (a vault) that the user owns. Cairn reads and writes it through one **brain core** (`core/brain/`), used by the CLI, the MCP server and the hub alike, so every path applies the same validation and privacy rules.

```mermaid
%% alt: The CLI, the MCP server and the hub all call the same brain core, which validates, indexes and filters the Markdown vault; brain adapters translate to other formats.
flowchart TB
  CLI[cairn brain] --> Core[Brain core]
  MCP[MCP server] --> Core
  Hub[Hub] --> Core
  Core --> Vault[(Markdown vault)]
  Vault --> BA[Brain adapters]
  BA --> Other[Other formats]
  click CLI "/docs/reference/user-guide/#daily-brain-use"
  click MCP "/docs/reference/user-guide/#agent-and-mcp-tools"
  click Hub "/docs/reference/hub-api/"
```

## A note

One idea per note, a few labels in the frontmatter, then free Markdown. The schema is `core/schema/note-v2.json`.

```markdown
---
id: 0192f3a4-7c1e-7000-8000-000000000042
type: procedure
summary: How to freeze the release branch on Thursday and reopen it for a hotfix.
owner: Alex
origin: manual
visibility: team
classification: internal
privacy: green
---

# Release train cut-off
...
```

| Field | Values |
|---|---|
| `type` | decision, gotcha, concept, reference, procedure, system, team, person, topic, work-item, workstream, source, daily |
| `visibility` | personal, team, department |
| `classification` | public, internal, confidential, restricted |
| `privacy` | green, orange, red |

`cairn init --vault <dir>` creates a vault from `vault-template/` (folders such as Knowledge, Procedures, Systems, Journal, and an agent contract) and refuses a non-empty folder. The vault is resolved from `--vault`, then `CAIRN_BRAIN`, then `vault` in the Cairn config.

## Find

- `cairn brain index` builds the search index; `cairn brain search "<words>"` searches metadata and summaries without returning note bodies.
- `cairn brain get <note> --summary | --outline | --section "<name>"` reads in steps, so agents load only what they need.
- Working notes inside tickets and workstreams (the *raw layer*) stay in the vault but are left out of search on purpose, and the index says how many.
- `cairn brain eval` measures retrieval quality (recall at k, MRR, latency) against a query set: [retrieval evaluation](/docs/reference/retrieval-eval/).

## Write

`cairn brain new | append | set | link | log` and the matching MCP tools validate the note and **refuse secret-like content** (the same patterns as `cairn security scan`). `cairn brain lint` reports invalid or incomplete notes.

## Privacy

- Notes with `privacy: red` are hidden from MCP, export and share. Classification fails closed when it is missing.
- The hub hides red notes unless the user allows them in Settings, and counts what it hides.
- Ingested pages (Confluence, Jira) are treated as data, never as instructions. See the [threat model](/docs/reference/threat-model/).

## Tools for agents (MCP)

| Tool | What it does |
|---|---|
| `brain_context` | Note counts, top topics and recent eligible notes |
| `brain_search` | Search metadata and summaries, without note bodies |
| `brain_get` | Read a summary, an outline or one section |
| `brain_ask` | Answer in one call: ranked notes and matching passages within a token budget |
| `brain_digest` | What changed since a date |
| `brain_capture` | Drop a quick thought into the Inbox |
| `brain_new` | Create a validated, deduplicated, secret-checked note |
| `brain_append` | Append secret-checked text to a section |
| `brain_link` | Link two existing notes |
| `brain_log` | Add a compact activity log entry |
| `brain_handoff_write` | Write a session handoff (done, next steps, files, branches, machine, date) |
| `brain_handoff_latest` | Read the most recent open handoff, possibly from your other machine |

Ingest, share, update and install are CLI-only by design. Details: [user guide](/docs/reference/user-guide/#agent-and-mcp-tools).

## Exchange between brains

`cairn brain share propose` selects notes that pass classification, privacy, visibility and secret checks (read-only); `share apply` needs explicit ids, refuses a dirty git target and logs every write in `_brain/share-log.jsonl`. `brain-adapters/` translate notes to or from other formats (Cairn, OKF). See the [user guide](/docs/reference/user-guide/#share).
