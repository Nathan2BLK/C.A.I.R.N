# Provider notes: what each tool does with Cairn

Observed behaviour per tool, from real sessions (screen recordings, 2026-12-03/04). This is the source for the per-tool how-to pages. Items marked **unverified** have not been confirmed in a live session.

## What Cairn installs where

| Tool | Reads | Cairn writes |
|---|---|---|
| Copilot desktop app | `~/.copilot` | `agents/*.agent.md`, `skills/` (cairn, session-start, session-close, feature, review), `mcp-config.json` entry `cairn`, instructions |
| VS Code, Agents window | `~/.copilot` (same as the desktop app) | nothing of its own |
| VS Code, classic chat | `~/.copilot` (same as the desktop app) | nothing of its own |
| Kiro | `~/.kiro` | `steering/cairn*.md`, `agents/cairn-coordinator.json`, `skills/` (same set as Copilot), `settings/mcp.json` entry `cairn`, hooks |
| Codex | `~/.codex`, `~/.agents/skills` | only when `~/.codex` exists: `cairn.config.toml` (profile), `agents/cairn-*.toml`, a block in `AGENTS.md`, `~/.agents/skills/` |

Run `cairn doctor` after `cairn install --apply` to see which tools are configured, which MCP servers the enabled agents need per tool (`configured`, `missing`, `provided`), and which `brain` command is on PATH.

## MCP access and tool allowlists

- Packs declare the MCP servers their agents need (`packs/<pack>/mcp/<server>.json`, see [DEFINITION-LINT.md](DEFINITION-LINT.md)); agents request them with `mcp:<server>`. Only `managed` declarations are written into tool configs: today just `cairn` (from `brain-skill`, rendered byte for byte as before). Organization servers such as `jira-gateway` and `com.microsoft/azure` (from an organisation pack) stay the user's to configure; `cairn doctor` and `cairn install` say where they are missing and give a snippet built from the declaration. Core declarations (`core`, `brain-skill`) are always available; a managed server is written when an enabled agent requests it or its own pack is enabled, so a team-only selection keeps `cairn` (the coordinator and brain-keeper request it) and so does brain-skill alone (its skill uses the brain tools). Organization declarations count only while their pack is enabled.
- **Copilot and VS Code**: an agent's `tools:` line is an allowlist. `mcp:<server>` renders as `<server>/*` (for example `jira-gateway/*`, `com.microsoft/azure/*`); `cairn` renders as `execute` plus `cairn/*`. An agent with `["all"]` gets no `tools:` line (every tool) on purpose; an empty list is a lint warning because Copilot reads it the same way. A capability without a mapping throws (`render-failed`), so nothing is dropped silently.
- **Kiro**: specialists are steering files the coordinator applies; the coordinator agent has `tools: ['*']` and `includeMcpJson: true`, so it reaches every server in `~/.kiro/settings/mcp.json`. The steering file's "Tool capabilities" line lists the `mcp:` servers the role needs. Kiro agent JSON syntax for per-agent MCP servers is **unverified** and not used.
- **Packs and skills**: every enabled pack that loads contributes its skills, agents and MCP servers, in layer order (core, org, contribution), then by pack id; the old fixed skill list is gone, so a community pack's skills render on Copilot and Kiro without an adapter change. A name two packs define is kept from the earlier layer (a `collision-cross-layer` warning names both); two packs of one layer never both load (the later id is skipped with an error finding). A pack that cannot load (unreadable files, refused kind, unsatisfied `cairn` range, unmet `requires`, a name that breaks the kebab-case grammar) is skipped and listed by `cairn check`, `cairn doctor` and the `warnings` of `cairn install` (`pack-skipped` and the rule that caused it; see [SPEC.md](SPEC.md), "Finding rules"); the other packs render normally. See [SPEC.md](SPEC.md).
- **Roster**: the coordinator's `## Team` list is generated from the enabled packs (core roles, then `### <pack>` groups). Harness built-in agents (Copilot: `code-review`, `explore`, `general-purpose`, `research`, `rubber-duck`, `security-review`, `task`, observed in session logs; Kiro: none recorded, **unverified**) are listed only if a pack allows them in `builtins.json`; the shipped allowlist is empty, so the coordinator is told to dispatch only Cairn roles.

## Native tool options (passthrough)

Cairn never limits the tool: any native option of an agent file that Cairn does not model can be set per tool and per agent in the `passthrough` block of `~/.cairn/config.json`, and every `cairn install --apply` writes it again. `*` applies to every agent; a role's own entry wins over it. Values are plain JSON.

```json
{
  "passthrough": {
    "claude-code": { "agents": { "*": { "color": "blue" }, "qa": { "effort": "high", "maxTurns": 40 } } },
    "copilot": { "agents": { "coordinator": { "argument-hint": "What should the team do?" } } },
    "vscode": { "agents": { "*": { "target": "vscode" } } },
    "kiro": {
      "allow": ["model"],
      "agents": { "*": { "includePowers": true }, "qa": { "model": "<a Kiro model id>" } },
      "mcp": { "cairn": { "timeout": 120000, "disabledTools": ["brain_log"] } },
      "settings": { "chat.defaultAgent": "cairn-coordinator", "chat.enableWorkflows": true }
    }
  }
}
```

- Markdown agents (Copilot, Claude Code) get each key as a frontmatter line after Cairn's own (`key: <JSON value>`, valid YAML); Kiro agents get each key as a JSON field after Cairn's own. Keys are written sorted, so two renders stay byte-identical (`cairn check`, render determinism).
- VS Code reads the agent files the Copilot adapter writes (`~/.copilot/agents`), so `vscode` keys go into those files after the `copilot` ones; a key both blocks set to different values is refused for `vscode`.
- Keys Cairn owns are refused, never dropped silently: `cairn install --dry-run` (and `--apply`) lists `passthrough.applied` (file, agent, keys) and `passthrough.refused` (tool, agent or `*`, key, reason), with a `passthrough-refused` warning each; a role no enabled pack renders is listed in `passthrough.unknownAgents` with a `passthrough-unknown-agent` warning. A value carrying the Cairn managed marker is refused too.
- `model` is Cairn's (tiers, `cairn team model`) unless the tool's block says `"allow": ["model"]`; the passthrough value then replaces Cairn's (one `model` key).
- The schema is checked whenever the config is read (`cairn config`, the hub, install): an unknown tool, an unknown key beside `agents` and `allow` (and, for Kiro, `mcp` and `settings`), a role name that is not kebab-case, an option name that is not a plain identifier, or a value over 8 KiB is an error.
- Kiro only: `mcp.<server>` adds native fields to a server Cairn manages in `~/.kiro/settings/mcp.json` (`disabled`, `autoApprove`, `disabledTools`, `timeout`, `env` with `${VAR}` references...). How the server starts (`command`, `args`, `url`, `type`) stays Cairn's, a value that looks like a credential is refused (write `${VAR}`; Kiro expands approved variables), and a server Cairn does not manage gets a `passthrough-unknown-server` warning.
- Kiro only: `settings` sets Kiro CLI settings in `~/.kiro/settings/cli.json`, one key each, merged beside the user's own (`chat.defaultAgent`, `chat.defaultModel`, `chat.enableWorkflows`...). A setting removed from the block is taken back at the next install, unless its value was changed by hand: then it is the user's and stays. `chat.agentEngine` and `acp.agentEngine` other than `v3` are refused (Cairn writes V3 agents and hooks). An unreadable `cli.json` skips the settings, never the install. `cairn uninstall` removes only Cairn's keys and keeps the file.
- Kiro CLI 2.x agent fields (`toolsSettings`, `allowedTools`, `toolAliases`, `keyboardShortcut`) are refused with the V3 way to get the same result: CLI V3 and IDE 1.0 ignore them, and V3 skips a profile that relies on `allowedTools`.

| Tool | Cairn sets (owned, refused in passthrough) | Passthrough can set (examples from each tool's documentation; Cairn does not check names) | Impossible through Cairn |
|---|---|---|---|
| Claude Code (`~/.claude/skills/cairn/agents/<role>.md`) | `name`, `description`, `tools`, `disallowedTools` (dispatch allowlist), `model` (unless allowed), the body and its marker | `color`, `effort`, `maxTurns`, `permissionMode`, `skills`, `mcpServers`, `hooks`, `memory`, `isolation`, `background`, `initialPrompt`, any future frontmatter key | The plugin manifest, hooks and `~/.claude/settings.json` (the user's own file; Cairn writes only the plugin folder) |
| Copilot (`~/.copilot/agents/<role>.agent.md`) | `name`, `description`, `tools` (allowlist with `<server>/*`), `user-invocable`, `model` (unless allowed), the body and its marker | `target`, `mcp-servers`, `disable-model-invocation`, `argument-hint`, `handoffs`, `metadata`, any future frontmatter key | Skills, instructions and `mcp-config.json` options (not agent files) |
| VS Code (same files as Copilot) | as Copilot | as Copilot (merged after `copilot`) | A VS Code-only agent file: VS Code has none of its own here |
| Kiro (`~/.kiro/agents/cairn-<role>.json`) | `name`, `description`, `prompt`, `tools`, `permissions` (subagent allow/deny), `resources` (Cairn rules and skills), `model` (unless allowed); the CLI 2.x fields are refused | `excludedTools`, `includePowers`, `mcpServers`, `hooks` (CLI V3), `welcomeMessage`, `includeMcpJson`, any future field; `mcp.<server>` fields and `settings` (see above) | `permissions.yaml`, `sandbox.json` (the user's trust and security floor), workspace `.kiro` folders (zero footprint in work repositories), powers, Kiro Crew settings |

## Copilot desktop app

Where to look: **Customization** page.

- **MCP Servers**: `cairn` (command `cairn`, args `mcp serve`) shows a green check and a toggle. Confirmed working: `brain_search` returns real vault notes in a session.
- **Skills**: the Cairn skill is in `~/.copilot/skills`. The name shown is the `name:` in the `SKILL.md` header, which must equal the folder name (`cairn`). A mismatch showed as "Couldn't load skill. The skill no longer exists" (fixed in 0.4.1).
- **Agent picker (`+` > Agent)**: only `coordinator` is listed for Cairn. This is intended: the other roles are sub-agents (`user-invocable: false`) that the coordinator dispatches. Other entries (for example "Meta Agentic Project Scaffold") come from other plugins.
- Plugins such as `agent-dev-team` ship agents with the same names (coordinator, developer, qa, planner, committer, docs-keeper, brain-keeper). Disable that plugin to avoid duplicates.

## VS Code, Agents window

Where to look: **Customizations** (Plugins, MCP Servers, Skills, Instructions, Agents, Hooks, Tools, Extensions, Migrations).

- This window uses the same home as the Copilot desktop app (`~/.copilot`): the MCP list shows `~/.copilot/mcp-config.json` servers, agents are listed from `~/.copilot/agents`.
- **MCP Servers**: `cairn` can appear as **Disabled (Globally)**. It must be switched on once with its toggle.
- **Migrations page ("Keep your customizations working")**: the window flags files in the old VS Code format and offers "Migrate with Agent" or "Migrate...". Cairn used to write `Code/User/prompts/cairn-*.agent.md` and `cairn.instructions.md`; those were listed as 8 items to migrate while the same agents already existed in `~/.copilot`. Since 0.4.1 Cairn no longer writes them, and `cairn install --apply` removes the old copies.
- After 0.4.1 the Migrations page drops from 10 items to 2. One of them was Cairn's: the `cairn` server in `Code/User/mcp.json` was offered for migration to `~/.copilot/mcp-config.json` (where it already exists). Since 0.4.2 Cairn no longer writes that entry and install removes it.
- Other migration items are not Cairn's: `~/.agents/hooks/hooks.json` (shown as "Won't run" with a warning) and the `genai.mcpserver.aproach` server (needs manual review).
- The `coordinator` agent is visible and selectable in the agent picker (confirmed).
- Disabled plugins still list their agents, greyed out, under Agents.
- Extensions are disabled by default in this window until they declare support for it.

## VS Code, classic chat (agent mode)

Checked in a recording and a live chat (2026-12-04). The Customizations page opened from the classic chat shows the same data as the Agents window:

- **Tools**: `cairn` is listed with source `~/.copilot/mcp-config.json` and is enabled.
- **Agents**: 45 (Cairn's from `~/.copilot/agents` plus the disabled plugin's).
- **Instructions**: only the user's `copilot-instructions.md` is listed.
- **Migrations**: the same 2 items as the Agents window (see above); the stale `Code/User/mcp.json` entry is what caused one of them.

Live chat result: with `coordinator` selected, the skill `cairn` was read, but the model reported `brain_context` and `brain_search` unavailable. VS Code logs showed the `cairn` server running; the cause was the agent `tools:` allowlist without `cairn/*`. Fixed by adding `cairn/*` to agents that use the brain. To confirm after reinstalling: start a **new** chat and ask "search my brain for portable harness".

## Kiro

Checked in a live session (2026-12-04).

- `steering/cairn.md` and the skill `cairn` load automatically.
- The agent selector lists only built-in agents plus custom agents from `~/.kiro/agents`, so Cairn installs one `cairn-<role>.json` per enabled role (shown under GLOBAL). Prefer `cairn-coordinator` for normal work; selecting a specialist directly is supported.
- Every role is its own Kiro custom agent, `~/.kiro/agents/cairn-<role>.json`, with its own prompt, `tools` and `model` (Kiro IDE 0.9+ and the CLI run custom agents as sub-agents; [custom agents](https://kiro.dev/docs/custom-agents/configuration-reference/), [sub-agents](https://kiro.dev/docs/custom-agents/subagents/), checked 2026-12-11). Before, the specialists were manual steering files the coordinator applied itself, so they had no model of their own and the Setup screen counted one agent.
  - Only the coordinator may start sub-agents: its `tools` lists one `subagent/cairn-<role>` entry per enabled specialist, including a specialist hidden from recommendation text with `roster: false` (no `*` or `@builtin`, which would let it start any agent), with a `subagent` allow rule so a dispatch does not prompt. Every other agent has a `subagent` deny rule; in Kiro a deny wins over any other scope.
  - Capabilities map to Kiro selectors: `read` and `search` → `read`, `edit`, `edit-docs` and `edit-brain` → `write`, `run` and `cairn` → `shell`, `web` → `web`, `mcp:<server>` → `@<server>` (with `includeMcpJson: true`), `all` → `*`.
  - `model` must be one of the ids Kiro's model service returns (`/model` in a chat). Kiro does not fall back when the model is unavailable: the first prompt fails. Declare the models Kiro offers (`cairn team model set-available kiro ...` or the Team screen) so Cairn renders the first model of the tier that is offered.
  - Kiro has no setting that keeps a custom agent out of the agent picker while it stays callable as a sub-agent (Copilot has `user-invocable: false`), so the picker lists every `cairn-*` agent. Each specialist carries a `welcomeMessage` that says to pick `cairn-coordinator` instead.
  - The role steering files `steering/cairn-<role>.md` of earlier versions are removed by the next `cairn install --apply`.
  - A role hidden from the team list with `"roster": false` stays dispatchable: it gets its own `subagent/cairn-<role>` entry too (and its `Agent(...)` entry on Claude Code).
  - Agents of packs added with `cairn pack add` (contribution or org layer) render and are dispatchable like shipped roles; the adapters read added packs from the home they render for, even when the caller did not set it.
  - Kiro custom agents load neither steering nor skills on their own ([steering](https://kiro.dev/docs/steering/), [skills](https://kiro.dev/docs/skills/), checked 2026-12-11), so every Cairn agent lists `file://~/.kiro/steering/cairn.md` and `skill://~/.kiro/skills/*/SKILL.md` and `skill://.kiro/skills/*/SKILL.md` in `resources` (the user's own skills too, as Kiro's default agent sees them). Kiro documents home expansion for `skill://`; for `file://~` it is **unverified**.
  - The hook file `~/.kiro/hooks/cairn.json` is a V3 standalone hook document (`{"version": "v1", "hooks": [...]}`, triggers `SessionStart` and `SessionEnd`; [hooks](https://kiro.dev/docs/hooks/), [V3 migration](https://kiro.dev/docs/cli/v3/hooks-migration/)). Earlier renders wrote `"version": 1` and the CLI 2.x trigger name `agentSpawn`, which Kiro V3 does not read. Global hooks in `~/.kiro/hooks/` are documented for CLI V3; IDE support is **unverified**.
  - `cairn check` renders the install for Kiro and runs the Kiro conformance rules (see [CHECKS.md](CHECKS.md)).
- Kiro validates MCP results strictly: `structuredContent` must be an object. A bare array was rejected ("expected record, received array"); lists are now sent as `{ results: [...] }`. After this fix `brain_search` works in Kiro.
- Usage tokens are not reported by Kiro (the usage ledger shows zero).

## Codex

Tried with Codex CLI 0.180.0 on Linux, on a stand-in model (`cairn portability check codex`, 2026-12-23). The Codex app, the IDE extension, Windows and macOS are **unverified**.

- **Profile, not `config.toml`.** Codex rewrites `~/.codex/config.toml` (a trusted folder, `codex mcp add`) and puts new tables before the comment that ends the file. A Cairn block at its end would swallow them, and the next install would delete them. So the brain server, the hook and the coordinator live in `~/.codex/cairn.config.toml`, which `codex --profile cairn` layers over your settings.
- **Hooks need your trust.** Codex runs a hook only after `/hooks`. Before, it is skipped. Two are installed: the summary at the start, and the check of a brain note after `apply_patch` (its text is added next to the result of the edit, seen). An edit made with a shell command is not checked.
- **Sub-agents.** Codex tells its model to start one only when asked, so the coordinator's note says the user asks. A started agent has no tool to start another (seen). An agent file cannot limit tools: a read-only role was offered the shell and all brain tools (seen).
- **Skills kept for you.** Codex ignores `disable-model-invocation`: it offered those skills to the model (seen). Cairn writes `agents/openai.yaml` with `allow_implicit_invocation: false` next to them, after which they were no longer offered (seen).

## Copilot CLI, seen in a real run

Copilot CLI 1.0.129 on Linux, on a stand-in model (`cairn portability check copilot`, 2026-12-23).

- **Specialists had no rules.** An agent started with `task` does not receive `copilot-instructions.md`. With `include-custom-instructions: true` in its file it does. Cairn writes that key for every specialist since 1.2.0.
- The `task` tool also offers Copilot's own agents and the coordinator itself; no setting limits the list.
- `~/.copilot/hooks/cairn.json` runs at the start of a session and after `create`, `edit` and `apply_patch`; the `additionalContext` of both hooks reaches the model.
- The MCP server works without the `tools` field the reference calls required.

## What Cairn assumes about each tool, and since when

Every adapter has a dated record of what it relies on: `adapters/<tool>/capabilities.json` for `copilot`, `vscode`, `kiro`, `claude-code` and `codex`. Each lists where the tool reads agent files and in which format, the front matter keys or agent fields Cairn writes, what the `tools` field means and which values are used, where the MCP config lives and which server fields it takes, hooks, how a sub-agent is started and the `model` field, with the official documentation pages it was checked against, the check date and a review period (90 days). Each fact carries a confidence: `high` when the cited page states it, `medium` when it comes from a neighbouring page or an earlier check, `low` when it was not found (for example Kiro's `@builtin/todo_list` tool name).

A conformance test per adapter (`test/adapter-capabilities.test.mjs`, `test/claude-code-adapter.test.mjs` for Claude Code and `test/codex-adapter.test.mjs` for Codex) renders every shipped pack with every model tier mapped and fails when a rendered key, tool value, file location, MCP field, hook trigger or steering key is not declared in the record, so a rename in a tool or a new key in an adapter is caught before release. A field the documentation marks required but Cairn does not write must be listed under `knownGaps` with the reason, or the test fails: today Copilot CLI's per-server `tools` field (`["*"]`), which Cairn leaves out of `~/.copilot/mcp-config.json`.

VS Code renders nothing of its own: its record checks the Copilot output in `~/.copilot` against what VS Code documents for its Copilot harness.

## Troubleshooting quick list

| Symptom | Cause | Fix |
|---|---|---|
| Skill opens with "no longer exists" | `SKILL.md` `name:` differs from the folder name | Update to 0.4.1 or later and run `cairn install --apply` |
| "N customizations need an update" banner in VS Code | Old-format files in `Code/User/prompts` | Update to 0.4.1 or later and run `cairn install --apply` |
| `cairn` MCP server greyed out | Disabled globally in the tool | Switch its toggle on |
| Only `coordinator` is selectable | Intended; other roles are sub-agents | Select `coordinator` |
| VS Code chat says the `cairn` tools (`brain_search`...) are not available, though the server is running | The agent's `tools:` list is an allowlist and had no MCP entry | Update to 0.4.2 or later (agents get `cairn/*`) and run `cairn install --apply`, then start a new chat |
| Two agents with the same name | `agent-dev-team` plugin enabled | Disable the plugin |
| A Jira or Confluence request is improvised (scripts, legacy `brain` commands) instead of dispatched | The coordinator could not see `jira-expert`/`confluence-expert` (their organisation pack disabled) or the gateway was missing from its allowlist | `cairn pack enable <org-pack>`, `cairn install --apply`, then `cairn doctor` and add `jira-gateway` where it reports `mcp-missing` |
| `cairn doctor` warns `brain-on-path` | The `brain` command on PATH is the legacy `brain-cli` | Agents use the brain MCP tools or `cairn brain <command>`; keep the legacy CLI only for what Cairn does not have yet |
