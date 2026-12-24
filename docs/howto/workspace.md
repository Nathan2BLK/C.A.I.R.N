# How to run agent sessions from Cairn (Workspace)

The Workspace starts and follows agent sessions of the AI tools on your computer, from the Cairn app: Claude Code,
GitHub Copilot CLI, Kiro CLI, and Codex through its ACP adapter. Cairn drives each tool's own command line, so the
agents, sign-in, models and plan are the tool's. It is optional: each tool keeps working on its own as before, and a
session started in Cairn can be continued in the tool.

What it adds: several tools side by side, the Cairn team and brain in each (when Cairn is installed in that tool),
what needs you first, and a readable trail of what every agent does, hands off and spends, live.

## Before you start

- The tool's CLI is installed and signed in: `claude` (Claude Code), `copilot` (Copilot CLI, `npm install -g
  @github/copilot`), `kiro-cli` (Kiro CLI), `codex-acp` (Codex ACP adapter). Check with `cairn workspace tools`
  and `cairn workspace signin`. A tool that is signed out can [sign in from Cairn](#sign-in-to-a-tool-again).
- Tools switched off in Setup › *Used by Cairn* are not offered.
- A folder is optional. When you pick one, pick a project folder you trust: Claude Code runs the folder's own
  hooks and MCP servers (`.claude/settings.json`, `.mcp.json`) without asking, as in any `claude -p` run.

## Start a chat

1. Open **Sessions** in the sidebar (or press `g` then `w`). In the Cairn app this page offers **Open the Workspace**:
   it opens a window with only the Workspace in it (**Control board** in its top bar goes back; **Use it here instead**
   keeps the old in-board screen; in a browser, **Own window** opens it alone in a tab). The message box is ready: write and press Enter.
   Nothing else is required. One sentence above the box says what will happen.
2. **No folder is needed.** Without one the chat runs in an empty folder Cairn makes for it
   (`~/.cairn/workspace/chats/<id>`), never in your home folder: good for a question, an idea, a text, or making
   an agent with the coach. Pick a folder when the agents should read or change a project.
3. The settings sit under the text as chips. Leave them, or change any of them:
   - **Tool**: one tool, or **Compare**.
   - **Folder**: *No folder*, a recent folder, **Browse** (folder names only) or a path you paste. Cairn refuses
     your home folder, a whole drive and its own state folder, and says why.
   - **Model**: the models the tool offers, with search when there are many, and under them the **effort**
     (how long the model thinks) and speed when the tool has them. Claude Code lists its models from the start;
     Copilot, Kiro and Codex list theirs after the first session with them (Cairn keeps the last list each tool
     gave). A tool that offers no choice shows *Tool default*.
   - **Approvals**: **Controlled** (every action that needs approval comes to you), **Accept edits** (file edits
     inside the folder go ahead; commands and the rest still ask), **Assisted** (low-risk work goes ahead alone),
     **Full trust** (everything goes ahead, for one hour) or **Plan only** (the agent reads and plans; edits and
     commands are refused). See [How much the agents do alone](#how-much-the-agents-do-alone).
   - **Agent**: the Cairn coordinator when Cairn is installed in that tool (Claude Code, Copilot CLI and Kiro CLI),
     or the tool's default agent.
4. *See the exact command Cairn will run* shows the command line; Cairn checks it as you change settings.
5. While a session runs you can still change **Approvals** (every tool) and the options its tool lets change
   live (the model in Claude Code; model, effort and modes in tools that speak ACP). What is fixed once started
   says so: start a new chat to change it.

Defaults come from your last chat: tool, approvals, model and effort. The starters under the box (ask something,
work in a project, make an agent or a skill, compare tools or models) fill it in for you.

## How much the agents do alone

Each request shows its **risk** (low, medium, high) and the reason. Cairn works it out by fixed rules from what the
action really does: no AI judges it, and what the agent says about itself never lowers it.

- **Assisted**: edits and ordinary commands in the folder, and reads from a service you connected, go ahead. Deleting,
  installing, going online, sending mail, publishing, reading a file that looks like a key or a password, changing
  the instructions agents follow (`CLAUDE.md`, `AGENTS.md`...) and anything Cairn does not recognise come to you.
  Tests and builds go ahead, and they run the project's own code. They are asked once the agent has changed files
  after reading content from outside, and whenever one of your rules is *Ask me* or *Never* for something that code could do.
- **Full trust**: nothing is asked. Cairn warns you first, a line at the top shows the time left, and **Ask me again**
  or **Stop** ends it at once. It lasts one hour at most, for this session only.
- **Your rules** (Approvals chip, or Customize): for each kind of action, *Alone*, *Ask me* or *Never*, for every
  agent or for one. They work for agents that handle mail or documents as well as for code. *Ask me* and *Never* hold
  even in Full trust, and apply at once to running sessions.
- After an agent has read a web page, a mail or a connected service, sending something out counts as high risk: that
  text may have given it ideas.

Good to know: this is not a closed room. An allowed command runs with your rights. An action that a tool's own
settings already allow is not asked to Cairn (Claude Code takes your *Ask me* and *Never* rules over its settings,
its connected services included; the other tools do not), so changing those settings always asks you. Cairn reads commands by their words, so a disguised command can look harmless: use *Never* and *Controlled* where a mistake would cost you.
A search through a folder, or a wildcard, is asked when a file named like a password or key file (`.env`, `id_rsa`,
`secrets.json`) is in its way; that check goes by file names only, and covers commands: a tool's own search of the folder counts as reading inside it. Kiro and Codex do not say which of their agents
asks, so there an *Ask me* or a *Never* set for one agent holds for the whole session.

## Sign in to a tool again

When a tool is signed out, its sessions fail. Cairn shows it before you start (under the message box), in a session
the tool refused, in the guided setup (*Your tools*) and in Setup › Your tools.

1. Choose **Sign in**. Cairn runs the tool's own command (`claude auth login`, `copilot login`, `kiro-cli login` or
   `codex login`) and the tool opens its page in your browser.
2. Finish in the browser. The line in Cairn turns to *Signed in* by itself; in a refused session, **Send my message
   again** picks up where you were.

If the browser does not open, use the link Cairn shows, or **Use a code instead** (Copilot, Kiro, Codex): you confirm
a code on any device. With Kiro, a company account usually needs the browser way. In a terminal:
`cairn workspace signin` lists the tools, `cairn workspace signin kiro` signs one in (`--code` for the code way).

- The tool keeps the sign-in. Cairn never asks for a password or token, does not read the tool's credential files and
  does not show the account name.
- Copilot CLI has no command that tells whether it is signed in. Cairn goes by its last session; **Check** opens an
  empty session to find out (no model runs).
- Kiro may refuse because it believes it is still signed in. **Sign out and in again** then signs it out first.

## Several tools

- **Compare**: the same task on two to four tools, or on several models of one tool. See
  [Compare tools or models](#compare-tools-or-models).
- **Change tool in the middle of a conversation**: open the **Tool** chip under the text (or **More** › *Continue
  in…*), pick another tool and write your next message. The new tool works in the same folder with the same
  approvals. It gets the messages so far, the files changed and the plan, with secrets masked. Or choose **My requests
  only**: it gets what you wrote, the files changed and the check that keeps failing, not the answers. That suits work
  that is stuck, where the first tool's idea of the cause may be wrong; Cairn selects it when repairs do not work. **Before you
  send**, a panel says what it gets, what it does not get, and shows the exact text; you find the text again under
  *Carried on from…*. Those messages go to that tool's provider. Its private reasoning, its tool
  outputs and the model you chose do not follow. The earlier session stays in the list, with a link both ways, and
  stops once the new tool answers; when the new tool fails first (not signed in, for example), the earlier session
  is unchanged and one button takes you back to it with your message. While an agent works, let it finish or stop it first.
- Cairn never picks a tool for you on its own: tools are listed by name and none comes first.

## Which model for this task

While you write the first message, Cairn may say one line under the box: another model fits this kind of task. It comes
from what happened on your computer, never from a general ranking:

- **You usually keep the other one.** You compared both on the same tasks, and your choices are clear.
- **A lighter model already does this work.** At least five of its fixes, new features, tests or reworks were judged by a check, and nearly all were proved done.
- **The model you chose is often wrong here.** Three or more of its answers said done when the checks said no.

One button takes the advice, the other keeps your model. Nothing changes by itself, and with too few tasks Cairn says
nothing. **Control › Conversations and cost** shows the whole record, by kind of task and model.

## Compare tools or models

Give the same request to two, three or four tools, or to two models of the same tool. Each one works **on its own
separate copy** of your folder, all from the same commit; your own files stay as they are. Then you read the results
side by side and keep one, or pieces of several.

1. New chat, **Compare tools or models** (or the **Tool** chip › **Compare**). Choose each tool, its model and its
   effort. Pick the project folder and write the task as you would for one tool.
2. **It uses twice as much** (or three, or four times): every tool does the whole task, on its own plan or credits.
   The first screen says so before anything starts.
3. The side by side page opens. Each result shows how long the tool worked (the time it waited for your answers is
   counted apart), the files it changed, what it used in its own unit (or *Not reported*) and its answer. The
   questions of all of them are on that page too, and your approval rules hold for each one.
4. Under *File by file*, open a file to read every version next to the others.
5. **Keep all of this one**, or pick a version for each file and **Bring to** your folder. The changes arrive
   uncommitted, all or nothing, and **Undo** takes exactly them out again. Pieces of several results were never run
   together: check them once in your folder.

**Check them the same way.** Type the command you would run yourself (for example `npm ci && npm test`) and Cairn runs
it on each copy, one after the other, with the time it took and what it printed. It runs code the agents just wrote,
with your rights and your environment variables, as if you ran it in your terminal: nothing runs until you click, and each run takes a new click. Only programs with
their arguments, joined by `&&`; no pipes or redirections. A copy starts without installed packages and `.env` files.

**When one of them does not finish.** A tool that is not signed in says so with its sign-in button, and *Give it the
task again* starts it once more on the same copy. A tool that failed or that you stopped can be tried again too. The
other results are never lost: you can keep one while another failed.

**Plans only.** Without a folder, or in one that has no git history yet, the tools read, plan and answer; nothing is
edited, and **I prefer this answer** remembers your choice.

**Comparisons**, in the list on the left, keeps them all. It also counts what you kept for each kind of task and pair
of tools. Two or three trials prove nothing: Cairn writes *Too early to say* until such a split would happen by chance
less than once in twenty (six times out of six, for example). It never picks a tool for you.

The copies stay until you remove them. Removing copies that hold work you did not bring takes a second, explicit click.

## All your sessions on one page

**All sessions**, at the top of the list, shows every session whichever tool runs it.

- **Questions for you** come first: each one shows who asks, in which session and project, and the whole command or
  change, with the tool's own answers. Answer there; you do not have to open the session. There is no "allow all": each
  question is read. An answered one keeps its place until your pointer leaves, so the next one never slides under a
  click. A very long request is read and answered in its session.
- Under them, sessions **by project** or **by state**. Open ones are cards: what the agent does now, how far its plan
  is, how long ago. Earlier ones are short lines, three at a time.

## Projects

**A project is a folder, and everything your sessions did in it.** There is nothing to create: a folder you worked in
is a project. A chat without a folder belongs to none and is listed under *Chats*.

- Open a project (its name in the list, or on *All sessions*) to see its questions, its sessions and its creations,
  and to start a **New session here**.
- **Name and colour** changes how Cairn shows it. The folder keeps its name and Cairn writes nothing in it.
- **Add a project** lists a folder before any session works in it. **Take off the list** undoes that; it never
  deletes a folder, a file or a session.

## Creations

**Creations** shows what your sessions made or changed: documents, pages, tables, pictures, diagrams, slides, and the
code changes of each session. Find it in the list (everything), in a project, and in the side panel of a session.

- A card shows the real thing: the first lines, the first cells, the picture. Click it to read it in Cairn, then **Open
  in its app** or **Show in its folder**. Passwords and keys are hidden in what Cairn shows.
- They are your own files, where they are; Cairn keeps no copy. A file you move or delete says so.
- Not listed: a file made by a command in a project folder (the tools do not report it), and files outside the folder
  of the session (counted under the list).

## See whether the Cairn team is used

Beside the tool's name, each session says **Cairn team** or **Without the Cairn team**; the **Agents** tab says it in
full, with the agents that worked. It is what the tool answered, not only what Cairn asked: when a tool starts as its
own agent instead of the coordinator, the session says so. A tool that does not confirm it is described that way. To
bring the team into a session that runs without it, open the **Tool** chip and pick the same tool *with the Cairn
team*.

## Follow and steer it

- The conversation reads like a chat: your messages, the agent's answers, and between them **what the agents did**
  as one line (*Read 3 files, ran 2 commands, 1 min*). Open the line to see each step.
- **How much you see** is yours to choose, beside the title or with `Ctrl O`:
  **Story** (answers and what needs you; the work between them is one plain line), **Steps** (each step as one
  line, open one to see what it returned) or **Everything** (inputs and outputs open). When several agents worked,
  the same dial has a fourth stop, **Trace**: one lane per agent, live. Thinking can be hidden in Customize.
- **Agents have faces.** Each agent is a small stone character, always the same for the same agent. It rocks
  gently and blinks while it works, looks up at you with an orange flag when it asks, and closes its eyes when it is
  done. In a long list of steps the faces stay still. The plan shows as a
  cairn beside the dial: a stone is set down each time a part finishes. In Customize you can switch to initials
  or plain names, hide the cairn, and choose which tabs the side panel shows.
- When the agent asks, its own options are shown: allow once, allow for the session, deny. Nothing is approved
  without a click; an unanswered question is withdrawn when the turn ends. This card is never folded.
- The list on the left has a search, pins, and groups: by project (**Needs you** stays first),
  by state or by tool. Each session shows the name its tool gave it.
- The side panel (button at the right of the title, or `Ctrl .`) has tabs: **Agents** (each agent as a lane,
  with its tool calls, tokens counted live and its model), **Plan**, **Creations** (and every file changed), **Usage** (what fills
  the conversation and what it costs, see [below](#see-what-fills-a-conversation-and-what-the-next-message-costs)), and **Details** (the command, how to open the same session in the tool).
- **Trace** (when several agents worked) draws who handed what to whom, live.
- In the Workspace window, `Ctrl N` starts a new chat. `Alt ↑` / `Alt ↓` move to the previous or next session.
- Write a follow-up at any time: it is sent when the agent finishes the turn. **Stop** ends the current turn.
  **More** has: new chat here, start fresh, continue in another tool, stop the session, delete its history.

## See what fills a conversation, and what the next message costs

Every message sends the whole conversation again, with everything the tool loads. A long conversation costs more and
the model finds things in it less well. Cairn shows it while you work, and says something before the waste, not after.

- **The gauge** under the message box says how full the conversation is. 100% is the point where the tool summarises
  it by itself. Click it for the **Usage** tab: what fills it (the tool itself, instruction files, the team, skills,
  connected services, the conversation), the largest entries of each part, about how many messages still fit, and what
  each message cost.
- **Advice appears above the message box only when there is something to do**, one at a time, with *Not now*:
  the conversation is nearly full; the low-price copy the provider keeps has expired, so your next message pays for
  everything again; the agent's repairs do not work, or the last steps kept failing, and a stronger model is offered. The Usage tab also says when a lighter
  model is enough for what you ask, and when skills, agents and services take a lot of room before you write a word.
- **Start fresh with a summary** (in the advice, or **More**) opens a new session in the same tool, folder and
  agent, with the same approvals and model, or the model you pick. Full trust does not carry over. The summary is made by
  rules, costs nothing, and you read it before you send. The earlier session stays in the list and stops once the new one answers.
- **When repairs do not work**: the same check (tests, build, lint, types) failed again after two rounds of changes, no
  better than before. Cairn says which one, how many times, and proposes *Hand it to* a stronger model or another tool.
  While the agent still works, the only button is **Stop it**. Control says it too, under *Needs you*.
- **Let the tool summarise now** (Claude Code, Copilot CLI) sends its own `/compact`: the same conversation goes on,
  after one large request.

Nothing changes by itself, and no model is asked for the advice. What Cairn can show depends on the tool:

| | Total | What fills it | Low-price copy |
|---|---|---|---|
| Claude Code | counted | Claude Code's own estimate per part | yes |
| Copilot CLI, Codex | counted | worked out by Cairn from the text it saw, marked as such | not told |
| Kiro CLI | a percentage only | not told | not told |

A version of a tool that says nothing gets no gauge, and the Usage tab says what is missing.

## Check what the agent says

An agent ends a turn with "done, the tests pass", and you are left to believe it. Cairn saw every command of the
session, how each one ended and every file that changed, so under the agent's last words it sets what the agent
**said** against what the session **shows**. Fixed rules decide, never a model:

- **Proved**: a command Cairn recognises ran (`npm test`, `pytest`, `cargo build`, `git commit`…), ended well, and
  nothing changed after it.
- **Not verified**: Cairn cannot tell, and says why. No such command ran; a file changed after the run; only some
  tests ran (`pytest -k parser`); the line hides how the command ended (`npm test || true`, `npm test | tail`);
  the command was left in the background, stopped or refused; the tool did not say how the command ended; or the
  agent itself says it did not check.
- **Contradicted**: the session shows the opposite. The last run failed and nothing was changed or run again
  after it.

One line shows the verdict and the reason; open it to read each claim with the agent's own sentence. A
contradiction opens by itself, and the session's row in the list says *Last answer contradicted* (or *not
verified*) until a later turn settles it.

On the Control screen, the **Proof of done** tile counts the last answers of your sessions (proved, not
verified, contradicted) and lists the doubtful ones, each leading to its session. A contradicted answer also
shows under **Needs you**; a *not verified* one does not, because it is common and asks nothing urgent.

What it reads in the answer: tests pass, the build passes, lint is clean, types check, committed, pushed, and a
plain "done" after files changed. A sentence about what *should* pass, or what you should run, claims nothing.
English and French are read.

What decides a run:

- **The end of the command**, when the tool gives it. Copilot and others mark a command as completed whatever
  its exit status, so Cairn never takes "completed" as a pass: it reads the exit status where each tool writes it,
  in a field of the step that no command can write.
  - Claude Code: the result of its own shell step.
  - Codex: the `exit_code` its adapter attaches to the step.
  - Kiro CLI: the `exit_status` beside what the command printed (`0`, `exit status: 1`, `exit code: 1`).
  - Copilot CLI: the `exitCode` of the step.
  - Any tool that shows its own terminal the way the next version of the protocol describes: the exit status of
    that terminal.

  Two tools also say it in the text of the step, mixed with what the command printed: the last line
  `<exited with exit code 1>` of Copilot CLI, and Kiro's result given as text. Cairn believes that text only when
  it says the command **failed**. A command could print the same words, so they never prove a pass.

  Anything else, a status Cairn does not know or a tool that says nothing, stays *not verified*. Where a tool
  changes how it writes this, the answer falls back to *not verified*, never to a pass.
- **The summary the tests printed** (`# pass 12 # fail 0`, `Tests: 12 passed`, `5 passed in 0.12s`,
  `test result: ok`…), read from whole lines only: node, Jest, Vitest, pytest, cargo, go, Mocha, dotnet, Maven,
  RSpec, unittest and PHPUnit. It proves a pass when the line hides its end, and it shows a failure that
  `|| true` hid.
- **What came after.** A file edited after the run, or a later command Cairn cannot read as harmless
  (`python fix.py`, `sed -i`, a formatter), makes the run old: not verified. Reading files, `git status`,
  `git add`, `git commit` and other checks leave it standing.

What it is not. Cairn **runs nothing** for this: it reads what the tool reported. A change made by a script or in
another window is not seen. And *proved* means the check ran and ended well after the last change, not that the
work is what you asked for: that stays yours to judge. When in doubt Cairn answers *not verified*: a wrong
*proved* would be worse than no answer.

From a terminal, `cairn workspace proof <session id>` prints the same (`--turn <n>` for an earlier turn,
`--json` for `cairn.proof/1`). Its exit code is 0 when everything said is proved or nothing was claimed, 2 for
not verified, 3 for contradicted, so a script can refuse to go on. `cairn workspace run` ends with the verdict
of its turn.

## Keep the computer light

Each open session keeps its tool running, even while it waits for you. **This computer**, under the list of sessions,
shows the memory that is free, what each open session uses, and since when it waits. Nothing is measured while the
panel is closed.

- **Sleep** closes the tool of a session that waits for you and frees its memory. The conversation stays, and your
  next message opens it again where it was. A session that works, asks you something or runs in Full trust does not
  sleep. A program the agent left running, such as a local server, stops with it.
- **Sleep by itself after** 15, 30 or 60 minutes without a message. It is on *Never* until you choose.
- **Open at once, at most**: 4, 8, 12 or 16 sessions. Asleep and ended sessions do not count.

The numbers are the system's own, tool and programs it started together; memory they share is counted for each, so
the total is a little high.

## Make it yours

**Customize** (top right) changes how the Workspace looks and keeps it, on this computer, for every window:

- **Layout**: *Focus* (the conversation alone), *Balanced* (sessions and conversation) or *Cockpit* (sessions,
  conversation and the side panel). Drag the edge of a panel to resize it; double-click the edge to reset it.
- **Detail** and **Thinking**, as above.
- **Look**: messages as a chat or as a trail, centred or full width, comfortable or compact.
- **Sessions grouped by** project, state or tool.
- **Message box**: Enter or Ctrl Enter sends (Shift Enter is always a new line), and which settings show under
  the text. A hidden setting keeps its value.
- **Reset** puts everything back.

History is kept in `~/.cairn/workspace/sessions/` with secret-like values masked. Deleting a chat without folder
also removes its empty folder; when the agent left files there, they stay and Cairn tells you where.

## Where the session works

When a chat has a project folder, the **Works** chip next to it asks where the agent should work:

- **In my folder**: directly in your files. Quickest, good for small things you watch as they happen.
- **On a separate copy**: like a photocopy of your project on a second desk. The agent works on the copy and your
  own files stay as they are. When you are happy, **Review the changes** or **Bring everything back** adds the
  copy's changes to your folder, all of the ones you chose or none: if you changed the same places in the meantime,
  nothing is touched and the work waits on the copy. The changes arrive as ordinary unsaved changes, for you to review and commit.
- **In a closed room**: not available yet. Cairn cannot yet lock a tool in on Windows or on every Linux, and it does
  not show a room that would only look closed.

A copy is **not** a protection: the agent can still reach other folders and the internet, within the approvals you
chose. It needs a folder that uses git with at least one commit; it starts from your last commit, so changes you
have not committed and files git ignores (installed dependencies, `.env`) are not in it. Copies live in
`~/.cairn/workspace/copies/`. Cairn adds no branch to your repository, so pushing all your
branches never sends anything of Cairn's. To keep the work as a branch, ask the agent for one, or run `git switch -c` in the copy.

**Review the changes** shows every changed file with what was added and removed in it. Choose **Keep** or **Leave
out** for each one (arrow keys, then `K` or `L`), then bring the ones you kept. What you left out, or did not decide
on, waits on the copy: nothing is deleted. **Tell the agent** puts the files you left out in the message box, so you can
say what you want instead. If the agent changes a file after you read it, your choice on it is dropped and you
read it again; Cairn only ever brings the version you saw. The screen says so when it does not show
everything (a very long file or line, something that looks like a secret), and writes invisible characters as their code.
You can read while the agent works, and bring back once it has finished its turn.

Before bringing back, Cairn points out the files that can run commands or change how your tools behave once in
your folder (tool settings such as `.claude/` or `.vscode/`, CI workflows, hooks, `.env` files, `package.json`)
and links, and waits for a second click (`--yes` in a terminal). In the review, such a file can only be kept once you
have opened it.

**Undo** takes what you brought back out of your folder again: exactly those changes, nothing you did elsewhere. If
the same lines changed since, Cairn touches nothing and says so. The work is not lost: it counts as not brought back
on its copy again, and **Put it back** returns it, even when the copy was removed since. Cairn keeps the last 40
changes in `~/.cairn/workspace/landings/`.

Cairn never deletes work on a copy without asking: removing a copy, or deleting the history of its session, stops
and asks again while changes were not brought back. Files git ignores that were made on the copy (notes, build
output, a `.env`) count too: bringing back leaves them on the copy, so copy what you need yourself before you
confirm. So does a git project of its own inside the copy (cloned or created there, or a submodule with files in
it): git keeps only its commit id, not its files.

## From a terminal

```powershell
cairn workspace tools                  # what is available, versions, Cairn agent
cairn workspace run --tool claude-code --cwd E:\Code\my-app "Explain the build script"
cairn workspace run --tool kiro --cwd E:\Code\my-app --level plan "Plan the export feature"
cairn workspace run --tool claude-code "Explain git worktrees in five lines"   # no folder: a chat
cairn workspace signin                 # which tools are signed in
cairn workspace signin kiro            # sign one in, with its own command
cairn workspace list                   # past sessions
cairn workspace run --tool kiro --cwd E:\Code\my-app --copy "Add the export"   # on a separate copy
cairn workspace copies                 # the copies and what each holds; --tidy removes the empty ones
cairn workspace bring <session id>     # add a copy's changes to your folder
cairn workspace bring <session id> --only src/app.ts   # just that file; repeat --only for more
cairn workspace undo <session id>      # take them out again; once more puts them back
cairn workspace proof <session id>     # what the agent said, set against what the session shows
```

`run` prints each step, asks on the terminal when the agent needs approval (refuses when there is no terminal), stops
after the first turn and keeps the history for the app. `--json` prints the raw events.

## When something goes wrong

- *Not found*: install the CLI or put it on PATH, then **New session** again.
- *Sign in first*: choose **Sign in** in Cairn, or run `cairn workspace signin <tool>` ([how](#sign-in-to-a-tool-again)).
- *Installed through a launcher Cairn cannot read*: a Windows `.cmd` launcher that is not npm's; start the tool's own
  executable instead and tell us which tool it was.
- A session that was running when the app closed is shown as ended; continue it if the tool supports it.
