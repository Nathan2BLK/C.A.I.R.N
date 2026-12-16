# Workspace design

Status: version 1, 2026-12-15. Answers [Requirements](REQUIREMENTS.md), built on [Research](RESEARCH.md).

The Workspace lets Cairn start, follow and steer agent sessions of the AI tools already installed (Claude Code,
GitHub Copilot CLI, Kiro CLI, Codex through its ACP adapter) by driving each tool's own CLI. It is optional:
Cairn keeps installing its team into each tool, and every session started here can be continued in the tool.

## 1. Shape

```
 hub UI (Workspace screen)                     cairn workspace run (terminal)
        |  GET/POST /api/workspace/... (token)          |
        v                                               v
 core/hub/workspace-routes.mjs  ----------->  core/workspace/manager.mjs  (sessions, logs, limits)
                                                  |               |
                              drivers/claude-code.mjs        drivers/acp.mjs
                              claude -p stream-json          copilot --acp --stdio / kiro-cli acp / codex-acp
                                                  |               |
                                    one event model: hub/ui/lib/workspace-events.mjs (pure, shared)
```

- **One event model for every tool.** Each driver turns its tool's protocol into the same events
  (`session.started`, `turn.started`, `message(.delta)`, `thought(.delta)`, `tool.call`, `tool.update`,
  `agent.started`, `agent.ended`, `plan`, `permission.request`, `permission.resolved`, `usage`, `turn.ended`,
  `notice`, `session.ended`; the header of `workspace-events.mjs` lists every field). The reducer
  (`applyEvent`) is pure and runs on the server and in the browser, so the screen never parses a tool protocol.
- **Events have a sequence number** per session. The UI loads the folded state once, then long-polls
  `/events?after=<seq>&wait=25000`. Replays are harmless (`seq <= lastSeq` is skipped). Long poll rather than
  SSE keeps the hub's strict CSP and token header unchanged.
- **Unknown events are counted and ignored**, so a newer driver never breaks an older screen.

## 2. Drivers

### Claude Code (`claude-stream`)
`claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages
--permission-prompt-tool stdio --permission-mode <default|acceptEdits|plan> --session-id <uuid>` (or
`--resume <id>`), plus `--agent cairn:coordinator` when Cairn's plugin is installed, `--model`, `--max-budget-usd`.
Prompts go on stdin as `user` messages. Permission requests arrive as `control_request` `can_use_tool` and are
answered with `control_response` (allow with the original input, allow for the session, or deny with a message).
`Agent`/`Task` tool calls become `agent.started`/`agent.ended`; `parent_tool_use_id` places every message and tool
call under its sub-agent. `TodoWrite` becomes `plan`. Usage: each model call's numbers (`message_start`,
`message_delta`, the full `assistant` message) become `usage` events with a `step` id and the agent, so tokens per
agent grow live; the session cost arrives with each `result`.

### ACP (`acp`: Copilot CLI, Kiro CLI, Codex)
JSON-RPC 2.0 over stdio, protocol version 1: `initialize` (no file system or terminal capability offered, so the
agent uses its own tools), `session/new` (Kiro: `_meta.kiro.modeId` selects the agent) or `session/load` to
continue, `session/prompt`, `session/cancel`. `session/update` notifications map to events (message and thought
chunks, `tool_call`, `tool_call_update`, `plan`, `usage_update`, mode changes; tolerant of v2 names).
`session/request_permission` becomes `permission.request` unless the chosen level lets Cairn answer.

### Permission levels
| Level | Claude Code | ACP tools |
|---|---|---|
| Ask me (default) | `--permission-mode default`, every request to you | every request to you |
| Accept edits | `--permission-mode acceptEdits` | Cairn allows `edit` calls whose paths are all inside the session folder; the rest asks you |
| Plan only | `--permission-mode plan` | Cairn refuses edit, delete, move and execute; the rest asks you |

Bypass modes are never offered. An unanswered request never turns into an approval: it is withdrawn when the
turn ends. Answers Cairn gives are shown as "allowed by Cairn" in the trail.

### Starting processes
`core/workspace/launch.mjs` finds the CLI on PATH (Copilot skips the VS Code shim) and spawns it without a shell.
On Windows a `.cmd` npm shim cannot be spawned without a shell (CVE-2024-27980), so Cairn reads the script the shim
runs and starts it with Node. Stopping a session kills the whole process tree (`taskkill /T` on Windows, the
process group elsewhere).

## 3. Sessions and storage

`WorkspaceManager` (`core/workspace/manager.mjs`):
- Validates input before anything starts: known tool, level, agent and model names (no spaces or shell signs),
  spending cap, and the folder (`checkFolder`: absolute, existing, not a drive root, not the home folder, not
  Cairn's state).
- At most 8 live sessions; a follow-up sent while a turn runs is queued.
- Keeps each session in `~/.cairn/workspace/sessions/<id>.jsonl` (events without streaming deltas; secret-like
  values masked with the same rules as `cairn security scan`; 50 MB cap) and an index (`index.json`, last 200).
- After a hub restart, sessions that were running are closed as `lost`; their history stays readable and they can
  be continued when the tool supports it (Claude Code `--resume`, ACP `session/load`).

## 4. API

All routes need the hub token, reads included (sessions hold code and prompts). See
[Hub API](../hub/API.md#workspace).

## 5. Screen

`hub/ui/screens/workspace.mjs`, route `#/workspace` (shortcut `g w`), sidebar "Sessions":
- **Left**: sessions grouped Needs you, Working, Your turn, Ended; the open question shown under a session that
  needs you (the only blaze colour on the screen).
- **Centre**: the trail. One stone per step on a vertical line: your messages, the agent's text (streaming),
  folded thinking, tool calls with kind and status, hand-offs to sub-agents (nested and labelled with the agent),
  permission requests with the tool's own options, notices. The plan sits above as a checklist.
- **Right**: agents as lanes (nested by who handed off to whom) with a pebble per tool call, status and duration,
  **live tokens and model per agent** with its share of the session; usage in the tool's own unit (never converted
  or summed across tools); files changed; how to open the same session in the tool.
- **Composer**: Ctrl Enter sends; continue an ended session when the tool can. Above it, the session's settings as
  chips: **Approvals** changes for every tool while the session runs (`POST .../settings`; Claude Code gets a
  `set_permission_mode` control request, ACP tools get Cairn's own auto-answers by the new level), **Model** changes
  in Claude Code (`set_model`, from its next turn); tool, folder and agent are fixed once started and say so.
- **New session is a draft, not a form** (since 2026-12-16): the screen opens on it (`#/workspace` or
  `#/workspace/new`), with defaults from the last session started in this browser (tool, approvals, folder) or the
  first tool found, the Cairn coordinator when installed, the tool's default model. Each setting is a chip above the
  message box that opens a small panel (tool or Compare tools, folder with recent folders, approvals, agent, model).
  One sentence says what sending will do; Cairn checks the command as settings change (debounced preview) and shows
  it on request with its warnings; the first message starts the session. "New session here" and "Hand to another
  tool" open the same draft, filled in.
- **Session names**: a session shows the name its tool gave it when there is one (`toolTitle`), with Cairn's own
  title (the first message) under it. ACP agents send it live (`session_info_update`, stable in ACP since
  2026-03); Claude Code writes it to its transcript (`custom-title` from /rename wins over the generated
  `ai-title`); Copilot CLI keeps a `summary:` in `~/.copilot/session-state/<id>/workspace.yaml`. Cairn reads the
  files after each turn (`core/workspace/titles.mjs`, small tail reads, never throws).

Live trace in Team › Work: `workTraceDetail(state)` and `workLog(state)` in `hub/ui/lib/model-workspace.mjs`
turn a live session into the shape the Team › Work trace draws (runs growing while they work, the tool each agent
runs now, a plain step log), so the same picture serves recorded and live sessions.

## 6. Several tools

Asked by the owner on 2026-12-15: choose the CLI when several are connected, and maybe cross several CLIs,
balancing by model. What was studied and what was built:

| Idea | Verdict | Why |
|---|---|---|
| Choose the tool per session | Built (first version) | Tools listed by name, none first; the last one used is remembered. |
| **Compare tools**: the same task on 2 to 4 tools at once | **Built** | Cheap (one process per tool) and useful: see how each tool and its agents work a task out, how long, and what it uses, side by side. Only *Plan only*: in one folder, agents that edit would overwrite each other. Sessions share a `group`; a strip on each session links the others with their state and figures in each tool's own unit. |
| **Hand to another tool**: one tool plans, another carries it out | **Built** | A button on a finished turn opens New session in another tool with the task and the last answer as its brief; the person reads and edits it, approvals start at *Ask me*. |
| Compare with edits | Next | Needs one git worktree per tool (R14), then a diff of the results. |
| Automatic balancing between tools by model, price or quota | **Not automatic** | Each tool counts differently (plan limits, premium requests, credits) and quality varies by task, so a silent choice would be a guess and would break the "no tool comes first" decision and the traceability. Next step instead: a suggestion in New session from what Cairn already reads (quota left, usage this week), with its reason; the person picks. |
| One agent team spanning several CLIs (a coordinator in one tool calling agents in another) | Not now | Each CLI keeps its own agents, permissions and context; passing work between them mid-turn needs a broker Cairn would have to own (an MCP bridge). The explicit hand-off covers the useful case with the person in the loop. |

`POST /api/workspace/sessions` with `tools: [...]` (2 to 4, `level: "plan"`, optional `agents: { <tool>: <agent> }`)
previews or starts a comparison; `planMany`/`startMany` in the manager check every tool before any starts.

## 7. Terminal

`cairn workspace tools | list | run --tool <id> --cwd <dir> "<message>"` uses the same manager: `run` prints each
step, asks on the terminal when the agent needs approval (refuses when there is no terminal), stops after the
first turn and keeps the history for the hub.

## 8. Tests

`test/workspace.test.mjs` drives scripted fake CLIs (`test/fixtures/workspace/fake-claude.mjs`, `fake-acp.mjs`):
reducer, shim resolution, folder rules, automatic answers, Claude and ACP sessions end to end (permission, hand-off,
interrupt, crash, error result, sign-in failure, masking, restart and lost sessions, forget), live usage per agent,
the trace adapter, the hub routes with the token guard, and `cairn workspace run`. Nothing calls a model.

## 9. To verify on a real computer

The fakes follow the published protocols; the first runs on a real PC must confirm: Claude Code's stdio
permission prompt and `initialize` handshake, Copilot's `session/request_permission` options and agent selection,
Kiro's permission flow and `session/load`. `cairn workspace run --tool <id> --cwd <empty folder> "say hello"` is
the quickest check.

## 10. Next

Isolation in a new git worktree (R14), custom ACP agents from config (R3b), Codex `app-server` (R4), sessions in
the usage ledger and quality checks once their transcripts are collected.
