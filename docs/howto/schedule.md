# How to schedule tasks in Cairn (Scheduled)

**Scheduled** is the screen for what Cairn does by itself, and when. Open it from the sidebar, or press `g` then `d`.
It holds two things:

- **Your tasks**: an AI that does what you wrote, or a script of yours.
- **Cairn's own jobs**: pull your brains, rebuild the search index, collect usage, back up the brain, run the audit
  and the others. Each has a switch, a schedule and **Run now**. They use no AI.

Everything is off until you turn it on. Things run only while Cairn runs: turn on **Start when I sign in** in
Settings if you want them to run without opening Cairn yourself. The strip at the top shows the next 24 hours.

## Schedule a task

1. Choose **New task**, or one of the starting points.
2. Say **what** to do.
   - *Ask an AI*: write it as in a chat, choose the tool and its model, and what it may do. Nobody is there to answer
     a question, so say what to do when something is unclear.
   - *Run a script*: give its full path, and its arguments one per line.
3. Say **when**: every few minutes or hours, every day, weekdays, chosen days, every month, or a cron expression.
   The next three times show under it.
4. Read **What will happen**: Cairn checks the task as you write and says what it may do, what is refused and what to
   watch out for, with the exact command. Then **Schedule it**.

Use **Run now** once to see the result before its first turn. A task's page lists its last 20 runs: what each did, how
long it took, what it cost when the tool says so, and what was refused. **Read it** opens the session in the Workspace.

### Cron expressions

Five parts: minute, hour, day of month, month, day of week, in the time of your computer.

| Expression | Runs |
|---|---|
| `30 8 * * 1-5` | weekdays at 08:30 |
| `0 */4 * * *` | every 4 hours |
| `0 9,17 * * *` | every day at 09:00 and 17:00 |
| `0 7 1 * *` | on the 1st of each month at 07:00 |

Lists (`1,15`), ranges (`1-5`), steps (`*/10`), month and day names (`jan`, `mon`) and `@daily`, `@weekly`, `@hourly`,
`@monthly` work. When both a day of month and a day of week are given, either one is enough, as in other crons.

## The limits, and why

Nobody is watching when a scheduled task runs, so it can do less than a session you follow.

**An AI task**

- **Reads only**, unless you choose *Edit one folder*: it may then edit files in that folder, which must be a git
  project so that you can see and undo its work. A run is skipped while the folder has uncommitted changes, so its
  edits never mix with yours. You can turn that off.
- **Never runs a command.** Anything else the tool asks about is refused, never approved, and counted on the run.
- **Opens web pages only if you allow it** for this task. A request that is not plainly a public page to open or a web search is refused, and so is an address on this computer or your network.
- Runs **at most once an hour**, and stops after 15 minutes unless you choose another limit (60 at most). In Claude Code a
  run also stops at 1 dollar, unless you change it.
- All your AI tasks together run **at most 12 times a day**. Change the number under the list. **Run now** does not count.

**A script** runs as you, without a shell and with everything your account may do. Cairn does not limit what is in it.
It runs at most every 5 minutes and stops at its time limit. Cairn keeps a fingerprint of the file you approved: when
the content changes, the task waits until you turn it on again. `.cmd` and `.bat` files need a shell and are refused;
use PowerShell (`.ps1`) instead.

**Every task**

- One runs at a time, and never while one of Cairn's own jobs does.
- It turns itself off after 3 failures in a row, and Home tells you.
- If Cairn was closed at the time, the task runs once when Cairn opens again, within a day. Several missed times make
  one run. You can turn that off.
- A password or a token in the text or the arguments is refused.
- Only this screen can make, change or start a task. An agent cannot give itself a schedule.

**Worth knowing**

- What you already allowed in the tool's own settings runs without asking Cairn. Check those before you schedule.
- GitHub Copilot, Kiro and Codex have no spending limit Cairn can set: the time limit is the only one.
- A task that reads a folder *and* opens web pages could be tricked by a page into sending out what it read. Keep
  private files out of that folder.

## Where it is kept

Tasks are in `~/.cairn/hub/schedules.json`, their runs in `~/.cairn/hub/schedules-state.json`. Both stay on your computer
and are not part of a support report. If the first cannot be read, no task runs and the screen offers **Repair…**.
