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
| Controlled (default) | `--permission-mode default`, every request to you | every request to you |
| Accept edits | `--permission-mode acceptEdits` | Cairn allows `edit` calls whose paths are all inside the session folder; the rest asks you |
| Plan only | `--permission-mode plan` | Cairn refuses edit, delete, move and execute; the rest asks you |
| Assisted | `--permission-mode default`; Cairn answers low risk, the rest to you | the same |
| Full trust | `--permission-mode default`; Cairn allows, for one hour at most | the same |

`core/workspace/autonomy.mjs` holds the rules, with no model involved. `assess` says what a request does (read
elsewhere, change, run, go online, install, delete, send), its risk and why, from the tool's identifiers and the
whole command; the agent's own words can raise a risk and never lower it. `decide` puts together the level, the
person's rules (`autonomy` in the hub settings; the strictest that fits wins) and the risk. Once a session has read
something from outside (web, mail, a connected service), sending out is high risk again. A command Cairn cannot read
is asked when a rule holds something back, even in Full trust, and anything that touches Cairn's own settings is
always asked. Claude Code also gets the "ask me" and "never" rules as its own permission rules (`--settings`, then
`apply_flag_settings` when they change), so they win over what its settings allow; an ACP tool has no such channel,
so what its own settings already allow never reaches Cairn. This limits what is approved; it is not a sandbox.

Bypass modes of the tools are never used. An unanswered request never turns into an approval: it is withdrawn when the
turn ends. Answers Cairn gives are shown as "allowed by Cairn" in the trail.

### Starting processes
`core/workspace/launch.mjs` finds the CLI on PATH (Copilot skips the VS Code shim) and spawns it without a shell.
On Windows a `.cmd` npm shim cannot be spawned without a shell (CVE-2024-27980), so Cairn reads the script the shim
runs and starts it with Node. Stopping a session kills the whole process tree (`taskkill /T` on Windows, the
process group elsewhere).

## 3. Sessions and storage

`WorkspaceManager` (`core/workspace/manager.mjs`):
- Validates input before anything starts: known tool, level, agent and model names (no spaces or shell signs),
  spending cap, the choices among the tool's options (`checkChoices`), and the folder when one is given
  (`checkFolder`: absolute, existing, not a drive root, not the home folder, not Cairn's state). No folder is a
  chat: Cairn makes `<Cairn home>/workspace/chats/<id>` for it and removes it with the history when it is empty.
- At most 8 live sessions; a follow-up sent while a turn runs is queued.
- Keeps each session in `~/.cairn/workspace/sessions/<id>.jsonl` (events without streaming deltas; secret-like
  values masked with the same rules as `cairn security scan`; 50 MB cap) and an index (`index.json`, last 200).
- After a hub restart, sessions that were running are closed as `lost`; their history stays readable and they can
  be continued when the tool supports it (Claude Code `--resume`, ACP `session/load`).

## 4. API

All routes need the hub token, reads included (sessions hold code and prompts). See
[Hub API](../hub/API.md#workspace).

## 5. Screen

`hub/ui/screens/workspace.mjs`, route `#/workspace` (shortcut `g w`), sidebar "Sessions". Rebuilt on 2026-12-16
after the owner found the first screen rigid: a chat first, the project folder optional, the amount of detail and
the layout chosen by the person. Research behind it: [RESEARCH.md](RESEARCH.md#workspace-v2).

- **First screen** (`#/workspace`, `#/workspace/new`): a message box, ready (`components/ws-draft.mjs`,
  `useDraft`). Defaults come from the last chat (tool, approvals, the options chosen per tool) or the first tool
  found. **No folder by default**: a chat runs in `<Cairn home>/workspace/chats/<id>`, an empty folder Cairn
  owns (never the home folder, which `checkFolder` refuses and which would load the user's whole tree as context);
  `scratch: true` on the session. Settings are chips under the text (`components/ws-controls.mjs`); the folder chip
  browses folder names through `GET /api/workspace/folders`. One sentence says what sending will do; the exact
  command is one click away, checked as settings change.
- **Model, effort, speed, modes come from the tool**, not from a list Cairn keeps: the event `session.options`
  carries what the tool offers (`normalizeOptions`). ACP tools send Session Config Options (`configOptions` in
  `session/new`, `config_option_update`; older engines `models.availableModels`); Cairn maps their categories,
  applies a choice with `session/set_config_option` (or `session/set_model`), and caches the last list per tool
  (`core/workspace/options.mjs`, `<Cairn home>/workspace/tool-options.json`) so the next first screen can offer
  it before any process starts. Claude Code has no such listing: Cairn offers its documented aliases and
  `--effort` (set at start; the model changes live with `set_model`). **An option or a mode choice that touches
  approvals, sandboxing or trust is never offered** (`mapConfigOptions`): approvals stay Cairn's own levels.
- **Conversation** (`components/ws-conversation.mjs`, `conversationBlocks` in `lib/model-workspace.mjs`): the
  session as blocks: your message, the main agent's answer (Markdown), and between them one *work* block for
  everything the agents did (tool calls, sub-agents' words, thinking, approvals already answered), summed up in
  one line by `workSummary`. Three levels of detail (`essentials`, `steps`, `everything`; `Ctrl O` cycles); a
  question that needs the person is its own block and is never folded.
- **Side panel** (`components/ws-side.mjs`): tabs Agents (lanes with live tokens and model), Plan, Files, Usage (in
  the tool's own unit), Details. Hidden until asked for (`Ctrl .`). **Trace** stays as a second view of the centre.
- **Sessions list**: search, pins, grouped by state, folder or tool (`groupSessionsBy`); `Ctrl B` hides it.
- **Preferences** (`lib/workspace-prefs.mjs`, panel `components/ws-customize.mjs`): layout preset (focus, balanced,
  cockpit, or custom once a panel is toggled), panel widths (dragged; set as CSS variables through the CSSOM since
  the page allows no style attribute), detail, thinking, look (chat or trail), width, density, grouping, send key,
  which chips show, pins, and the last choices. Stored in the hub settings under `workspace`
  (`normalizeWorkspacePrefs` on both sides), so they follow the app, not one browser profile.
- **Session names**: a session shows the name its tool gave it when there is one (`toolTitle`); see
  `core/workspace/titles.mjs`.
- The same pieces serve Team › Create: the coach's chat runs on that page (`components/create-coach.mjs`), a
  chat without folder with the Cairn coordinator.

Live trace in Team › Work: `workTraceDetail(state)` and `workLog(state)` in `hub/ui/lib/model-workspace.mjs`
turn a live session into the shape the Team › Work trace draws (runs growing while they work, the tool each agent
runs now, a plain step log), so the same picture serves recorded and live sessions.

### All sessions, projects, creations

- **Addresses**: `#/workspace/all`, `#/workspace/creations`, `#/workspace/pr-<id>` (`?tab=creations`). A session keeps `#/workspace/ws-<id>`.
- **Answering from the page** uses the same question block as the conversation, with the tool's own options. Three rules keep it safe: a request the list cannot carry whole comes without options; an answered card keeps its place and height until the pointer leaves; after an answer the focus goes to the heading, never to the next *Allow*. There is no "allow all".
- **A project is a folder** (`core/workspace/projects.mjs`): its id is a hash of the path, so it is derived, not created. A session on a separate copy carries `source` and belongs to the folder it was copied from. Only names, colours and folders added by hand are stored.
- **Creations** (`core/workspace/creations.mjs`) come from facts: edits the tool reported as completed, and files in a chat's own folder. What each log holds is cached by session and last event (`workspace/creations.json`). Containment is decided on real paths at the listing and again at each read or open; a request names an id, never a path. Pages are shown as text, never run in the hub.
- **Weight**: only open sessions are cards; cards off screen are skipped by the browser (`content-visibility`); an unchanged answer of the poll renders nothing.

## 6. Several tools

Asked by the owner on 2026-12-15: choose the CLI when several are connected, and maybe cross several CLIs,
balancing by model. What was studied and what was built:

| Idea | Verdict | Why |
|---|---|---|
| Choose the tool per session | Built (first version) | Tools listed by name, none first; the last one used is remembered. |
| **Compare tools**: the same task on 2 to 4 tools at once | **Built** | Cheap (one process per tool) and useful: see how each tool and its agents work a task out, how long, and what it uses, side by side. Only *Plan only*: in one folder, agents that edit would overwrite each other. Sessions share a `group`; a strip on each session links the others with their state and figures in each tool's own unit. |
| **Hand to another tool**: one tool plans, another carries it out | **Built** | The Tool chip of a session changes tool from the next message: a new session in the same folder with the same approvals, told what was said by fixed rules (`core/workspace/handover.mjs`: first request, latest messages, files, plan, quoted, secrets masked, no model asked). The two sessions are linked (`session.linked`); the earlier one stops only once the new tool answers. |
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
