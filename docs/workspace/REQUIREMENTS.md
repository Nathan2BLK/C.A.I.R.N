# Workspace requirements

Status: draft 1, 2026-12-15. Built on [Research](RESEARCH.md); the solution is in [Design](DESIGN.md).

## 1. Goal

Give the Cairn app an optional **Workspace**: one place to start, follow, steer and review agent sessions of the
AI tools already on the computer (Claude Code, GitHub Copilot CLI, Kiro CLI, and any other ACP agent such as
Codex through its adapter), by driving each tool's own CLI. It adds what no vendor app has: several tools side
by side, Cairn's team and brain in each, a readable trace of what every agent does and hands off, and sessions
that feed Cairn's usage ledger and quality checks.

The tools stay first-class on their own: nothing in the workspace is required, and a session started here can be
continued in the tool itself.

## 2. Users and situations

| Who | Situation | Needs |
|---|---|---|
| Owner (power user, personal PC with Claude Code) | Evening project work; wants to launch two tasks and watch them while reading notes | Start fast, see what needs him first, approve or deny in one click, stop anything |
| Pilot user (work PC, Copilot and Kiro, little CLI) | Wants the team without learning flags | Pick a tool by name, a folder, a task; plain words; safe defaults |
| Reviewer (anyone, next morning) | Wants to know what happened in a session | Timeline, files changed, who did what, cost, how to continue it |

## 3. Functional requirements

Must (this release) is **M**, Should (next) is **S**, Could is **C**.

### Tools
- **R1 (M)** List the agent CLIs found on this computer, each with its name, version, protocol and what it supports (resume, modes, approvals, cost). Tools switched off in Setup (`ignoredTools`) are never listed. Tools are listed by name, none first.
- **R2 (M)** For a tool not found, say how to install it in one line (no download by Cairn).
- **R3 (M)** Drive Claude Code through `claude -p` stream-json, Copilot CLI through `copilot --acp`, Kiro CLI through `kiro-cli acp`, Codex through the `codex-acp` adapter.
- **R3b (S)** Any other ACP agent through a command the person adds in `~/.cairn/config.json` (`workspace.agents`); postponed because config keys are strict and a new key needs its own review.
- **R4 (C)** Codex through `codex app-server`.

### Sessions
- **R5 (M)** Start a session: tool, folder (chosen by the person), first message, agent (Cairn coordinator by default when Cairn is installed in that tool, else the tool's default), permission level (Controlled, Accept edits, Assisted, Full trust, Plan only), model when the tool allows it.
- **R6 (M)** Before starting, show the exact command line, the folder and what the permission level allows (preview).
- **R7 (M)** Stream the session: assistant text as it is written, thinking (folded), tool calls with kind, title, status and result, plans as a checklist, errors and retries.
- **R8 (M)** Send follow-up messages to a running session; queue one while a turn runs.
- **R9 (M)** Approvals: when the tool asks for permission, the session shows the request (tool, command or file, the options the tool offers) and the session list marks it "Needs you". Nothing is approved without a click, except what the level the person chose for that session lets Cairn answer (R24), and the trail says so each time. Unanswered requests never time out into an approval.
- **R10 (M)** Interrupt the current turn; stop the session (process ended, state kept).
- **R11 (M)** Several sessions at once, on several tools; each one its own process.
- **R11b (M)** Several tools (owner, 2026-12-15): compare the same task on 2 to 4 tools (Plan only) and carry a conversation on in another tool (owner, 2026-12-22: from inside the session); no automatic balancing (see Design, Several tools).
- **R12 (M)** Session list grouped by state: Needs you, Working, Ready (turn finished), Ended (with failed or stopped), newest first inside each group.
- **R13 (M)** After the hub restarts, past sessions are listed with their history (read-only) and can be continued when the tool supports resume.
- **R14 (S)** Where a session works: in the folder, or on a separate copy (a new git worktree of the folder, on a new branch). The work comes back to the folder on the person's click, all or nothing. A copy that holds work that was not brought back is never deleted without the person's explicit confirmation. No text may present a copy as a protection: it is not a sandbox. A closed room (a copy the operating system locks) is listed as not available until Cairn can enforce it on that system.
- **R15 (S)** "Continue in the tool": show the command to open the same session in the tool's own UI.

### Seeing the work
- **R16 (M)** Agents panel: the agents in the session (main agent, sub-agents, nested), each with status, start, duration, tool-call count and last action; for Claude Code from `parent_tool_use_id`.
- **R17 (M)** Usage of the session in the tool's own unit (Claude Code: estimated USD and tokens; others: tokens or context use when the tool reports them; else "not reported").
- **R17b (M)** Live consumption (added by the owner on 2026-12-15): while a turn runs, tokens per agent and per session counted from each model call as the tool streams it, the model each agent uses, and what each agent is doing right now; a plain-language step log; all of it traceable after the session ends.
- **R18 (M)** Files the session touched (from edit and write tool calls).
- **R18b (M)** Creations: what sessions made or changed, as things to open, for one session, one project or all; what is not known is said.
- **R18c (M)** One page of all sessions, where every open approval can be answered, one at a time and shown whole.
- **R18d (M)** Projects have one meaning: a folder and everything sessions did in it.
- **R19 (S)** Open the full delegation trace of the session in Team › Work (other thread's view) once the session's transcript is collected.

### Safety
- **R20 (M)** The hub token protects every workspace request, reads included (sessions hold code and prompts).
- **R21 (M)** Folders: only an existing absolute folder the person typed or picked; never the home folder or a drive root; never Cairn's own state folder.
- **R22 (M)** Prompts and answers go through the process's stdin, never through a shell command line.
- **R23 (M)** The session log on disk masks secret-like values (same rules as `cairn security scan`) and stays under `~/.cairn/workspace/`.
- **R24 (M)** Bypass modes of the tools (`bypassPermissions`, `--allow-all-tools`, Kiro autonomous) are never used: requests keep coming to Cairn at every level. *Assisted* lets Cairn answer what its fixed rules find low risk. *Full trust* answers everything, only after a warning the person confirms, for one session, for at most one hour, with a stop button on screen; it is never remembered or carried to another session. The person's rules (ask me, never; for every agent or one) hold at every level, and an agent cannot change them without being asked about it.
- **R25 (S)** A per-session spending cap for tools that report cost (Claude Code `--max-budget-usd`).

### CLI
- **R26 (M)** `cairn workspace tools` (what is available, `--json`) and `cairn workspace run --tool <id> --cwd <dir> "<message>"` (one turn, prints the normalized events or a summary), so drivers can be tested on a real PC without the app.

## 4. Non-functional requirements

- **N1** No npm dependency; Node ≥ 22; Windows first, macOS and Linux supported.
- **N2** Opening the Workspace screen starts nothing and spends nothing.
- **N3** Live text appears within 300 ms of the tool writing it (local long-poll).
- **N4** A session's memory in the hub is bounded (last 5 000 events in memory, the rest on disk); the hub stays responsive with 8 live sessions.
- **N5** Unknown events from a newer tool version are kept as "other" and never crash a driver.
- **N6** Every driver has tests against a recorded or scripted fake of its CLI; CI never starts a real tool.
- **N7** Waymark design: one primary action per screen, blaze only for "needs you", status with a waymark and a word, plain words with Term definitions, AA contrast, keyboard use, reduced motion.
- **N8** Child processes end when the hub stops (no orphan agents).

## 5. Acceptance (this release)

1. With a fake Claude Code and a fake ACP agent, the tests start a session, stream text, show a tool call, answer an approval, send a second message, interrupt, stop, and list the session after a restart.
2. `?mock` shows the Workspace screen with three sessions (Claude Code needs you, Kiro working, Copilot ended) in dark and light at 900, 1280 and 1920 px.
3. On the owner's PC (Remote Control): `cairn workspace run --tool claude-code` answers one message in an empty folder; the app shows the same session.

## 6. Not now

Cloud sessions, sessions on another computer, sharing, editing files in the app, terminal emulation of the tools' TUIs, voice, PR creation and merge from the app, automations on a schedule (Cairn's maintenance jobs cover routines).
