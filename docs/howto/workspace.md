# How to run agent sessions from Cairn (Workspace)

The Workspace starts and follows agent sessions of the AI tools on your computer, from the Cairn app: Claude Code,
GitHub Copilot CLI, Kiro CLI, and Codex through its ACP adapter. Cairn drives each tool's own command line, so the
agents, sign-in, models and plan are the tool's. It is optional: each tool keeps working on its own as before, and a
session started in Cairn can be continued in the tool.

What it adds: several tools side by side, the Cairn team and brain in each (when Cairn is installed in that tool),
what needs you first, and a readable trail of what every agent does, hands off and spends, live.

## Before you start

- The tool's CLI is installed and signed in: `claude` (Claude Code), `copilot` (Copilot CLI, `npm install -g
  @github/copilot`), `kiro-cli` (Kiro CLI), `codex-acp` (Codex ACP adapter). Check with `cairn workspace tools`.
- Tools switched off in Setup › *Used by Cairn* are not offered.
- Pick a project folder you trust. Claude Code runs the folder's own hooks and MCP servers (`.claude/settings.json`,
  `.mcp.json`) without asking, as in any `claude -p` run. Cairn refuses your home folder, a whole drive and its own
  state folder.

## Start a session

1. Open **Sessions** in the sidebar (or press `g` then `w`). A new session is already open, with defaults: the
   tool, approvals and folder of your last session, the Cairn coordinator when installed, the tool's default model.
   One sentence above says what will happen.
2. Change any setting with the chips above the message box, or leave them:
   - **Tool**: one tool, or **Compare tools**.
   - **Folder**: a full path, or one of your recent folders.
   - **Approvals**: **Ask me** (every action that needs approval comes to you), **Accept edits** (file edits inside
     the folder go ahead; commands and the rest still ask) or **Plan only** (the agent reads and plans; edits and
     commands are refused). Cairn never offers modes that skip approvals.
   - **Agent**: the Cairn coordinator when Cairn is installed in that tool, or the tool's default agent.
   - **Model** when the tool lets you choose.
3. Write what you want and press **Start session** (or Ctrl Enter). *See the exact command* shows the command line
   and what to watch for; Cairn checks it as you change settings.
4. While it runs, **Approvals** can still change (all tools), and so can the **Model** in Claude Code. Tool, folder
   and agent stay as they started: start a new session to change them.

## Several tools

- **Compare tools** (in New session, when two or more tools are found): the same task on 2 to 4 tools at once, in
  *Plan only* (in one folder, agents that edit would overwrite each other). Each session shows a strip with the
  others: how far each got and what it used, in each tool's own unit.
- **Hand to another tool**: when a turn ends, this button opens New session in another tool with the task and the
  last answer as its brief, for example a plan from Kiro carried out by Claude Code. You read and edit the brief
  before it starts.
- Cairn never picks a tool for you on its own: tools are listed by name and none comes first.

## Follow and steer it

- Each session shows the name its tool gave it (Claude Code, Copilot CLI and ACP agents name their sessions), with
  your first message under it.
- The list on the left groups sessions: **Needs you** (a question is open), **Working**, **Your turn**, **Ended**.
- The trail shows your messages, the agent's text as it writes, tool calls (read, edit, command, search, web, MCP),
  hand-offs to sub-agents, the plan and every approval with who gave it (you or Cairn).
- When the agent asks, its own options are shown: allow once, allow for the session, deny. Nothing is approved
  without a click; an unanswered question is withdrawn when the turn ends.
- The right side shows each agent as a lane (nested under the agent that handed off to it) with its tool calls,
  duration, **tokens counted live and its model**, the session's usage in the tool's own unit (Claude Code: dollars
  at the end of each turn; Kiro and Copilot: how full the context window is), and the files changed.
- **Interrupt** ends the current turn; **Stop** ends the session (its history stays). Write a follow-up at any time:
  it is sent when the agent finishes the turn.
- **In the tool itself** tells you how to open the same session there (for Claude Code `claude --resume <id>` in the
  same folder).

History is kept in `~/.cairn/workspace/sessions/` with secret-like values masked. Delete a session's history with
the bin icon once it is stopped.

## From a terminal

```powershell
cairn workspace tools                  # what is available, versions, Cairn agent
cairn workspace run --tool claude-code --cwd E:\Code\my-app "Explain the build script"
cairn workspace run --tool kiro --cwd E:\Code\my-app --level plan "Plan the export feature"
cairn workspace list                   # past sessions
```

`run` prints each step, asks on the terminal when the agent needs approval (refuses when there is no terminal), stops
after the first turn and keeps the history for the app. `--json` prints the raw events.

## When something goes wrong

- *Not found*: install the CLI or put it on PATH, then **New session** again.
- *Sign in first*: open the tool once in a terminal and sign in (`claude`, `copilot`, `kiro-cli login`).
- *Installed through a launcher Cairn cannot read*: a Windows `.cmd` launcher that is not npm's; start the tool's own
  executable instead and tell us which tool it was.
- A session that was running when the app closed is shown as ended; continue it if the tool supports it.
