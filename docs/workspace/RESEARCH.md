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
