# Definition lint

`cairn lint definitions` (or just `cairn lint`) checks the shipped definitions in `packs/`: `agents.json`, `instructions.md`, `pack.json`, MCP server declarations (`mcp/*.json`), the built-in agent allowlist (`builtins.json`) and every `SKILL.md`. It is deterministic and has no dependencies.

```
cairn lint [definitions] [--strict] [--json] [--rendered <dir>] [--root <packs dir>]
```

- Findings are `{ rule, severity, file, message }`. `severity` is `warn`, or `info` for a deliberate choice that is reported, not blocked (an unrestricted agent, an unused server). The exit code is 0.
- `--strict` exits 1 when there is any `warn` finding; `info` never fails. The pre-push hook (`.githooks/pre-push`) and CI (`.github/workflows/ci.yml`) run `cairn check --strict`, which includes this lint (see [CHECKS.md](CHECKS.md)), so a new or changed definition that warns blocks the push.
- `--json` prints the findings as JSON; the default is a table.
- `--rendered <dir>` also checks installed or rendered `.md` files (for example `~/.cairn/rendered`).

Limits are constants in `core/lint/definitions.mjs` and are project conventions, not platform guarantees.

## Rules

| Rule | Checks |
|---|---|
| `pack-manifest` | `pack.json` parses, its name equals the folder, `contributes` paths exist, `agents.json` has an `agents` array |
| `agent-name` | Agent name is kebab-case |
| `agent-name-unique` | Agent names are unique across all packs |
| `agent-description` | Description is present |
| `agent-description-length` | Description is at most 250 characters |
| `agent-description-when` | Description has a "when to use" cue (when, use, after, before, once, if, during) |
| `agent-tools-unknown` | Tools come from the neutral vocabulary (`adapters/capabilities.mjs`): read, search, edit, run, execute, dispatch, cairn, edit-brain, edit-docs, web, todo, plus `mcp:<server>` (server name `[A-Za-z0-9._/-]+`); `all` must be alone. `browser` and `vscode` were accepted before but no adapter rendered them; they are now unknown |
| `agent-tools-empty` | `tools` is not empty: Copilot reads an empty list as "every tool". List the capabilities, or use `["all"]` on purpose |
| `agent-tools-all` (info) | The agent is unrestricted on purpose (`["all"]`) |
| `agent-mcp-undeclared` | Every `mcp:<server>` (and `cairn`, which implies `mcp:cairn`) is declared by the agent's own pack or by `team`/`brain-skill`. Rendering also refuses (`render-failed`) a server that no available pack declares, so an unknown server can never narrow or widen an allowlist |
| `agent-run-dispatch` | An agent with run/execute and dispatch has a "Run note" section in its contract |
| `agent-readonly-edit` | planner, qa, review, committer and researcher roles do not request edit, edit-brain or edit-docs |
| `agent-roster` | Every agent except the coordinator has a `roster` line or `"roster": false`; the coordinator has none |
| `agent-roster-length` | A roster line is one line of at most 250 characters (also enforced at render) |
| `roster-suspicious` | A roster line does not start like a heading, list item or quote, and does not tell the reader to ignore, override or disregard rules, instructions or guardrails, or to run any command (also enforced at render) |
| `coordinator-roster-anchor` | The coordinator contract has exactly one `## Team` heading (where the roster is generated) |
| `builtin-allowlist` | Each `builtins.json` entry names a built-in agent of each listed harness (`builtinAgents` in `adapters/<id>/manifest.json`), the harness is `copilot` or `kiro`, the name is not a Cairn agent, the purpose is one line of at most 250 characters without the `roster-suspicious` patterns (also enforced at render), and the purpose says when to use it |
| `mcp-manifest` | Each `mcp/*.json` declaration follows the schema below, and a server name is declared once |
| `mcp-unused` (info) | A declared server that no agent requests |
| `contract-secret` | No secret-looking strings in contracts, instructions, skills or MCP declarations (same patterns as `cairn security scan`) |
| `contract-size` | Contract is at most 16 KB |
| `skill-name` | SKILL.md `name` is kebab-case and equals its folder name |
| `skill-description` | SKILL.md has a `description` |
| `absolute-user-path` | No absolute user paths such as `C:\Users\...`, `/Users/...` or `/home/...` |
| `managed-marker` | Rendered files (with `--rendered`) contain `<!-- cairn:managed-file -->` |

## MCP server declarations

A pack lists the MCP servers its agents need with `"contributes": { "mcp": "mcp/" }`, one JSON file per server. An agent requests one with the capability `mcp:<server>`.

| Key | Required | Meaning |
|---|---|---|
| `name` | yes | Server name as the tools know it (`[A-Za-z0-9._/-]+`, for example `com.microsoft/azure`) |
| `purpose`, `configure` | yes | What it is for; how a user adds it (shown by `cairn doctor` and `cairn install`) |
| `managed` | yes | `true`: Cairn writes the entry into each tool's MCP config (stdio only), when an enabled agent requests the server or its pack is enabled. `false`: Cairn only checks that the user configured it |
| `transport` | yes | `stdio` (`command`, optional `args`) or `http` (`url`, https, no query) |
| `harnesses` | yes | Tools it applies to: `copilot`, `vscode`, `kiro` |
| `provided` | no | Tools that supply the server themselves (doctor reports `provided`, not `missing`) |

Declarations never hold credentials or user config values. Any other key (for example `env` or `headers`) is a warning, and so is any key name at any depth or any `args` entry matching `TOKEN|SECRET|PASSWORD|KEY|AUTH|BEARER|COOKIE` (case-insensitive). An invalid declaration is also refused when packs load (`render-failed`).

Declarations of the core packs (`team`, `brain-skill`) are always available, whether or not those packs are enabled; declarations of other packs count only while the pack is enabled.

## Roster and built-in agents

The coordinator's team list is generated (`core/agents/roster.mjs`): the coordinator contract keeps the `## Team` heading and its rule, and each agent's `roster` line is appended there (core roles first, then one `### <pack>` group per enabled pack). `"roster": false` hides an agent that overlaps a core role; it stays dispatchable by name. Harness built-in agents are listed under `### Harness agents (this tool only)` only when a pack allows them in `builtins.json` (`{ "allow": [{ "name", "harnesses", "purpose" }] }`); the shipped allowlist is empty.
