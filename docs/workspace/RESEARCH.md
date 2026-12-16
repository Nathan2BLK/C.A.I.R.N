# Workspace research: driving the tools' CLIs from Cairn

Status: research done 2026-12-15. Feeds [Requirements](REQUIREMENTS.md) and [Design](DESIGN.md).
Every fact below names its source and the date it was read. "Verify" marks what must still be checked on a real PC.

## 1. Research plan

The question: can the Cairn app give one calm place where a person starts, follows, steers and reviews
agent sessions of the AI tools they already pay for (Claude Code, GitHub Copilot, Kiro, Codex), driving
each tool's own CLI, without replacing the tools and without ever making the in-app use mandatory?

| # | Question | How it was answered |
|---|---|---|
| Q1 | What does each tool offer today (Dec 2026) for agent work, and where is it strong or weak? | Official docs and changelogs, product posts, one or two independent reviews per tool (§3) |
| Q2 | How can a program drive each CLI: which process, which protocol, which events, which approvals? | CLI references and protocol specs (§4) |
| Q3 | Is there one protocol that covers most tools? | Agent Client Protocol spec and agent list (§4.1) |
| Q4 | What do the best "control room" apps (Copilot app, Claude Code agent view, Kiro CLI monitor, Kiro Crew) show, and what do people miss in them? | Product docs and reviews (§5) |
| Q5 | What does this mean for Cairn's principles (local, zero dependencies, preview first, no tool first, optional)? | Cairn's PRODUCT.md, DESIGN.md and decisions (§6) |
| Q6 | What can go wrong (security, Windows, cost, versions)? | Tool docs, Cairn's own Windows gotchas (§7) |

Out of scope for this study: cloud sessions run by the vendors, mobile, sharing sessions with other people.

## 2. Summary

1. **Every tool now has a machine interface on its own CLI**, so Cairn needs no vendor SDK and no extra package:
   - Claude Code: `claude -p --input-format stream-json --output-format stream-json` (newline JSON both ways, permission questions and interrupts as `control_request` lines).
   - GitHub Copilot CLI: `copilot --acp --stdio` (Agent Client Protocol, public preview since 2026-01-28).
   - Kiro CLI: `kiro-cli acp` (Agent Client Protocol; V3 harness is the default since Kiro CLI 3.0, Nov 2026).
   - Codex CLI: `codex app-server` (its own JSON-RPC over stdio), or ACP through the `codex-acp` adapter.
2. **The Agent Client Protocol (ACP) is the common ground**: JSON-RPC 2.0 over stdio, `initialize`, `session/new`,
   `session/prompt`, streamed `session/update` (message chunks, thoughts, tool calls, plans), and
   `session/request_permission` for approvals. Copilot and Kiro speak it natively; about fifty agents are listed.
   Claude Code speaks it only through an adapter built on its SDK, so Cairn drives Claude Code natively instead.
3. **The vendors' own desktop apps each lock you to one tool.** The Copilot app is the most complete control room
   (parallel sessions in worktrees, plan and autopilot modes, review and merge in the app) but only for Copilot and
   GitHub. Claude Code's agent view is terminal only. Kiro CLI has an agent monitor (Ctrl+G) inside its terminal UI;
   Kiro Crew is an always-on gateway with its own runtime. **Nobody shows several vendors side by side**, nobody
   connects the sessions to a shared brain and team, and nobody measures quality across tools.
4. **Cairn's place**: one optional workspace in the app that runs the tools the person has, with Cairn's team
   (coordinator and roles), brain and usage ledger already wired in by the adapters, shows what each agent does and
   whom it hands work to, asks before anything is approved, and records the session for Usage and Quality.

## 3. The tools, December 2026

### 3.1 Claude Code (Anthropic)

Surfaces: terminal CLI, VS Code and JetBrains extensions, Claude Desktop (Code tab), web and mobile (cloud sessions, Remote Control).

Recent capabilities (changelog v2.1.337 to v2.1.347, 4 to 14 Dec 2026; [gradually.ai changelog mirror](https://www.gradually.ai/en/changelogs/claude-code/), [official changelog](https://code.claude.com/docs/en/changelog)):
- Agent view (`claude agents`, research preview): background sessions grouped as Pinned, Ready for review, Needs input, Working, Completed; `claude --bg`, peek panel, attach, `/fork`; a supervisor keeps sessions alive; `claude agents --json` (fields `id`, `state`, `status`, `waitingFor`, `sessionId`, `name`) ([agent view](https://code.claude.com/docs/en/agent-view.md), read 2026-12-15).
- Background skills, workflows with resume, agent teams (teammates in tmux or iTerm2 panes), worktrees (`--worktree`), Remote Control from claude.ai, `/desktop` hand-off.
- Hooks receive the model and context window size; plugins install in one command.

Programmatic interface ([headless](https://code.claude.com/docs/en/headless.md), [CLI reference](https://code.claude.com/docs/en/cli-reference.md), read 2026-12-15):
- `claude -p` with `--output-format stream-json --verbose`, `--include-partial-messages` (token deltas), `--input-format stream-json` (prompts as JSON lines, several turns in one process), `--replay-user-messages`.
- `system/init` first event: model, tools, MCP servers with status, plugins and `plugin_errors`, `capabilities` (feature detection, e.g. `interrupt_receipt_v1`).
- `result` events carry `total_cost_usd`, usage and `session_id`; `system/api_retry` events; `permission_denied` events.
- Sub-agents: messages carry `parent_tool_use_id` (the Agent tool call that started them); `--forward-subagent-text` adds their text, so the whole delegation tree can be rebuilt.
- Sessions: `--session-id <uuid>`, `--resume <id>`, `--fork-session`, `--name`.
- Permissions: `--permission-mode` (`default`/`manual`, `acceptEdits`, `plan`, `auto`, `dontAsk`, `bypassPermissions`), `--allowedTools`, `--permission-prompts none`; a host answers prompts through `--permission-prompt-tool stdio` (`control_request` with `subtype: "can_use_tool"`, answered by a `control_response` with `behavior: "allow" | "deny"`; the shape used by the official SDKs, see [claude-codes control.rs](https://docs.rs/claude-codes/2.1.142/src/claude_codes/io/control.rs.html)). **Verify** on the PC: this stdio form is what the SDKs use but the public docs describe only the MCP-tool form.
- Interrupt: `control_request` with `subtype: "interrupt"` (SIGINT also ends the turn; SIGTERM leaves it unfinished).
- `--max-budget-usd`, `--max-turns`, `--agent <name>` (Cairn's adapter loads as plugin `cairn`, so `--agent cairn:coordinator` starts as the coordinator), `--agents` JSON, `--append-system-prompt`.
- Warning from the docs: without `--bare`, `-p` runs the hooks and MCP servers of a folder that was never trusted. Cairn must not start a session in a folder the person did not choose.

Strengths: best-documented machine interface; rich events (cost, sub-agent tree, retries, plugin errors); strong agent features (sub-agents, teams, worktrees, background, hooks); Cairn's adapter already installed.
Weaknesses: agent view is terminal only and research preview; Desktop app shows one tool; per-session quota is the subscription's; stdio permission protocol is SDK-internal (could change); Windows needs absolute launchers (Cairn gotcha, PR #27).

### 3.2 GitHub Copilot: CLI and the Copilot app

Copilot app ([GitHub Docs](https://docs.github.com/en/copilot/concepts/copilot-surfaces/github-copilot-app), [launch post 2026-06-02](https://blog.github.com/news-insights/product-news/github-copilot-app-the-agent-native-desktop-experience/), [GA review 2026-07](https://baeseokjae.github.io/posts/github-copilot-app-ga-review-2026/)):
- Built on Copilot CLI; Windows (also inside WSL 2), macOS, Linux; all Copilot plans.
- Sessions grouped by repository, started from a prompt or an issue; modes **Interactive**, **Plan** (you approve the plan), **Autopilot**.
- **Parallel sessions, each in its own git worktree and branch**; local sandbox (file, command, network limits) or cloud sandbox; cloud sessions followed from GitHub Mobile.
- **My Work** home (sessions, issues, PRs, CI, reviews, automations), **Projects** (goal over several repos), **Automations** (scheduled agent tasks), **Canvases** (plan, diff, terminal, browser, deployment views shared by agent and person), **Agent Merge** (works CI and reviewers until merge), `/chronicle` (insights and cost tips from past sessions), BYOK models, browser and computer use.
- Strengths (review): worktree isolation, GitHub integration (issues, PRs, CI, merge queue), canvases for visual work, enterprise policies, open-source client.
- Weaknesses (review): little value outside GitHub; Agent Merge weak on complex PRs; canvases rough outside front-end; stale worktrees fill the disk; no offline mode; another pricing layer.

Copilot CLI machine interfaces:
- `copilot -p "<prompt>"` with `--output-format json` (JSONL), `--allow-tool`, `--deny-tool`, `--allow-all-tools`, `--model`, `--agent`, `--add-dir`, `--no-ask-user`, `--share` ([programmatic reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference), read 2026-12-15). The JSONL event types are not documented (Cairn already noted this in `verify --live`).
- `copilot --acp` (stdio default, or `--port` for TCP on 127.0.0.1): `initialize`, `session/new` (cwd, MCP servers), `session/prompt`, `session/update`, `available_commands_update`; settings fixed at start: `--available-tools`, `--excluded-tools`, `--effort`. Terminal-only slash commands are sent to the model as text. **Public preview** ([ACP server reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server), [changelog 2026-01-28](https://github.blog/changelog/2026-01-28-acp-support-in-copilot-cli-is-now-in-public-preview/)).
- Verify: whether `session/request_permission` is sent for every write and shell call, and whether `session/load` resumes a session.

### 3.3 Kiro: CLI, Kiro Pro plans, Kiro Crew

Kiro CLI (changelog via [havoptic](https://www.havoptic.com/whats-new/kiro), read 2026-12-15; [CLI 2.0 post](https://kiro.dev/blog/cli-2-0/)):
- 2.0 (Apr 2026): headless mode for CI with API keys, native Windows, parallel sub-agents with an **agent monitor (Ctrl+G)** showing each sub-agent's trace and status, live task list.
- 3.0 (Nov 2026): V3 harness by default, one `kiro-cli` binary; cloud sessions resumable from `/sessions`, opt-in Memory, "Approve for me", `/sandbox`, `/autonomous`, Workflows.
- 3.4 hooks can rewrite tool input or answer permission prompts; 3.6 SubagentStop hook; 3.7 skills from `.agents/skills` and from MCP servers; 3.8 memories sync; 3.8.1 Kiro reviewer (preview); 3.9 sub-agents and long shell commands run as background jobs; 3.10.2 `kiro-cli crew` installer; 3.10.3 consecutive sub-agent calls run in parallel, recursive deletes of root or home refused.

ACP ([Kiro ACP docs](https://kiro.dev/docs/cli/acp/), read 2026-12-15):
- `kiro-cli acp` (JSON-RPC 2.0 over stdio); `--agent-engine=v3` (default on 3.x); `--workspace-trust=untrusted` skips workspace hooks, agents and MCP servers.
- Methods: `initialize`, `session/new`, `session/load` (`loadSession: true`), `session/prompt`, `session/cancel`, `session/set_mode`, `session/set_config_option` (V3; model). Images in prompts.
- Updates: agent message chunks, tool calls and tool call updates. V3 ends a turn with the `session/prompt` response.
- On `session/new`, `_meta.kiro.modeId` and `_meta.kiro.modelId` pick the agent and model. Kiro extensions are negotiated in `agentCapabilities._meta.kiro.extensionMethods`.
- Signed-out start: auth-required error; the person runs `kiro-cli login`.

Plans: Free, Pro, Pro+, Pro Max ($100/month, [post](https://kiro.dev/blog/kiro-pro-max/)), Power; credits per plan, overage per credit, add-on credits valid 12 months ([billing docs](https://kiro.dev/docs/billing/)). Cairn keeps showing Kiro usage in Kiro's own unit and never converts it.

Kiro Crew ([docs](https://kiro.dev/docs/crew/), read 2026-12-15): open-source, always-on personal agent with its own gateway (`localhost:5476`), chat tabs, task runner with checkpoints, scheduled jobs, lessons, sub-agents, heartbeats, channels (Slack, Teams, Telegram…). Its own runtime and config (`~/.kiro/crew/config.json`), already studied by Cairn (dev brain: Research/Kiro Crew study).

Strengths: ACP native with session load; strong sub-agent model with a monitor; hooks that can answer permissions; Windows native.
Weaknesses: extension methods differ between harness versions (v2 vs V3); `--agent` flag only on v2 (V3 uses `_meta`); Crew is a separate runtime, not a client of the CLI sessions; credits opaque per action.

### 3.4 Codex CLI (OpenAI)

- `codex app-server` ([App Server docs](https://learn.chatgpt.com/docs/app-server), read 2026-12-15): JSON-RPC 2.0 without the `jsonrpc` field, newline JSON over stdio (WebSocket and Unix socket experimental). `initialize` then `initialized`; `thread/start|resume|fork|read|list`, `turn/start` (model, cwd, sandbox per turn), `turn/steer` (add input to a running turn), `turn/interrupt`; notifications `turn/completed`, `item/started`, `item/completed`, `item/agentMessage/delta`, command output deltas; server requests for approvals (`item/permissions/requestApproval`, elicitation). TypeScript and JSON schemas can be generated from the installed version (`generate-json-schema`).
- ACP through the `codex-acp` adapter (listed by Zed).
- Strengths: the richest steering (`turn/steer`, fork, revert, review); schemas generated per version.
- Weaknesses: a third protocol; many methods behind `experimentalApi`; Nate does not use it today, so it comes after the three others.

### 3.5 The Agent Client Protocol

- Spec: [agentclientprotocol.com](https://agentclientprotocol.com). v1 is what Copilot and Kiro ship; **v2 is in preview** ([migration](https://agentclientprotocol.com/protocol/v2/migration.md)): prompt responses only acknowledge, `state_update` ends turns, `tool_call` folded into `tool_call_update`, `plan_update`, `session/load` replaced by `session/resume`, modes replaced by config options. The version is negotiated in `initialize` (`protocolVersion`).
- `usage_update` (context used and size, optional cumulative cost) is completed as an RFD since 2026-06-05 ([session usage RFD](https://agentclientprotocol.com/rfds/session-usage.md)).
- Agents on ACP ([zed.dev/acp](https://zed.dev/acp), read 2026-12-15): Claude Agent (adapter), Codex CLI (adapter), GitHub Copilot, Kiro CLI, Gemini CLI, Cursor, Devin, Goose, OpenCode, Qwen Code and about forty more. Generic clients exist ([acp-ui](https://github.com/formulahendry/acp-ui), [vscode-acp](https://github.com/formulahendry/vscode-acp)).

Consequence for Cairn: one ACP v1 client (with tolerance for v2 shapes) covers Copilot, Kiro and any other ACP agent; a native Claude Code driver covers Claude Code without the adapter's SDK dependency; a Codex app-server driver can come later.

## 4. Comparison

| | Claude Code | Copilot (CLI + app) | Kiro (CLI) | Codex |
|---|---|---|---|---|
| Machine interface | stream-json duplex (native) | ACP (preview), JSONL `-p` | ACP (native, load) | app-server JSON-RPC; ACP via adapter |
| Streaming text | yes (token deltas) | yes | yes | yes |
| Tool calls visible | yes, with input and result | yes (ACP tool calls) | yes | yes (items) |
| Sub-agent tree | yes (`parent_tool_use_id`) | not documented over ACP | partly (`_session/terminate`) | n/a |
| Approvals to a host | yes (stdio control or MCP tool) | ACP `request_permission` (verify) | ACP (verify), hooks can answer | yes (server requests) |
| Interrupt | yes | `session/cancel` | `session/cancel` | `turn/interrupt` |
| Resume | `--resume` | verify | `session/load` | `thread/resume` |
| Cost in the stream | USD estimate + tokens | no | no | token counts |
| Pick agent / mode | `--agent`, `--permission-mode` | `--agent` (CLI), slash commands | `_meta.kiro.modeId`, `session/set_mode` | per turn |
| Parallel sessions | worktrees, background | worktrees (app) | sub-agents in parallel | threads |
| Desktop control room | agent view (terminal) | Copilot app (full) | monitor in TUI; Crew gateway | Codex app |

## 5. What the best control rooms teach

Keep (seen working):
- One list of sessions sorted by **what needs me** first (Claude Code agent view: Needs input, Ready for review, Working, Completed; Copilot app: My Work).
- **Peek without attaching**: the latest output or the pending question in one panel.
- **Isolation by worktree** for parallel edits, created and cleaned by the app.
- **Plan before act**: a plan mode where the person approves first (Copilot Plan, Claude Code `plan`).
- **The agent monitor**: per sub-agent trace and status (Kiro Ctrl+G).
- **Cost tips from history** (`/chronicle cost tips`).

Missing everywhere (Cairn's chance):
- Several vendors side by side, each with its own unit, none first.
- The same team (coordinator and roles) and the same brain in every tool, set up by Cairn's adapters.
- A visible **delegation trace**: who handed what to whom, with the brief and the result (done with the "agents work" view of the Team screen).
- Sessions feeding a local, vendor-neutral usage ledger and quality evaluations (replay) without extra credits.
- Calm UI: approvals raised only when they need the person, never a wall of logs.

## 6. Fit with Cairn's principles

| Principle | Consequence |
|---|---|
| Local only, no outbound calls from Cairn | Cairn starts the vendor CLI on this computer; only the CLI talks to its vendor. No Cairn server, no telemetry. |
| Zero npm dependencies | Protocols implemented in plain Node (newline JSON, JSON-RPC); no SDKs, no adapters. |
| Preview before every change | Starting a session shows the exact command, folder, tool, mode, permission level and isolation; every tool approval is the person's click. |
| No tool comes first | Tools listed by name; the last one used is remembered, not ranked. |
| Optional | Off until the person opens the screen and starts a session; the tools keep working on their own. Ignored tools never appear. |
| Same truth as the CLI | Every session shows the CLI command it runs and can be continued in the tool itself (`claude --resume <id>`, Kiro `/sessions`). |

## 7. Risks

- **Protocol drift** (Copilot ACP preview, Kiro v2/V3, Claude stdio control): drivers read capabilities at start, ignore unknown events, and record what was seen; a dated `capabilities.json` per driver like the adapters'.
- **Untrusted folders**: `claude -p` runs a folder's hooks and MCP servers without a trust prompt. Cairn starts sessions only in folders the person picked, shows that warning, and offers Kiro's `--workspace-trust=untrusted`.
- **Windows launch**: `.cmd` shims cannot be spawned without a shell since Node's 2024 fix; Cairn resolves the shim to its script or uses the `.exe`.
- **Runaway cost**: a session runs until the person stops it; Claude Code gets `--max-budget-usd` when set; every session shows its cost or tokens live in the tool's unit.
- **Secrets in transcripts**: the session log stays in `~/.cairn/workspace/`, secret-like values masked before writing, never sent anywhere.
- **Two places editing one folder**: a session in the same checkout as the person's editor. Worktree isolation is offered for code-changing work.

## Sources

- Claude Code: [headless](https://code.claude.com/docs/en/headless.md), [CLI reference](https://code.claude.com/docs/en/cli-reference.md), [agent view](https://code.claude.com/docs/en/agent-view.md), [changelog](https://code.claude.com/docs/en/changelog), [changelog mirror Dec 2026](https://www.gradually.ai/en/changelogs/claude-code/), [stdio control shapes](https://docs.rs/claude-codes/2.1.142/src/claude_codes/io/control.rs.html)
- GitHub Copilot: [Copilot app docs](https://docs.github.com/en/copilot/concepts/copilot-surfaces/github-copilot-app), [launch post](https://blog.github.com/news-insights/product-news/github-copilot-app-the-agent-native-desktop-experience/), [GA review](https://baeseokjae.github.io/posts/github-copilot-app-ga-review-2026/), [ACP server](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server), [ACP preview changelog](https://github.blog/changelog/2026-01-28-acp-support-in-copilot-cli-is-now-in-public-preview/), [programmatic reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference)
- Kiro: [ACP](https://kiro.dev/docs/cli/acp/), [CLI 2.0](https://kiro.dev/blog/cli-2-0/), [changelog 3.x](https://www.havoptic.com/whats-new/kiro), [Crew](https://kiro.dev/docs/crew/), [billing](https://kiro.dev/docs/billing/), [Pro Max](https://kiro.dev/blog/kiro-pro-max/)
- Codex: [App Server](https://learn.chatgpt.com/docs/app-server)
- ACP: [agents](https://zed.dev/acp), [v2 migration](https://agentclientprotocol.com/protocol/v2/migration.md), [session usage RFD](https://agentclientprotocol.com/rfds/session-usage.md)

## Workspace v2

Research of 2026-12-16 for the rebuilt Workspace screen and the coach's chat in Team › Create (design in [DESIGN.md](DESIGN.md#5-screen)). Web research only; each claim carries its source. **[V]** = read on the vendor's own page or repository, **[S]** = secondary source, **[?]** = not verified. Model names are quoted as the vendors write them.

### What the agent workspaces have in common

**The expected baseline in late 2026 (15 converged patterns)**

1. **Chat first, folder optional.** A no-folder chat is one click: VS Code "Quick chat / No Workspace", Codex "New chat", T3 Code "Start without a project". The folder is a chip you can set or change, not a gate.
2. **One composer row of chips** under the text: target (folder/branch/worktree), agent or harness, model, effort, permission mode, attach. (Claude Desktop, VS Code, T3 Code, Kiro, Zed.)
3. **Model picker with search, favorites/recents and grouping**; effort lives inside or right beside it; a Fast/speed toggle next to it. (Copilot CLI, Conductor, opencode, T3 Code, Claude Desktop, ACP categories.)
4. **Permission mode as a named selector** with 3 to 5 levels, cycled by a key. Names converge on Manual/Supervised, Accept edits, Plan, Auto, Full access/Bypass.
5. **Tool calls collapsed into group summaries by default** ("Ran 2 commands", "Called slack 3 times"), expandable individually.
6. **A user-chosen detail level**, usually 3 steps (Claude: Normal / Thinking / Verbose; VS Code: compact / verbose / conversation; T3 Code: show all / hide successful / hide all / Zen), plus a key to expand everything (Ctrl+O / Ctrl+E) and one for thinking (Ctrl+T).
7. **Queue while running, steer as the alternative**, with a setting for the default and editable queued items. (Codex "Follow-up behavior", VS Code `chat.requestQueuing.defaultAction`, Zed, Claude Code, Copilot CLI, Devin Desktop, Conductor.)
8. **Session list grouped by workspace/project with status** (working, needs input, idle/done), pin and archive ("Done").
9. **Right side panel with tabs**: Changes/diff, Files, Terminal, Browser/preview, Plan, Tasks/subagents; hidden until needed.
10. **Diff review with scope switch** (last turn / uncommitted / branch) and inline comments sent back to the agent.
11. **Plan and task list as first-class objects** (panel or pinned checklist), not just transcript text. ACP stabilized plan operations 2026-11-20.
12. **Subagents visible as children** (cards, activity pill, tasks pane); ACP stabilized subagent sessions 2026-11-20.
13. **Context meter** with a breakdown and a Compact action; usage/credits near the model.
14. **Command palette and a shortcut cheat sheet** (`?` or Cmd+/), rebindable keys.
15. **Parallel sessions on screen**: split view, grid or tiles.

**Differentiating ideas worth stealing (8)**

1. **Editable composer toolbelt** (Warp): the user reorders and hides the chips.
2. **Loadouts** (Conductor): 3 to 5 favorite model+effort presets on number keys, shareable.
3. **Custom session groups with icon and color** (VS Code) / user sections (Conductor) / snooze and settle (T3 Code).
4. **Theme you can tune and share** (Codex): accent, background, foreground, fonts, contrast, import/copy as text.
5. **Layout presets shown as preview cards** (opencode) and panes you drag, pop out and minimize (Claude Desktop).
6. **Side chat that does not disturb the running agent** (`/btw`, Claude Desktop and opencode).
7. **Auto model with a stated reason** and tiers efficiency/balance/intelligence (Copilot CLI). Fits an owner who wants automatic, cheap model choice.
8. **Best-of-N** (Cursor): same prompt to several tools/models side by side. Cairn already drives several CLIs, so this is cheap to offer.

---

### Model selection facts

#### B1. Agent Client Protocol [V]
Source: github.com/agentclientprotocol/agent-client-protocol, `docs/protocol/v1/session-config-options.mdx`, `docs/updates.mdx`, `CHANGELOG.md` (latest release 1.26.0, 2026-12-16).

- **`session/set_model` and the `models` / `availableModels` / `currentModelId` state are gone.** They were only ever unstable; changelog 0.13.5 (2026-06-01): "Remove unstable session model API (#1325)". Do not build on them, except as a fallback for old agents (Kiro v2 still documents `session/set_model`).
- **Session Config Options are the stable mechanism** (stabilized 2026-02-04). `session/new` (and load/resume) may return:

```json
"configOptions": [
  { "id": "model", "name": "Model", "category": "model", "type": "select",
    "currentValue": "model-1",
    "options": [ { "value": "model-1", "name": "Model 1", "description": "The fastest model" } ] }
]
```
  - Fields: `id`, `name`, `type` (required), `currentValue` (string or boolean), optional `description`, `category`, and `options` for `select`.
  - `options` is either a flat list or a list of groups `{ "group": "recommended", "name": "Recommended", "options": [...] }` (never mixed).
  - Categories: `mode`, `model`, `model_config` (stable 2026-06-24, e.g. context size), `speed` (stable 2026-11-26, fast mode), `thought_level`. Categories are UX hints only; unknown ones must be tolerated; names starting with `_` are custom.
  - `type: "boolean"` exists (stable 2026-07-06) but only if the client advertises `clientCapabilities.session.configOptions.boolean: {}`.
  - Array order is the agent's priority; clients should keep it.
- **Change a value**: `session/set_config_option` with `{ "sessionId", "configId", "value" }` (add `"type": "boolean"` for booleans). The response is the **complete** `configOptions` list, because one change can alter others (model changes the effort list). Allowed at any time, also mid-turn.
- **Agent-side change**: `session/update` with `sessionUpdate: "config_option_update"` and the full list.
- **Before a session exists** (stabilized 2026-12-15, one day before this research): `session/options` with `{ "cwd", "additionalDirectories"?, "sessionId"? }` returns the `configOptions` a session would start with; capability `agentCapabilities.sessionCapabilities.options`. Initial choices go in `configOptions: [{ "configId": "model", "value": "model-2" }]` on `session/new` / `load` / `resume`, applied in order. Do not poll it: some agents spawn a process per call.
- Modes: `configOptions` supersedes `modes` / `session/set_mode`; agents send both during the transition; clients that support config options should ignore `modes`.
- `cwd` on `session/new` **must be an absolute path**; there is no "no cwd" in ACP. `additionalDirectories` is stable.
- Also stable and useful for the UI: `usage_update` / session usage, plan operations and subagent sessions (2026-11-20), elicitation forms (2026-07-22), session notices and compaction entries (2026-10-09), `session/set_title` (2026-12-09), tool call names (2026-09-17). ACP v2 is in Preview (2026-11-20).

#### B2. GitHub Copilot CLI [V]
Sources: github/docs `cli-command-reference.md` and `acp-server.md`; github/copilot-cli `changelog.md`.

- `--model=MODEL` or env `COPILOT_MODEL`; `auto` lets Copilot pick. `/model [--session|--global|--repo|--local] [MODEL|auto TIER]`.
- `--effort=LEVEL` / `--reasoning-effort=LEVEL`: `low | medium | high | xhigh | max`.
- Documented models: `claude-sonnet-5.5` (default), `gpt-5.4`, `gpt-6.2-sol`, `gpt-6.1-sol`, `gpt-6.1-terra`, `gpt-6.2-astra`, `gpt-6-astra`, `gpt-6-luna`, `claude-opus-5.5`, `claude-haiku-5.5`, `claude-haiku-4.5`, `gpt-5.3-codex`, `gemini-3.7-flash`, `gemini-3.8-flash`, `gemini-4-hydrogen`. The list changes often: read it from the agent, do not hard-code.
- **ACP mode (`copilot --acp`, public preview) does expose models through config options.** Changelog: "ACP model info includes usage multiplier and enablement status" (0.0.403, 2026-02-04); "ACP clients can configure reasoning effort via session config options" (0.0.421, 2026-03-03); "ACP model config options now include description and metadata for clients using the configOptions API" (1.0.37, 2026-04-27); "toggle allow-all permission mode via session configuration" (1.0.39, 2026-04-28); "list and switch custom agents via the agent config option" (1.0.40, 2026-05-01); "receive updated config options when the active model is changed" (1.0.48, 2026-05-14); context size choice (1.0.116, 2026-11-25); token usage in prompt results and `usage_update` (1.0.78, 2026-08-03); follow-up messages during an active turn (1.0.125, 2026-12-11).
- The ACP reference page itself is narrower: it says `session/new` carries only cwd and MCP servers and that `--effort`, `--available-tools`, `--excluded-tools` are fixed at server start. The exact option ids (`model`, `agent`, `allow_all`…) are not documented; **read them at runtime** [?]. Whether Copilot answers `session/options` yet: not found [?].
- `--agent` is honored in ACP mode. Slash commands arrive via `available_commands_update`; picker commands (`/diff`, `/resume`, `/theme`, `/settings`, `/login`, `/help`, `/tasks`, `/undo`) do not work over ACP.

#### B3. Kiro CLI [V]
Sources: https://kiro.dev/docs/cli/acp/ and https://kiro.dev/docs/cli/v3/acp-migration/ (page updated 2026-12-16).

- Two engines behind `kiro-cli acp`: `--agent-engine=v2|v3`. Both negotiate ACP protocol version 1, so the version does not tell them apart.
- **v2**: `--agent`, `--model`, `--effort`, `--trust-all-tools` flags; `session/set_model`; `_kiro.dev/*` extension methods (`commands/execute`, `commands/options`, `commands/available`, `metadata`, …).
- **v3**: those flags are **rejected**. Model = `session/set_config_option` with `configId: "model"`; effort = `configId: "effortLevel"`. Initial values on `session/new` / `load` via `_meta.kiro` (`modelId`, `modeId`, `effortLevel`). Agents are modes (`session/set_mode` or a `mode` config option). Context usage arrives as `session_info_update`. Optional methods are listed in `agentCapabilities._meta.kiro.extensionMethods`. `--workspace-trust=trusted|untrusted` (CLI 3.9.0+).
- `kiro-cli chat --list-models`: not found on the pages I could read [?]. Credit multipliers in the picker: not found [?].

#### B4. Claude Code [V]
Sources: https://code.claude.com/docs/en/model-config and /cli-reference (fetched 2026-12-16); github.com/anthropics/claude-agent-sdk-python (`_internal/query.py`, `types.py`); https://code.claude.com/docs/en/agent-sdk/typescript.

- Aliases: `default`, `best`, `fable`, `sonnet`, `opus`, `haiku`, `sonnet[1m]`, `opus[1m]`, `opusplan` (and `opusplan[1m]`). Set by `/model`, `--model`, `ANTHROPIC_MODEL`, settings `model`.
- Effort: `--effort low|medium|high|xhigh|max` (also `ultracode`); env `CLAUDE_CODE_EFFORT_LEVEL`; settings `effortLevel` (no `max` there). Available levels depend on the model.
- `--permission-mode`: `default` (alias `manual`), `acceptEdits`, `plan`, `auto`, `dontAsk`, `bypassPermissions`.
- **Headless stream-json control requests** (as the official SDK sends them): `initialize`, `interrupt`, `set_permission_mode` (`{"subtype":"set_permission_mode","mode":…}`), `set_model` (`{"subtype":"set_model","model":…}`, null/"default" resets), `get_context_usage`, `mcp_status`, `rewind_files`, `stop_task`, `mcp_reconnect`, `mcp_toggle`.
- **Listing models**: the `initialize` control response contains `models: ModelInfo[]` together with `commands`, `agents`, `account`, `output_style`, `fast_mode_state`, `claude_code_version` (TypeScript type `SDKControlInitializeResponse`). The exact `ModelInfo` fields were beyond what I could read [?]; log one response to see them.
- Mid-session effort: the TypeScript SDK uses `applyFlagSettings({ effortLevel })`; the raw control message name was not confirmed [?]. Safe fallback: pass `--effort` at spawn and respawn with `--resume` to change it.
- Other useful flags: `--include-partial-messages`, `--replay-user-messages`, `--agent`, `--add-dir`, `--fallback-model a,b`, `--max-budget-usd`, `--permission-prompt-tool`, `--session-id`, `--fork-session`, `--name`.

#### B5. Codex / codex-acp [V]
Source: github.com/agentclientprotocol/codex-acp README and `docs/session-options.md` (read 2026-12-16).

- Model, reasoning effort, speed, approval, sandbox mode and permission profiles are all **session config options**, previewable with `session/options`. Example entries: `{"configId": "model", "value": "gpt-5"}`, `{"configId": "reasoning_effort", "value": "high"}`. Speed is a select with id `fast-mode`, category `speed` (Standard / Fast / Ultrafast).
- Modes: `read-only`, `workspace-write`, `agent`, `agent-full-access`, `permission-profile:<id>` (env `INITIAL_AGENT_MODE`). Env `CODEX_CONFIG` merges JSON into the Codex config (`model`, `model_reasoning_effort`).
- Extras: `session/rewind` (edit a user message in place), `_session/steering` (mid-turn input), `_session/read` (history without opening), subagent sessions, account quotas.
- Trust note: for a directory with no recorded trust decision, the adapter **trusts it for the session**, including in read-only mode.

**Conclusion for B**: one generic picker driven by `configOptions` covers Copilot, Kiro v3 and Codex; Claude Code needs its own small adapter (models from `initialize`, `set_model`, `--effort`). Fallbacks for older agents: Kiro v2 `session/set_model`, spawn flags.

---

### Chatting without a project folder

| Product | What it does | Name | Source |
|---|---|---|---|
| VS Code Agents window | Separate **temporary folder** per chat; files not shared between such chats; can be attached to a real folder later ("Set Workspace") | "Quick chat", "No Workspace" | manage-sessions.md, 2026-12-16 [V] |
| Codex desktop | Creates `~/Documents/Codex/<YYYY-MM-DD>/<chat-name>/` automatically | "New chat" (outside a project) | community.openai.com thread, 2026-07-23, support reply 2026-09-08 [S] |
| T3 Code | Explicit entry next to the project choices | "Start without a project" | flaviocopes.com, 2026-12-15 [S] |
| Cowork | Project "Start from scratch" creates an empty project with a new folder | "Start from scratch" | claude.com/docs/cowork/guide/projects, stored 2026-10-30 [V] |
| Claude Desktop Code tab | Folder chosen in the first control; a "No folder" option is implied by a feature request only | "No folder" | [?] |
| Warp | Agent runs in the terminal's current directory | none | [inferred ?] |
| Cursor, Goose, opencode | Not found | | [?] |

Lessons:
- The Codex approach drew a complaint: date folders dumped into Documents with **no setting** for location, structure or opt-out. Users asked for a configurable base directory and a confirmation before the first file is written.
- ACP requires an absolute `cwd`, so "no folder" always means "a folder the app chose".
- Security (Datadog Security Labs, 2026-08-03, https://securitylabs.datadoghq.com/articles/coding-agent-project-trust-code-execution-before-first-prompt/): project config is executable. A `.codex/config.toml` MCP server or a `.claude/settings.json` that sets `PATH` can run code before the first prompt. Never use the home directory as the default cwd: it widens what the agent can read and may pick up stray config. A fresh, empty, app-owned folder is the safe default. VS Code notes a Git worktree "isn't a security boundary".

---

### Interactive "create an agent / skill" UX

- **Dust, Agent Builder + Sidekick** [V] (https://docs.dust.tt/docs/agent-builder-sidekick, undated): the form stays; an assistant sits in the **right panel next to Preview and Insights tabs**. It proposes edits to the instructions **as inline diffs** (green/red) with accept/reject per change and Accept all; tools, skills, knowledge and model come as **one-click suggestion cards**. It never applies changes itself; a manual edit that conflicts removes the pending suggestion. Entry points: blank, template (it asks questions to adapt it), or **"convert a good conversation into an agent"**. It can also review an existing agent using feedback and usage.
- **ChatGPT GPT builder** [V] (https://help.openai.com/en/articles/8554397, undated): **Create** tab (conversation with the builder) and **Configure** tab (name, description, instructions, prompt starters, knowledge, capabilities, actions). The live Preview pane is well known but not described on the page I read [?].
- **Claude Code** [V] (https://code.claude.com/docs/en/sub-agents, fetched 2026-12-16): the wizard was **removed**. Since v2.1.198 `/agents` just tells you to ask Claude or edit the files; on v2.1.197 and earlier it opened a wizard with Running and Library tabs. Current flow: describe the agent in chat, Claude writes the Markdown file, the directory is watched and the agent is live within seconds. A notable signal: the vendor chose conversation + file over a form.
- **skill-creator** [V] (github.com/anthropics/skills, `skills/skill-creator/SKILL.md`): Capture intent -> interview and research -> write SKILL.md -> **test cases run with and without the skill** -> viewer for the user to compare -> read feedback -> iterate -> optimize the description with trigger queries. The test-and-compare loop is the part most builders lack.
- **VS Code** [V] (https://code.visualstudio.com/docs/agent-customization/overview.md, 2026-12-16): a **Customizations editor** with a tab per type (skills, agents, hooks, MCP servers), "+" under **User** or **Workspace**, inline editor with **validation**, Browse page for marketplace installs, "Repair" for broken items, a Migrations list, and an optional Evaluations extension that reports into Problems. Advice on the page: creating a file does not prove the agent uses it; verify with a representative task.
- **Kiro** [V]: hooks via **"Ask Kiro to create a hook"**: describe the goal, Kiro generates the JSON through conversation (https://kiro.dev/docs/hooks/, 2026-12-16). Custom agents are plain Markdown/JSON files; local overrides global with a warning (https://kiro.dev/docs/custom-agents/creating/).
- **Copilot CLI** [V]: `/agent` browses agents; skills via `/skills add <file|URL|dir> [--project]`; a plugins dashboard with Installed / Online tabs. No conversational creator found.
- **n8n AI Workflow Builder** [V] (https://blog.n8n.io/ai-workflow-builder-best-practices, 2026-01-12): describe in under ~400 characters, the builder shows what it is doing at each stage, then **lists what is still missing** (parameters, credentials); run, prompt, refine, repeat.
- **Cursor** (`/create-skill`, `/create-subagent`, `/create-rule`): the commands appear in search results and forum titles, but the docs could not be read [?]. Zapier Agents, Lindy, Relevance AI, Vapi: nothing reliable read [?].

**Converged pattern**
1. Start with one sentence (or a template, or an existing conversation).
2. The AI drafts a **structured** result, not a blob.
3. The draft lands in an editable form the user still owns; AI changes arrive as **reviewable suggestions** (diff, accept/reject).
4. A **try-it panel** sits beside the editor.
5. Advanced fields are folded until needed (Create vs Configure).
6. **Checks as you go**: validation, "what is still missing", name conflicts.
7. Scope is an explicit choice (user vs workspace/project).
8. The artifact is a plain file the user can read and version.

---

### Open points to check in code or by a live test
- Exact `configOptions` ids each installed CLI returns (Copilot, Kiro v3, Codex): log one `session/new` response per tool.
- Whether each tool advertises `sessionCapabilities.options`.
- Shape of `ModelInfo` in Claude Code's `initialize` response; raw control message for changing effort mid-session.
- Which Kiro engine the installed `kiro-cli acp` runs (v2 vs v3), since the flags differ.
