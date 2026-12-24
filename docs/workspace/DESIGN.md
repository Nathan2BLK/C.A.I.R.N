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
| **Compare**: the same task on 2 to 4 tools or models, each on its own copy, one result or pieces of several kept | **Built** | One session and one git worktree per run, all from the same commit (`core/workspace/compare.mjs`). See [Comparing](#comparing). |
| **Hand to another tool**: one tool plans, another carries it out | **Built** | The Tool chip of a session changes tool from the next message: a new session in the same folder with the same approvals, told what was said by fixed rules (`core/workspace/handover.mjs`: first request, latest messages, files, plan, quoted, secrets masked, no model asked). The two sessions are linked (`session.linked`); the earlier one stops only once the new tool answers. |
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

Custom ACP agents from config (R3b), Codex `app-server` (R4), sessions in
the usage ledger and quality checks once their transcripts are collected.

## Where a session works (R14)

`core/workspace/copies.mjs`; words shared with the screens in `hub/ui/lib/workspace-places.mjs`.

| Place | State | What it really does |
|---|---|---|
| In my folder | Available | The tool's working folder is the person's folder. |
| On a separate copy | Available, needs git and one commit | `git worktree add --detach` into `<Cairn home>/workspace/copies/<session id>`, described by `<id>.json` beside it. The tool's working folder is the copy (the same subfolder when the person picked one inside a repository). No branch is made in the person's repository, so `git push --all` publishes nothing of Cairn's; only `git push --mirror` would send the `refs/cairn/` below. |
| In a closed room | Listed, never available | Nothing. The server refuses it (409 `place_unavailable`) whatever a screen sends. |

**A copy is not a protection.** It keeps the person's files as they are and lets sessions work side by side. The tool
can still read other folders and go online, within the approvals. Every text says so (`workPlaces`, `copyNotes`, the
copy bar); a test fails if the copy's description stops saying "not a locked room".

**Why no closed room yet** (checked 2026-12-22):

- Windows has no lock an unprivileged program can put on another program. The one working design for a coding
  agent (OpenAI's Codex sandbox) needs an administrator setup step, dedicated Windows accounts, firewall rules and
  ACL changes on the person's folders; AppContainer and Windows Sandbox were judged unsuitable there.
- Linux has bubblewrap, but it is not installed everywhere, and Ubuntu 24.04 and later block unprivileged user
  namespaces unless an AppArmor profile allows the program.
- On every system the AI tool must reach its own service, so "nothing gets out" needs a filtering proxy, not only
  a network switch. And a tool's own sandbox (Claude Code's covers shell commands only, and its documentation says
  it is not a security boundary; not on native Windows) is narrower than "a closed room".

A room will be offered per system only when Cairn starts the tool inside a lock it applies and tests itself.

**Bringing work back.** The copy's current files are written as a git tree through a throwaway index (commits,
staged, unstaged and new files; never ignored files), so looking never changes the copy. The difference with the
last tree brought back (or the starting commit) is applied to the person's folder with `git apply`, checked first:
all of it or nothing. No commit is made in the person's repository. The tree brought back is held by
`refs/cairn/brought/<id>` so the next bring-back carries only what is new.

**Taking it out again.** `core/workspace/landings.mjs`: each application is a *landing*, kept as the exact patch
plus a small description (files, trees before and after, SHA-256 of the patch) in
`<Cairn home>/workspace/landings/`. `undoLanding` applies the patch in reverse, checked first: all of it or nothing
(`undo_conflict`). The copy's "last tree brought back" returns to what it was, so the work counts as not brought
back again and the copy cannot be removed without asking. Only the last landing of a copy can move
(`landing_not_last`). `putBackLanding` returns it, also when the copy is gone; an undone landing whose copy is
gone is never pruned, because it is then the only place that work exists. `land` also takes chosen files, from
several copies of the same start, matched against git's own list of changes; one file cannot come from two copies.

**Looking before bringing back.** Bringing back writes into the person's folder. Pending files that can run
commands or steer a tool there (`protectedPath` of `core/security/edit-scope.mjs`: tool settings, CI workflows,
hooks, env files, `package.json`) and links are marked `care` in the status; `bringBack` refuses
(`copy_needs_look`, names in the message) until `confirm: true`, sent after the person saw the list.

**Never losing work.** `removeCopy` refuses (`copy_has_work`) while the copy's tree differs from what was brought
back, while the copy holds files git ignores or git projects of their own (`ignored`: made there, never brought
back, so they exist nowhere else), and when git cannot tell (`known: false`). A copy is reported removed only when its folder is gone: when
git cannot remove it Cairn deletes the folder itself, only at its own path under the copies folder, and otherwise
keeps the description and answers `copy_remove_failed`. Only `discard: true`, sent after a second explicit click or typed
by the person, passes. Forgetting a session follows the same rule and deletes nothing when refused. Old sessions
dropped from the index leave their copy in place; `cairn workspace copies --tidy` removes only copies with nothing
to lose (no pending change, no ignored file) and no session left.

**Linked sessions.** `start({ place: 'copy', copy: <id> })` puts another session (the same work handed to another
tool) on the same copy; the copy goes when its last session is forgotten.

All git commands go through `core/security/git.mjs` (no hooks, repository config checked).

## Comparing

`core/workspace/compare.mjs` keeps one record per comparison (`~/.cairn/workspace/comparisons/<cmp-id>.json`: the task,
the runs with their session and copy, the figures, the choice). A run is an ordinary session with `group: <cmp-id>`, so
approvals, rules, questions, sign-in and limits are those of any session.

- **Same start.** All the copies are made first, from one commit. If one cannot be made, those already made are removed
  and nothing starts.
- **A failed tool is a result.** It keeps its place, says why and can be tried again on its copy; the others go on.
- **Time worked, not elapsed.** The time a tool waited for the person is counted apart. Costs stay in each tool's own
  unit and are never converted or ranked; a missing figure is written "Not reported".
- **Pieces.** Files are chosen per path among the changes git lists on each copy, never from a path the page sends. A
  path comes from one result only, and the landing is all or nothing (`landings.mjs`), with Undo.
- **The check** (`check-run.mjs`) runs a command the person typed, on each copy, one click each time: no shell, the
  person's environment without Cairn's token, ten minutes at most, its whole process tree stopped at the end. No agent and no schedule can start it.
- **No conclusion from a few trials.** Past choices are counted per kind of task and pair of contenders. A two-sided
  sign test at 5 % must exclude chance before a habit is named (6 of 6, 8 of 9), and it is called the person's habit,
  never the better tool. Nothing in Cairn picks a tool from it.
