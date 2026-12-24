# Cairn user guide

Cairn is a local, dependency-free CLI and MCP server for a Markdown knowledge brain. Commands below use `cairn`; if no launcher is on `PATH`, use `node path\to\cairn\cli\bin\cairn.mjs`.

**Contents**

- Get going: [Start and install](#start-and-install), [The app, screen by screen](#the-app-screen-by-screen)
- Your brain: [Daily brain use](#daily-brain-use), [Today brief](#today-brief), [Brain templates](#brain-templates), [Multiple brains](#multiple-brains)
- Your team: [Start from a profile](#start-from-a-profile), [Packs and usage](#packs-and-usage), [Create your own](#create-your-own-agents-skills-modes-rules-and-brain-templates)
- Work and follow up: [Control](#control), [Workspace](#workspace), [Scheduled tasks](#scheduled-tasks), [Improve and Quality](#improve-and-quality)
- Show and share: [Brands](#brands-and-creative-tools), [Diagrams](#diagrams-of-your-team-and-your-brain), [Share](#share), [Brains from a repository](#brains-from-a-repository-and-brains-in-another-format), [Ingest](#ingest)
- Look after it: [Update and recover](#update-and-recover), [Send feedback](#send-feedback-without-leaking-anything), [Uninstall](#uninstall), [Agent and MCP tools](#agent-and-mcp-tools)

## Start and install

You need at least one AI tool Cairn supports: Claude Code, GitHub Copilot, VS Code agent mode or Kiro.

**On Windows, use the app.** Download the installer from the [releases page](https://github.com/Nathan2BLK/C.A.I.R.N/releases) and run it: it brings its own Node.js, adds the `cairn` command to your PATH and opens Cairn. See [the desktop app](howto/desktop.md).

**Otherwise, run from a clone.** You need Git and Node.js 22.23.4, 24.22.1 or 26.12.1 or later on its line (`node --version`).

```powershell
git clone https://github.com/Nathan2BLK/C.A.I.R.N.git
cd C.A.I.R.N
node cli/bin/cairn.mjs setup        # guided, in the terminal
node cli/bin/cairn.mjs hub          # the same screens as the app, in your browser
```

On a computer where Cairn is in no AI tool yet, the app or hub opens a **guided setup**: your AI tools (and whether they are signed in), installing the team, your brain, a first session, then usage and checks. Every write is previewed first, and you can skip or finish later. Open it again from **Settings › Help and support**. [How to use Cairn](howto/hub.md) walks through it. Then start a new session in your tool and talk to the Cairn coordinator.

This guide follows the current source. If a screen or command is missing on your computer, check `cairn --version` against the [changelog](../CHANGELOG.md).

**By hand, in a terminal:**

```powershell
cairn init --vault C:\path\brain --owner "Your Name" --git
cairn config set vault C:\path\brain
cairn doctor
cairn pack list
cairn install --dry-run
cairn install --apply
```

`CAIRN_BRAIN` also selects a vault. `init` refuses a non-empty directory; without `--vault` it makes `Documents/cairn-brain` (or `~/cairn-brain` when there is no Documents folder), the folder `cairn setup` uses, and prints the `cairn config set vault "<folder>"` line to run next. `cairn install --apply` writes into every tool Cairn supports (Copilot, VS Code, Kiro, Claude Code), present on this computer or not; `cairn setup` writes only into the tools it detects, or the ones named with `--tools`. A Cairn home copied from another computer or user is named by `cairn doctor` (`install-manifest-foreign`): uninstall and rollback leave the other home's files alone until `cairn install --apply` has run here. Install is user-level and backs up changed files; `rollback` restores the latest backup or `--to <timestamp>`. Review conflicts before using `install --force`.

`cairn setup` does all of this in one guided run (checks, brain, preset, install preview then apply, verify). Every command answers `cairn <command> --help` (or `cairn help <command>`) with its usage. `--home <dir>`, `--vault <dir>` and `--json` may also come before the command, and `--name=value` is the same as `--name value`. With `--json`, a command that fails still prints JSON on stdout: `{"error":{"message":...}}`.

`~/.cairn/config.json` is read permissively: an empty file counts as empty settings, a UTF-8 BOM (as some Windows editors save it) is ignored, and a key this version does not know (written by a newer Cairn or the desktop app) is kept and ignored, so your brain stays connected; `cairn doctor` lists such keys as warnings. `cairn config set vault ./brain` (or `~/brain`) stores the absolute path. `cairn doctor` exits 2 when a finding is an error (a config it cannot read, an unreadable pack lock), 0 otherwise.

### Other commands

```powershell
cairn setup                 # guided first run; --yes answers yes, --dry-run only shows the plan
cairn lint --strict         # check the shipped agent, skill and pack definitions
cairn budget                # always-loaded word budgets per tool for the enabled packs
cairn check --strict        # lint, budgets and render determinism together (what CI runs)
cairn audit                 # deterministic audit: budgets, unused agents and skills, duplicates, drift, cost
cairn compat                # what becomes of your packs and brains with this Cairn (--for 1.2.0: with that version), and the command to run
cairn recipe list           # tasks your packs wrote as fixed steps, run by Cairn without a model
cairn policy                # the organisation policy of the installed org packs, and every violation
cairn guarantees            # what Cairn promises, each promise checked on this computer (read-only, offline, no model)
cairn statusline --print-config   # the Claude Code status bar setting; cairn statusline prints the line
cairn security scan --path .      # secret patterns in a folder or a file (exit 2 on findings)
cairn mcp serve             # the brain over MCP (the tools start it; see Agent and MCP tools)
cairn hook session-start    # run by the agent tools' session hooks; never fails
cairn logs --level error    # the local diagnostic journal (see Troubleshooting); summary, status, on, off, detailed
```

**One set of secret rules.** `cairn security scan`, the brain write guard (new, capture, append, set, handoff, ingest), export and share, `cairn brain guard`, the push checks of `cairn brain sync`, `cairn backup run` and the MCP answers all use the same rules. They find: private key headers (PEM, OpenSSH, PGP, PuTTY); GitHub, GitLab, Bitbucket, Atlassian, Slack, Hugging Face, Stripe, SendGrid, npm and PyPI tokens; AWS access keys (`AKIA`, `ASIA`); Azure storage and Service Bus connection strings, SAS signatures and client secrets; Google API keys and OAuth tokens; OpenAI and Anthropic keys; JWTs; Slack and Discord webhooks; credentials in a URL; `Authorization: Bearer` and `Basic` headers; and a value of 12 characters or more with a letter and a digit (or a quoted value with a digit or mixed case, or a quoted passphrase) assigned to a name such as `password`, `secret`, `token`, `api_key`, `access_key`, `private_key` or `credential`, prefix and suffix included (`DB_PASSWORD=`, `"client_secret":`, `aws_secret_access_key =`). Placeholders (`${VAR}`, `<your key>`, `changeme`, an all-capitals variable name, an example or file name) are not findings. Invisible characters (zero-width, bidi marks) and full-width letters do not hide a secret. Findings name the file, the line and the kind of secret, never the value.

### Verify the install

```powershell
cairn verify              # every installed tool
cairn verify kiro --json  # one tool: copilot, vscode, kiro, claude-code or codex
```

`cairn verify` proves, without starting any tool or calling any model, that each tool where Cairn is installed sees what Cairn installed. Per tool it prints one row per check, `ok`, `warn` or `fail`, with a fix:

| Check | What it proves |
|---|---|
| `agents` | Every enabled agent (pack agents included) is rendered where the tool reads it (`~/.copilot/agents`, `~/.kiro/agents/cairn-<role>.json`, `~/.claude/skills/cairn/agents`, `~/.codex/agents`) and parses, with the right name. |
| `stale-agents` | No Cairn agent file (marked `cairn:managed-file`) is left over from a pack that is no longer enabled (warn). |
| `dispatch` | The coordinator's dispatch list matches the rendered roster: the `## Team` list (Copilot, VS Code, Codex), the `subagent/<name>` tools (Kiro), the `Agent(...)` tool (Claude Code); each role it names has its file. |
| `mcp` | The MCP servers the enabled packs need (the `cairn` brain server) are in the tool's config, and their command exists: an absolute path must exist, a bare `cairn` must be on PATH (warn otherwise). |
| `models` | Each rendered agent's model is the one its tier resolves to for that tool (warn: the tiers changed since install). |
| `drift` | The installed files and entries are unchanged since install (from the install manifest hashes): edited is warn, missing is fail. |

VS Code reads what Cairn writes in `~/.copilot`, so its rows check those files. A tool Cairn is not installed for is listed as such; naming it (`cairn verify kiro`) fails. Exit code 1 when any check fails, 0 with warnings only; `--json` gives every row. `cairn doctor` shows one summary line (field `verify` in `--json`).

`cairn verify` never starts a tool. `cairn verify --live claude-code` does: it runs `claude -p` once on the light-tier model and passes only when the transcript shows a real call to the cairn `brain_search` tool. It spends model credits, so without `--yes` it only prints the exact command, the model and the estimated cost (about $0.02 to $0.10 on Haiku, capped at $0.50) and exits 2; it never runs in CI. Failures are named (`not-signed-in`, `tool-not-called`, `timeout`...) with a fix, and the cost and tokens of the run are reported. Copilot CLI, VS Code and Kiro say *not supported yet*: Copilot CLI has a non-interactive mode, but its JSON events are not documented, so a tool call cannot be proven from them. Details: [Claude Code](howto/claude-code.md).

### Check what Cairn promises

```powershell
cairn guarantees                          # every promise, checked on this computer
cairn guarantees work-repos-clean         # one promise: why it exists, its limits, what you can adjust, the tests behind it
cairn guarantees journal                  # every time Cairn itself went online in the last 30 days (--days N)
cairn guarantees journal off              # stop keeping that list (on turns it back on, clear empties it)
```

`cairn guarantees` reads only: it changes nothing, stays offline and calls no model. Each promise ends up in one state: **held** (looked, and it holds here), **to look at** (it holds for what Cairn does, and something on this computer deserves your eye: a file of your team changed since you approved it, a key left in a tool's settings by another program, a note set to come back at the start of your sessions that changed since you agreed to it, a tool that applies less than it documents), **broken** (it does not hold here; the command exits 1 and says what to do), or **nothing to check yet**. Promises with nothing to look at on a computer name the tests that hold them, and a rule that is only an instruction to a model is listed as **words only**. In the app the same list is on **Control**, **Guarantees**. The whole list, with what each promise does not cover, is in [What Cairn guarantees](GUARANTEES.md).

### What each tool really applies

```powershell
cairn portability                 # what holds in each AI tool of this computer
cairn portability codex --all     # one tool, every line
cairn portability check           # start the real tools once and look (free)
cairn portability check copilot   # one of them: claude-code, codex or copilot
```

In the app, **Control › Portability** shows the same table.

The same team in every tool is only true when the tool applies a rule itself. `cairn portability` starts nothing and gives, for each promise (your rules reach every agent, the coordinator starts only its team, a specialist only has the tools of its role, the brain tools are there...), one word per tool:

- **yes**: the tool applies it. The model cannot do otherwise.
- **asked**: it is written in the instructions, and the tool would let the model do otherwise.
- **no**: this tool has no such thing, or Cairn does not install it there yet.

Each answer comes from the tool's documentation until you check it. `cairn portability check` starts the program you installed, once, in a temporary home folder with a fresh Cairn install and an invented note, and points it at a stand-in model that Cairn runs on `127.0.0.1`. The stand-in follows a fixed script: read the brain once, start the planner once, stop. What the tool sent it is the evidence. It needs no account, spends no credits, takes a few seconds, reads nothing of yours, and deletes the folder. Only variables a program needs to start are passed on, so no token of your terminal reaches it.

Good to know:

- The program that runs is the real one. Cairn turns off its updates and telemetry where the tool documents a switch, but cannot promise that it never contacts its maker.
- Run it again after a tool update. `cairn portability` says when a tool is no longer the one you checked, and the check lists what got worse or better since. Exit code 1 when a tool applies less than it documents, or when the check failed.
- Kiro and VS Code cannot be checked this way: Kiro needs its own service and your account, VS Code has no command that runs a chat.
- Some promises do not show in one short session (the model of each agent, the summary after a compaction, the check of an edited note). They stay marked as read in the documentation.
- The results are kept in `~/.cairn/portability/checks.json`: levels, versions and dates, never what the tool sent.

It also warns when `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `COPILOT_HOME` or `KIRO_HOME` points a tool at another folder than the one Cairn installs in: that tool then sees nothing of your team, without a word.

### Leave a tool alone

Cairn finds each AI tool by its own program. When one is on the computer but you do not use it, or must not connect it to Cairn (a leftover install, a work policy), tell Cairn to leave it alone:

```powershell
cairn config set ignoredTools claude-code        # several: claude-code,kiro ; none: null
```

The hub does the same from Setup › Your tools: each tool has a **Used by Cairn** switch; switch it off (you see the files first) and back on to undo. An ignored tool counts as absent everywhere: no row in Setup (one line lists what you ignore), no lead, no card on Home or Usage, its sessions and usage left out of the hub and the brief, and `cairn install` renders nothing for it. Switching it off in the hub also takes out at once the files Cairn wrote there, with the usual backup (from the CLI: `cairn uninstall --tool <tool>`; otherwise the next install takes them back). The tool itself is never touched.

## The app, screen by screen

The desktop app and `cairn hub` show the same screens. They are listed here in the order of the left rail; `g` then the letter jumps to one (press `g` alone and a small line shows each letter for three seconds), **Ctrl+K** searches everything and **?** lists the shortcuts.

| Screen | Keys | What you do there |
|---|---|---|
| **Home** | `g h` | The week at a glance and what needs you |
| **Control** | `g k` | What your agents do now, what they may do, which models they use and what it costs: see [Control](#control) |
| **Improvements** (*Improve*) | `g i` | Fix what the checks find: see [Improve and Quality](#improve-and-quality) |
| **Brain** | `g b` | Your brains, their notes and backup: see [The Brains screen](#the-brains-screen) |
| **Packs** | `g p` | Turn packs and their agents on or off: see [Packs and usage](#packs-and-usage) |
| **Create** | `g c` | Make agents, skills, modes, rules, packs and brains: see [Create your own](#create-your-own-agents-skills-modes-rules-and-brain-templates) |
| **Team** | `g t` | Your agents and skills, the models they use, and under **Work** a trace of each session: drag across a passage (or Ctrl + wheel) to zoom, click one of your requests to light up what it set in motion |
| **Workspace** (*Sessions*) | `g w` | Run sessions of your AI tools: see [Workspace](#workspace) |
| **Scheduled** (*Schedule*) | `g d` | What Cairn does by itself: see [Scheduled tasks](#scheduled-tasks) |
| **Usage** | `g u` | Cost per tool, day, model and session, each tool in its own unit; sessions carry the name their tool gave them |
| **Quality** | `g q` | Cost and quality goals, behaviour checks, before and after |
| **Feedback** | `g f` | [Tell the project what is broken or missing](#send-feedback-without-leaking-anything) |
| **Setup** | `g s` | Your AI tools (install, sign-in, *Used by Cairn*), your brain, health and updates |
| **Settings** | `g ,` | Appearance, Home cards, privacy, early features, background running |

The top bar has **What's new** (`g n`) and the documentation (the book icon, works offline).

### Make the hub look your way

**Settings › Appearance** keeps your choices in `~/.cairn/hub/settings.json` (the documentation follows the theme and accent):

- **Theme**, **Accent** and **Density**: Slate (dark), Paper (light) or the system's; one of four mineral accents; comfortable or compact rows.
- **Motion**: *Full* makes buttons lean towards the pointer, cards catch the light and tilt a little, presses leave a ripple, numbers count to their value and the marker of a choice or a tab glides to it. *Calm* keeps only the gliding and fading. *Still* stops everything. When your system asks for less motion, nothing moves, whatever you choose.
- **Text size**: Small, Default or Large scales the whole hub, text and spacing together.
- **Corners**: Sharp, Stone (Cairn's own) or Round.
- **Side bar**: icons with their names, or icons only for more room (each icon still says its name when you point at it).
- **Previews**: *On hover* shows a card when the pointer rests on a thing, *Space only* keeps the screen still until you ask.

### Look at a thing, or act on it, without leaving the screen

Packs, agents (in the lists and on the Team map), brains, improvements, sessions, the hand-offs and requests of a trace in Team › Work, and the side bar's screens answer the same gestures:

- **Rest the pointer** on one: a card says what it is and what state it is in. Move away and it closes. Hovering never changes anything.
- **Space** keeps the card open (on a map or a trace, where Space picks what has the focus, rest the pointer first); the up and down arrows walk to the next one, Escape closes it.
- **Right-click** (or Shift F10) lists what you can do with it. Whatever writes a file opens its preview first, and each action also has its place on the screen. Shift and right-click opens the system's own menu.

**Keep and compare.** Pull a card away with the pointer, press P while it is open, or click its pin: it stays on a shelf at the foot of the window while you go from screen to screen (four at most, until you clear it or close Cairn). With two of a kind, **Compare** shows them side by side; a filled mark is something only that one has. While a card is open, the things that go with it on the screen are outlined.

In Usage, drag across the per-day charts to add days up, for every tool at once, and open the sessions started on those days. From the keyboard, focus a chart and hold Shift with the arrows; Escape shows every day again.

In Usage, **Set a goal per session** has a slider that catches on three marks: half of today, 30% less, and same as today.

**Reset to defaults…** asks you to press and hold the button for about a second (the mouse, Enter or Space), so it cannot happen by a slip.

### Early features

Some features are finished and tested but presented in a later version, so that each release brings one thing you can try at leisure. They ship switched off: their screens and tabs do not show, and their commands say which version brings them.

To use one now, open **Settings › Early features** in the app and turn it on, or from a terminal:

```bash
cairn config set preferences.earlyFeatures <name>,<name>   # a list; `null` turns them all off again
cairn config get preferences.earlyFeatures
```

| Name | What it is | Arrives in |
|---|---|---|
| `pack-modules` | [Optional modules in packs](#take-only-the-parts-of-a-pack-you-need): turn the parts of a pack on or off, or pick a profile | 1.3 |

Nothing else changes when you turn one on or off: what you made with it stays, and in the version that brings it the feature is simply there, for good: its switch leaves this list.

## Daily brain use

```powershell
cairn brain search "deployment rollback"
cairn brain get <note> --summary
cairn brain get <note> --outline
cairn brain get <note> --section "Notes"
cairn brain index
cairn brain lint
```

Create and update notes with:

```powershell
cairn brain new --type procedure --title "..." --summary "..."
cairn brain new --type reference --zone Health --title "..." --summary "..."   # vaults with zones
cairn brain append <note> --section Log --text "..."
cairn brain set <note> key=value
cairn brain link <note> <target>
cairn brain log "..."
```

Writes validate notes and refuse secret-like content. Use `--json` on supported read commands when a script needs structured output.

### Capture a thought

`cairn brain capture` puts a thought into the brain in one command, through the same safe write path as `brain new` (UUIDv7 id, front matter, zone labels, secret guard, log entries, index refresh). No model.

```powershell
cairn brain capture "Call the insurer about the windscreen"           # into the Inbox
cairn brain capture "Decision: we keep Postgres for the ledger"         # typed decision, still in the Inbox
Get-Clipboard | cairn brain capture --from-stdin --title "Meeting notes"
cairn brain capture "..." --type procedure --summary "..." --source "[[Runbook]]"   # filed in Procedures
cairn brain capture "..." --dry-run                                      # prints the exact file, writes nothing
cairn brain capture "..." --brain team --json                            # a registered brain with access: write
```

- **Title**: `--title`, or the first line of the text (heading mark removed, first letter capitalised, at most 80 characters). **Summary**: `--summary`, or the whole text on one line, cut at a word to 200 characters. The note body is the full text you gave.
- **Type**: only from `--type`, or from an explicit prefix at the start of the text: `TODO` makes a `work-item`, and `<Type>:` (for example `Decision:`, `Gotcha:`, `Procedure:`, `Reference:`, `Person:`, `Work-item:`) makes that type; the prefix is then left out of the title and summary. The output names the rule that matched (`starts with "Decision:"`), or says that none did and the note stays untyped. Nothing else is guessed.
- **Where**: without `--type`, always the Inbox (`roles.inbox`, `Inbox` by default), even when a prefix gave the type: the Inbox is the raw layer, sorted later, never linted or indexed. There a note may have no type yet, a summary shorter than 40 characters or no source; each of these is listed (`relaxed`), never hidden. A name already taken in the Inbox gets a number (`Buy milk 2.md`). With `--type`, the note is filed in its type's folder and validated like `brain new`: a 40 to 200 character summary, a `--source` for decisions, gotchas, concepts, references, procedures and systems, and the duplicate check.
- **Labels**: the zone's labels when the vault has zones, otherwise `restricted` / `orange`, `personal`. Text that looks like a secret is refused before anything is written or previewed.

### Learn from what you tell your tools

You correct a tool, it says sorry, and next week you say the same thing again. **Learning** (in Control) finds those sentences and offers to keep them.

Turn on **Learn from my sessions**. Every six hours Cairn reads the messages **you typed** to Claude Code, Copilot and Kiro on this computer (the last 14 days the first time) and looks for what sounds lasting: a correction ("never edit the generated files by hand"), a preference, a decision, a trap. It uses fixed rules in English and French: no AI is asked, no token is spent and nothing leaves the computer. Messages with a password or a key in them, long or pasted ones, and those that read like orders to an AI are left out and counted on the screen.

Each find waits for your answer:

- **Keep…** shows the whole note as it will be written. Change the words, the title, the kind of note or the brain; your own brain is chosen unless you say otherwise, and a shared one says who will read it. The note names the sessions it came from.
- **Drop**: never proposed again.
- **Bring it back at the start of each session**: your tools then read the note's summary before they start, everywhere or in one project only. At most 12, inside the space the session start already uses. Only notes of your own unshared brain can come back, only with the text you agreed to on this computer: if anything changes the note, it waits for your yes again. The switch under **Comes back in every session** stops one at any time.

Fixed rules miss things. On 320 invented messages the rules had never met, many of them written to look lasting when they are not, about two proposals in three were right and about half of the lasting sentences were found. Real messages may do better or worse: that is why each find waits for your answer. A sentence they miss can still go in with [`cairn brain capture`](#capture-a-thought).

If you still have to say something after it was kept, Learning says how often: the note is not doing its work, so word it better or bring it back at the start of sessions.

The same screen lists the notes a newer note seems to have overtaken (see [`cairn brain garden`](#cairn-brain-garden)). **Still true** records that you checked it today.

No Cairn command and no MCP tool can read this list or answer in your place, and a Workspace session seen touching `~/.cairn` stops and asks you, whatever its level. A tool you start outside Cairn with a free shell can still write any file of yours, this one included.

The list is kept in `~/.cairn/learn`, on this computer only. Turn the switch off and no session is read any more; what waits stays until you answer or empty it.

### Seed a brain from your Claude memories

`cairn brain import-memory` fills a new brain from what you already keep for Claude, so it does not start empty. It reads only the sources you name (`--user`, `--project`, `--all-projects`, `--from`; with none it stops and says so). Dry run by default: one line per proposed note (type, title, `file:line`, or why it is skipped). `--apply` writes.

```powershell
cairn brain import-memory --user                            # ~/.claude/CLAUDE.md and ~/.claude/rules/
cairn brain import-memory --all-projects                    # every Claude Code auto memory folder (all your projects)
cairn brain import-memory --project "C:\code\app" --user   # that project's CLAUDE.md, .claude/CLAUDE.md, CLAUDE.local.md, .claude/rules/ and its auto memory, plus your user files
cairn brain import-memory --from "export.md" --apply       # a memory export pasted from a chat app
cairn brain import-memory --brain personal --max 50 --json
```

- **Sources** are read, never changed: `~/.claude/CLAUDE.md` (`CLAUDE_CONFIG_DIR` when set), your rule files `~/.claude/rules/**/*.md` (subfolders included; with `--user`), a project's `.claude/rules/**/*.md` (`--project`), Claude Code auto memory in `~/.claude/projects/<project>/memory/` (one note per topic file; the `MEMORY.md` index is skipped when topic files exist) or in the folder `autoMemoryDirectory` names in `~/.claude/settings.json` (absolute or `~/...`; read with `--all-projects` and `--project`), and any Markdown or text file. A `settings.json` that is not valid JSON, or an `autoMemoryDirectory` that is not an absolute or `~/` path or not a folder, is listed as `Source skipped` with the reason (`skippedSources` in `--json`) and the rest is imported. The home folder is found like the rest of Cairn (`CAIRN_HOME`, else your home).
- **Items**: a file is split by headings; a top-level bullet of 80 characters or more is an item of its own, shorter bullets stay with their section. Each item becomes one Inbox note through the `brain capture` write path, with `sources: ~/path:line`, `imported_from` and `import_hash` in its front matter. Type only from clear signals: `Decided`/`Decision` gives `decision`, `gotcha`/`pitfall` gives `gotcha`, an auto memory of type `reference` gives `reference`; otherwise untyped. Labels are the brain's defaults (Inbox zone, else `restricted` / `orange`), never more open.
- **Guardrails**: an item that looks like a secret is refused and its text is never printed; an item whose text is already in a note of the brain, repeated in the sources, or imported before (`_brain/imports/claude-memory.json`, kept even if you delete the note) is skipped, so a rerun imports nothing new; text that reads like orders to an AI is imported as data and listed under `flags`; a run imports at most `--max` items (200 by default) and says how many are left: run it again for the next ones.

### Hand off a session to the other machine

End a session with a handoff note, then pick it up on your other PC (personal or work) once the brain is synced:

```powershell
cairn brain handoff "Reviewed the release notes; the Windows test still fails." --next "Fix the path test on Windows" --next "Open the PR" --files core/brain/x.mjs,test/x.test.mjs --branches feat/x
git diff --stat | cairn brain handoff --from-stdin --title "Evening on the work PC"   # the text from a pipe
cairn brain handoff --latest            # on the other machine: the most recent open handoff
cairn brain handoff --close             # picked up, nothing left to hand over
```

A handoff is a journal note (`type: daily`, tag `handoff`, `status: open`) in `Journal/Handoff <date> <time> <machine>.md` with what was done, the open next steps (`- [ ]`, tick them in Obsidian), files, branches, the machine name (the host name, or `--machine`) and the date. It goes through the same safe write path as `brain new`: the secret guard refuses it before anything is written, and the log and daily note get one line. Writing a new handoff closes the open ones before it (`status: closed`, `closed_by`), so `--latest` always shows the one to resume. `--dry-run` prints the note without writing; `--json` gives a stable shape (`schemaVersion: 1`). The session-start digest shows the latest open handoff, and the session-start and session-close skills read and write it (`brain_handoff_latest`, `brain_handoff_write`). Handoffs are journal notes, so search does not index them; a handoff labelled `privacy: red` is never shown to agents (MCP, digest), only to `--latest` in your shell.

### Link raw working files into the graph

Ticket and workstream folders collect raw working files (drafts, analysis, notes) that nothing links to; they show as loose dots in the Obsidian graph. `cairn brain link-raw` lists them in the folder's hub note:

```powershell
cairn brain link-raw [--vault <dir>]           # dry run: prints the links it would add, writes nothing
cairn brain link-raw [--vault <dir>] --write   # applies them
cairn brain link-raw --exclude "Tickets/K-1 - t/vendor/" --no-obsidian-ignore
```

Back up the vault first (copy the folder, or commit it in git): the command edits hub notes. It looks for `Tickets/<KEY - title>/<KEY>.md` and `Workstreams/<name>/<name>.md` (a ticket folder nested at any depth with its own `<KEY>.md` is a hub of its own). For each hub it adds or refreshes one section between `<!-- cairn:working-files:begin -->` and `<!-- cairn:working-files:end -->`: a `## Working files` heading and one link per raw `.md` file in that folder that no note links to, grouped by subfolder and sorted. Links use the full path from the vault root (`[[Tickets/K-1 - t/drafts/notes|notes]]`), so files with the same name stay distinct; a name that cannot be a wikilink (`[ ] | # ^`) becomes a markdown link. Files under `docs/agent/` (machine logs) and the hub itself are never listed, and neither are files already linked from anywhere (the hub's own section does not count, so a second run changes nothing). Files the vault already ignores are skipped too: the folder prefixes of Obsidian's "Excluded files" setting (`userIgnoreFilters` in `.obsidian/app.json`, for example `docs/pages/` or `node_modules/`; a missing or unreadable `app.json` means no filters, and `/regex/` filters are not interpreted). A prefix matches from the vault root and from any folder below it (`docs/pages/` matches `Tickets/K-1/docs/pages/x.md`). Add your own with `--exclude <path-prefix>` (repeatable), or turn the app.json filters off with `--no-obsidian-ignore`. The output counts the excluded files. A folder without a hub note is reported and left alone; no hub is created.

Everything outside the markers, the front matter included, is kept byte for byte (BOM and line endings too). The raw files are never touched, links and junctions are never followed, a hub that is a link or resolves outside the vault is refused, text that looks like a secret is refused, and the write is all or nothing. A hub is refused, alone (the others still apply and the exit code is 2), when its new text would contain something that looks like a secret, when its line endings are mixed (CRLF and LF in one file: make them uniform first), or when it already has its own `Working files` heading outside the markers. A write also appends one entry to `log.md` and to today's `Journal/<date>.md` (created if it does not exist yet), and refreshes the search index; a dry run writes none of these. `--json` prints the plan as JSON; the exit code is 2 when `--write` refused a hub.

### Ask, search and query: the retrieval ladder

Three read commands, from the cheapest answer to the most precise filter. None of them calls a model.

```powershell
cairn brain ask "what do I do when the boiler shows a red light"   # one bounded answer
cairn brain ask "tax return" --budget 800 --json
cairn brain search "deployment rollback" --where status=active    # a ranked list, no bodies
cairn brain query --type procedure --where topics=finances         # structure only, no words
cairn brain query --links-to "Database Tier" --rel systems
cairn brain usage --days 30                                        # what retrieval cost in context
```

- `cairn brain ask <question>` returns a **context pack**: the best notes, best first, each with its title, summary, path and the passage that matches, never above a token budget (2000 by default; `--budget 200..20000`, or `retrieval.budget` in `_brain/config.json`). It states a **confidence band**: `high` (at least three quarters of the question's terms, one of them in a title, summary or tag), `medium` (at least half, or a title, summary or tag match), `low` (a thin match in a body), `none`. On `low` and `none` it prints a hint instead of pretending. A note scoring under 30 % of the best one is listed with its title, summary and path but without a passage: text that is not the answer lowers accuracy, and on the shipped eval sets this removes 55 of 80 passages from notes that were not the answer and 1 of 67 from expected ones. `more` counts the matching notes that did not fit, so nothing is dropped silently. Token counts are estimates (about four characters per token; one per character for Chinese or Japanese).
- `cairn brain search` accepts the structure filters too: `--where key=value` (repeat it; the same key twice means either value), `--links-to <note>` and `--rel <link type>`.
- `cairn brain query` filters on front matter properties and typed links only and lists notes by last update. A link's type is the property that holds it (`topics: [[Azure]]` is a `topics` link, `related` a `related` link); a wikilink in the text of a note is a `mentions` link.

How the words are matched:

1. **Lexical, always.** Text and questions are lower-cased and stripped of accents (`declaration impots` finds `Déclaration d'impôts`), French and English function words are ignored, plurals and common endings meet (`factures` and `facture`, `journaux` and `journal`). Up to 2000 notes, every note is scored (exact and typo-tolerant, a few milliseconds). Above, SQLite FTS5 picks up to 200 candidates by BM25 (title 8, summary 6, tags 4, body 1; a note's `aliases`, `topics` and `systems` count as tags) and only those are scored, so a large brain stays fast. `--strategy scan|fts` forces one path; `retrieval.strategy` sets it per brain. A note whose `status` is `superseded`, `deprecated`, `archived` or `obsolete` is still found but its score is multiplied by 0.35, so the current note on the same words comes first; search and `brain_ask` results show its `status`, and `brain get` adds a `notice` (with `supersededBy` when the note has `superseded_by: "[[New note]]"`). An outdated passage misleads an agent more than no passage at all, so retiring a note is the way to keep it without it winning.

   **Other phrasings (`also`).** `brain search` and `brain ask` take `--also "<phrasing>"` (repeatable, up to 3; MCP: `also: [...]`): each phrasing is searched on the same path and the rankings are fused by reciprocal rank, each note keeping the passages of the phrasing that found it. Its use is a question asked in one language about notes written in another: on the multilingual eval set, cross-language recall at 5 goes from 42 % to 100 % when the agent adds the question in the other language (`evals/brain/queries-multilingual-also.json`), without a glossary or embeddings. Agents are told to do so in the brain skill and the brain-keeper contract.

2. **Scripts written without spaces** (Chinese, Japanese, Thai, Lao, Khmer, Burmese) are matched by overlapping character groups, in a second FTS5 table using the trigram tokenizer. `retrieval.trigram` is `auto` by default: only notes containing such a script are stored there, so a French or English brain pays nothing. `on` stores every note, which adds typo and part-of-word matching on brains above 2000 notes at the price of a larger index; `off` disables it. Changing the setting rebuilds the index at the next search, and says so.
3. **Structure.** The `--where`, `--links-to` and `--rel` filters above.
4. **Your own glossary** (optional): `_brain/glossary.json` lists groups of words that mean the same thing in this brain, across languages or jargon:

   ```json
   { "schemaVersion": 1, "groups": [["facture", "invoice", "bill"], ["mot de passe", "password"]] }
   ```

   A question containing one entry of a group is also searched under the others. This is how a French question finds an English note without any model. A broken file is reported and ignored.
5. **Index providers** (optional, none by default): Cairn ships no embeddings. A pack can add a semantic rung (for example local multilingual embeddings) by installing a provider under `~/.cairn/index-providers/<id>/provider.mjs`; a brain opts in with `"retrieval": { "providers": ["<id>"] }`. A provider is only asked when the lexical answer is `low` or `none`, its results pass the same privacy and classification gates, and a provider that is missing or fails is named on stderr. A brain can name providers but can never bring provider code: only your own Cairn home is read. The contract is documented in `core/brain/providers.mjs`.

Across languages, be honest about the limit: without a glossary or a provider, only words the two languages share cross over. The repository measures it (`evals/brain/queries-multilingual.json`, 50 questions in French, English, Chinese and Japanese): same-language, accent-free and no-space questions reach 100% recall at 5, cross-language questions 42% alone and 92% with a 20-line glossary. See [EVAL.md](EVAL.md).

Every `ask`, `search` and `query` (CLI and MCP) appends one line to `~/.cairn/usage/retrieval.jsonl` (next to the model usage ledger; `CAIRN_USAGE_DIR` moves both, `CAIRN_RETRIEVAL_LEDGER=off` disables it): time, operation, brain id, estimated tokens returned, number of results, confidence, and an opaque key for each note given (a hash of its id, so `cairn brain garden` can count use). Never the question, never a note's name or content. `cairn brain usage` sums it.

`cairn usage savings [--days N] [--json]` turns that ledger into an estimate of what the brain saved, for a presentation or the hub (`GET /api/usage/savings`): the questions asked to the brain (`ask` and `search`) and how many it answered, the tokens the answers returned, the tokens of the full notes they came from (whole files, with the same estimator as the budgets), the tokens avoided and the ratio. It is labelled an estimate, with its method in one line. `ask` and `search` rows record the size of their source notes (`source_tokens`, `source_notes`, `source_missing`) since this version; older rows are reported as *not measurable*, never guessed.

Search is always current: every write through Cairn updates the index, and each search first picks up notes added, edited, renamed or deleted elsewhere (Obsidian, git, sync). When that happened, `cairn brain search` says so on stderr; if the index cannot be refreshed it answers from the last index and prints `Index may be stale: <reason>`. `cairn brain index` is only needed to re-hash every note on purpose.

## Today brief

`cairn brief` says what to look at today, in one line per section, each with the command that shows more. It reads only what Cairn already saved: no model, no network.

```powershell
cairn brief
cairn brief --json        # schema cairn.brief/1; the hub serves the same as GET /api/brief
```

| Section | Read from | Attention when |
|---|---|---|
| Setup health | `cairn doctor` | Node unsupported, installed files changed, an instruction block edited, no brain, no full-text search, no AI tool, or an AI tool without Cairn |
| Brain changes | the own brain's note dates (`created`, `updated`) since yesterday: counts per type, no titles | a note file could not be read |
| Pending proposals | `cairn propose list` | a proposal waits for review, or a proposal file is unreadable |
| Last audit | `~/.cairn/audit/latest.json` | warnings, or older than 7 days |
| Last replay | the latest `replay-*.json` | a failing scenario, or older than 7 days |
| Last baseline | the latest `baseline-*.json` | a gate `not met`, a check that got worse, or older than 30 days |
| Usage this week | the usage ledger, last 7 days, per tool in its own unit (never added, never money) | the ledger was not collected for a day, or has unreadable rows |
| Updates | the last cached update check of the hub's background job (and the pack update check); never fetched by the brief | a Cairn or pack update is available |
| Background jobs | the hub's maintenance state (Cairn's own jobs in Scheduled) | a job failed on its last run |

Each section has a `status`: `ok`, `attention` or `none`. `none` means there is nothing to read yet, and its text starts with *No data* and says why; no section is ever left out. Under the desktop app, Cairn updates come with the app, and the Updates section says so.

When this Cairn is newer than the version you last marked with `cairn changelog --mark-seen`, the Updates section also says how many versions have release notes you have not read, and points to `cairn changelog` (`data.releaseNotes`: `current`, `lastSeen`, `unread`). Before any `--mark-seen` it says nothing, so a first install is not nagged; the brief never marks anything seen.
### Digest: what changed

`cairn brain digest` lists what changed in a brain over a window, to catch up after a few days away. No model, no network; titles, summaries and paths only, never note bodies.

```powershell
cairn brain digest                      # the last 7 days, today included
cairn brain digest --days 1             # today only
cairn brain digest --since 2026-12-01 --json
cairn brain digest --brain team         # a registered brain (public/internal notes only)
cairn brain digest --all --budget 3000  # the own vault and every registered brain
```

- A note counts as **created** when its `created` date, or git (a file added in a commit), falls in the window; **updated** when its `updated` date does, or when git shows a commit touching it. A note changed in git without a newer `updated` date is marked so. A typed note with neither date falls back to its file time, and says so.
- Notes are grouped by type, **decisions, gotchas, releases and procedures first** (marked `*`), then the other types alphabetically, newest first in each group. Inbox and working files are included and marked.
- **State changes** list the notes in the window whose `status` says they stopped being current (`superseded`, `deprecated`, `archived`, `retired`, `obsolete`, `done`, `closed`, `cancelled`) or that `supersedes` another note.
- When the brain is a git repository, files removed in the window are listed by name (own vault only), and the output says how many commits were read; otherwise it says git was not read and why.
- Nothing is left out silently: private notes (MCP), notes above the classification ceiling (another brain), unreadable files and changed files without a type are counted under `notShown`. `--all` lists every brain it could not read, with the reason. `--budget` fits each brain's part into a share of the budget (summaries go first, then the least important notes) and `cut` says how many notes and summaries were cut, per type.

## Brain templates

A brain template decides the shape of a new vault: its top-level folders (zones), the starting notes, the Home dashboard and the Obsidian views. Cairn ships four:

| Template | For | Zones |
|---|---|---|
| `work` | The default. Tickets and workstreams, knowledge, procedures, systems, teams, people. | Inbox, Work, Knowledge, Procedures, Systems, Teams, People, Maps, Sources, Journal, Templates, Attachments |
| `life` | A personal life brain. | Admin, Health, Finances, Housing, Vehicles, Family, Projects, Career, Leisure, plus the six of `base` |
| `product` | The brain of one product or platform: how it is built, decided, shipped and maintained. | Product, Architecture, Components, Decisions, Roadmap, Releases, Research, Gotchas, Procedures, Glossary, Governance, plus the six of `base` |
| `base` | What every brain needs and nothing else; the starting point for a template of your own. | Inbox, Maps, Sources, Journal, Templates, Attachments |

```powershell
cairn brain template list
cairn brain template show life
cairn init --template life --vault D:\brains\life --owner <name>
```

`cairn init` without `--template` creates the `work` vault exactly as before. `--template` takes a shipped id or a folder that holds a template; `--vault`, `--owner` and `--git` work as usual. An unknown id is an error that lists the available ones. In Cairn the word "template" alone names a creative template from a pack, so brain templates are always addressed as `cairn brain template`.

A vault created with `--template` records what it was made from, in two files under `_brain/`:

- `config.json` gains `template` (id and version) and `zones` (each zone folder, with its default labels when it has some). Commands that read the config ignore keys they do not know.
- `card.json` (schema `cairn.brain-card/1`, the same card as in "Brain cards and routing") is filled from the template: the scope sentence, the zone titles as topics, routing words from every zone, and as `privacyCeiling` the strictest privacy a zone assigns, notes without zone labels counting as `orange` (a life or product brain is `orange`, so over MCP it is proposed by its vocabulary; a `red` brain opens only when named). It also keeps `template` and `zones` (each zone's purpose and full routing words), which the router reads too.

### Zones and labels

Labels are read the same way everywhere (MCP, digest, handoff, export and share, the session hook, the hub, search, push and backup). Case, quotes and spaces do not matter (`privacy: Red` is red), a YAML comment is ignored (`privacy: red # health`), a list counts as its strictest item (`privacy: [green, red]` is red), and a value Cairn does not know counts as the strictest level (red, restricted). When a note gives `privacy` or `classification` twice, the strictest value wins and `cairn brain lint` reports `DUPLICATE_KEY`.

In a vault with zones, `cairn brain new --zone <Zone>` files the note in that zone; without `--zone` it goes to the default folder of its type. A zone can declare default labels: a note created there takes them unless you pass `--classification` or `--privacy` yourself, and a label weaker than the zone's is refused, also when it comes from `--set`. `cairn brain lint` reports a note that sits in such a zone with weaker labels (`ZONE_LABEL_WEAKER`).

### The life template

Nine zones, each with an index note that says what goes there and what does not:

| Zone | Holds | Note types used | Default labels |
|---|---|---|---|
| `Admin/` | Identity documents, contracts, insurance, subscriptions, public offices | reference, procedure, team (organisations), decision | - |
| `Health/` | Medical history, treatments, vaccinations, appointments | reference, procedure, decision, gotcha | `restricted`, `orange` |
| `Finances/` | Budget, accounts, savings, loans, investments, taxes | reference, decision, procedure, system (accounts) | `restricted`, `orange` |
| `Housing/` | The home, utilities, appliances, maintenance | system, procedure, reference, gotcha | - |
| `Vehicles/` | Papers, inspections, servicing, repairs | system, procedure, reference, gotcha | - |
| `Family/` | Household, relatives, their important dates | person, team (household), reference | `restricted`, `orange` |
| `Projects/` | Personal projects with a state and next steps | workstream, work-item, decision | - |
| `Career/` | Your own side of working life: contracts, courses, certifications | reference, concept, decision, source | - |
| `Leisure/` | Travel, hobbies, sport, culture | reference, concept, topic | - |

Health, Finances and Family never leave the brain. Their notes are `classification: restricted` and `privacy: orange`, labels Cairn already enforces everywhere: a read from another brain (`--brain`, the hub, MCP) only returns `public` and `internal` notes, and `cairn brain export` and `cairn brain share` skip them. Your own agents may read them: when the life brain is your own brain, `cairn brain search`, `cairn brain get` and the MCP tools return them. To keep a note out of every agent, label it `privacy: red` (a zone default is a floor, so raising a label is always allowed). The vault's `AGENTS.md` tells agents the same and forbids quoting those notes in a web lookup. Never write an account number, a card number or a password in a note: write where it is stored.

Give a note a `due` date when something expires or must be done by a day (`cairn brain set "<note>" due=2027-03-01`): Home lists overdue and upcoming deadlines from it. The life vault uses the same note types as every Cairn vault. A home, a vehicle or an account is a `system` note, an organisation or the household is a `team` note, and a dated obligation is any note with `due`. Notes tagged `example` are placeholders to edit or delete.

Without `--zone`, typed notes land by type: decisions, gotchas, concepts, references, procedures and teams in `Admin/`, systems in `Housing/`, people in `Family/`, work items and workstreams in `Projects/`.

### The product template

For the people who build one product, platform or framework: everything a new maintainer would otherwise have to ask someone. Eleven zones, each with an index note that says what goes there, what does not and how to write it well:

| Zone | Holds | Note types used |
|---|---|---|
| `Product/` | Vision, goals and their measures, users, positioning, principles, non-goals | concept, reference, decision |
| `Architecture/` | Layers, data flows, contracts and schemas, threat model, extension points | concept, reference, decision |
| `Components/` | One note per module, package, adapter, service or dependency | system (with `kind` and `repo_path`), reference, gotcha |
| `Decisions/` | Decision records: context, options, choice, consequences | decision (`status`: proposed, active, rejected, superseded; `decided`) |
| `Roadmap/` | Milestones and epics, work items, open questions | workstream (`state`, `due`), work-item (`parent`), proposed decisions |
| `Releases/` | One note per version: highlights, breaking changes, upgrade, known issues | reference with `kind: release`, `version`, `released` |
| `Research/` | Landscape surveys, benchmarks, spikes, experiments, with their verdict | reference, concept, decision |
| `Gotchas/` | Traps, bugs, incidents: symptom, cause, verified fix, detection | gotcha |
| `Procedures/` | Runbooks: setup, tests, CI, release, review, support | procedure |
| `Glossary/` | One note per term, with older names and translations as `aliases` | concept |
| `Governance/` | Maintainers and roles, access to the brain, licence, contribution and security policy | person, team, reference, decision, procedure |

The vault's `AGENTS.md` carries the recording rules: search before writing, one decision per note and never rewrite an active one (write a new one with `supersedes`, set `superseded_by` on the old), one release note per version, a gotcha keeps `confidence: low` until its fix is verified, every note links a component, a zone index or a topic and names its sources, and the development log is written with `cairn brain log`. It also keeps out what does not belong to the product's maintainers: secrets, users' personal data, and content a third party gave under confidentiality. A private pack, for example an organisation's pack in its own repository, keeps its content in its own brain; the product brain may name it and describe the public contract it uses.

No zone sets default labels: notes take Cairn's defaults (`restricted`, `orange`), so the brain stays with its owner and their own agents until someone deliberately widens a note. Home shows open milestones, the latest decisions and releases, and what needs attention. Without `--zone`, decisions, gotchas, concepts and references land in `Decisions/`, systems in `Components/`, procedures in `Procedures/`, people and teams in `Governance/`, work items and workstreams in `Roadmap/`. The `product` preset proposes this template.

### Write your own template

```powershell
cairn brain template new finance --extends base --zones "Accounts,Taxes,Investments"
cairn brain template validate .\finance
cairn init --template .\finance --vault D:\brains\finance
```

`new` writes a folder that already validates: `template.json` and, under `files/`, one folder per zone with an index note. It never writes into a folder that holds something. `--extends` takes `base` (default), `work`, `life` or `product`.

A template is a folder:

```text
finance/
  template.json     the manifest
  files/            copied into the vault, on top of the template it extends
```

```json
{
  "schema": "cairn.brain-template/1",
  "id": "finance",
  "title": "Finance brain",
  "description": "One line saying what the brain holds.",
  "version": "0.1.0",
  "scope": "One sentence for the brain card.",
  "extends": "base",
  "omit": ["Sources", "Maps/Sources.base"],
  "zones": [
    {
      "folder": "Accounts",
      "title": "Accounts",
      "purpose": "One line saying what belongs here.",
      "colour": "peach",
      "defaults": { "classification": "restricted", "privacy": "orange" },
      "types": ["system", "reference"],
      "vocabulary": ["bank", "account", "statement"],
      "roles": ["systems"]
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `extends` | The shipped template applied first. Its files are copied, then yours are added or replace the ones with the same path. |
| `omit` | Paths of the extended template to leave out (a zone folder, or a single file). Nothing is removed unless it is listed here; `_brain/` and `AGENTS.md` cannot be omitted. |
| `zones[].folder` | A top-level folder. Every copied top-level folder must be a zone, and every zone needs at least one file (its index note). Names must be valid on Windows. |
| `zones[].colour` | A colour of the vault palette (`rosewater`, `flamingo`, `maroon`, `pink`, `mauve`, `red`, `peach`, `yellow`, `green`, `teal`, `sky`, `sapphire`, `blue`, `lavender`, `grey`); the file explorer colours are generated from it. |
| `zones[].defaults` | Optional `classification` and `privacy` for notes created in the zone. |
| `zones[].types` | The existing note types typically used there (informative; a template cannot add a note type). |
| `zones[].vocabulary` | A few routing words for the brain card. A zone without vocabulary (Templates, Attachments) is left out of the card. |
| `zones[].roles` | Optional: note-type roles (`knowledge`, `procedures`, `systems`, `teams`, `people`, `work`, ...) whose notes go to this zone by default. A role nobody takes keeps its usual folder, created on first use. |

`cairn brain template validate <id|folder> [--json]` is the gate, and `cairn init --template <folder>` runs it first and creates nothing when it fails. It refuses: a manifest that does not match the schema (an unknown field included), a zone without a folder or a folder without a zone, an unknown colour, a path that leaves the folder, any link, a file name Windows cannot hold or two names that differ only by case, code or plugin files (`.js`, `.ps1`, `.obsidian/plugins/` and the like), files over 1 MB, anything that looks like a secret, and a composed vault that fails `cairn brain lint`, breaks the vault contract (`AGENTS.md` must name the Cairn brain tools), has two notes with one id, or whose Home, bookmarks or Bases point at something the composition removed. The exit code is 0 when the template is valid, 2 when it has findings, 1 for a usage error.

### Offer a template in a pack

A pack can bring brain templates, so everyone who adds it can start a brain of that shape. The guided way writes it for you and checks it:

```powershell
cairn new brain-template finance --pack my-team --title "Finance brain" --description "..." --scope "..." --zones "Accounts [private]: bank accounts and cards (bank, card) | Taxes [sensitive]: returns and notices (tax) | Budget [team]: shared budget (budget, spending)"
cairn brain template list      # finance ... my-team pack
cairn init --template finance --vault D:\brains\finance
```

Each zone line is `Folder [level]: what it holds (words, that, route, questions, there)`. The level sets who may read its notes: `private` (default: restricted, orange), `sensitive` (restricted, red), `team` (internal, green). Hub: **Create** › **Brain template**, or ask the coach. Note types can follow in braces, `Choices [team] {decision, gotcha}: ...`; without them a zone holds reference and procedure notes. Before you save, Cairn shows the card a brain made from it starts with: the questions it answers, the words that open it and its most private level. One `sensitive` zone makes the whole brain red, so an AI tool opens it only when you name it. Changing a template keeps what you edited by hand in `template.json` (version, colours, titles, roles). The template always extends a shipped one (`base` by default), so the new brain has everything a Cairn brain needs (`_brain/`, `AGENTS.md`, Home, Inbox, Journal, Maps, note templates, the card); a zone that repeats one of those is refused. It must pass the template gate above to be saved.

In a pack, templates live in `brain-templates/<id>/` and the manifest lists them: `"contributes": { "brainTemplates": "brain-templates/" }`. `cairn pack validate` runs the template gate on each one and refuses an id that is not its folder name. Templates of enabled packs show in `cairn brain template list`, `cairn init --template` and the hub's Add a brain. When a pack template has the id of another, use `<pack>:<id>`.

## Multiple brains

Register another vault (your own, or one a teammate published) as a brain, pick one as the active default, or read any registered brain for a single command with `--brain`:

```powershell
cairn brain add team-docs --kind team --path \\share\team-brain --access read
cairn brain list
cairn brain use team-docs
cairn brain search "deployment rollback"          # now reads team-docs by default
cairn brain search "deployment rollback" --brain own   # one-off override, back to your own vault
cairn brain use own                               # reset the default
```

`add`/`list` are aliases of `brains add`/`brains list` (below). `search`, `get`, and `context` default to the active brain when `--brain` is not given; an explicit `--brain <id>` always overrides it for that one call. A brain set with `brain use` must stay in the registry and reachable: if it is removed or its folder disappears, every command that would read it refuses with a clear message (`Active brain '<id>' is no longer registered; run \`cairn brain use own\`` or `... is not reachable ...`) instead of silently falling back to your own vault or returning nothing.

Reading any brain other than your own (the active default, or an explicit `--brain <id>`) only ever returns notes labelled `classification: public` or `internal` with `privacy` other than `red`; unlabeled, `confidential`, and `restricted` notes, and anything privacy `red`, never cross the boundary. This is the same ceiling the MCP server and the hub apply, and it matches what a share proposal selects. Reading is read-only and never writes a search-index cache into the other brain's folder.

`--brain <path>` (an explicit path that is not a registered id) is also accepted ad hoc, useful for a folder you have not registered yet; the stored active default, by contrast, is always a registered id — it is never resolved as a raw path.

URL-backed brains (`--url` instead of `--path`) can be registered for bookkeeping, but are not reachable in this release: any attempt to read or write one is refused with "is URL-backed and is not supported".

The Brain page in `cairn hub` has a brain switcher (kind and access shown per brain) that does the same thing as `cairn brain use`; the health drawer and the page header both show which brain is active, and the content shown (search, note counts, recent notes) is that brain's, under the same classification ceiling as the CLI and MCP.

### Brain cards and routing: Cairn chooses the brain

With several brains (one per project, finances, automations, a team brain), Cairn decides which to open for a question. No model takes part: the choice costs zero tokens and is the same every time.

Each brain says what it is for in a **card**, `_brain/card.json`, a few lines its owner writes:

```json
{
  "schema": "cairn.brain-card/1",
  "scope": "Household accounts, taxes and savings.",
  "topics": ["finances"],
  "vocabulary": ["impôts", "tax", "facture", "invoice", "banque", "budget"],
  "languages": ["fr", "en"],
  "privacyCeiling": "red",
  "encryption": "git-crypt"
}
```

`vocabulary` holds the words that should send a question to this brain, in every language you ask in. `privacyCeiling` is the most private kind of note the brain may hold (`green`, `orange`, `red`). The registry keeps a copy of each card, so a brain that is offline is still known.

```powershell
cairn brain card --suggest            # a proposal from the brain's own topics and titles; review it
cairn brain card --suggest --write    # write it as _brain/card.json (never overwrites)
cairn brain card --zones [--write]     # a card without zones: one zone per top-level folder, the rest of the card kept
cairn brain card --brain finance      # show a registered brain's card
cairn brain card sync                 # refresh the registry's copies

cairn brain add finance --kind own --path D:\brains\finance --access read `
  --location encrypted-git --encryption git-crypt --policy confirm --privacy-ceiling red --repo <address>
cairn brain add finance --policy explicit   # an existing id: only what you give changes

cairn brain route "facture pour les impôts"     # which brains, and why each other one is left out
cairn brain ask "facture pour les impôts" --route
cairn brain ask "..." --brains finance,own      # name them yourself
```

The registry fields: `--location` (`local`, `git`, `encrypted-git`, `remote`), `--encryption` (`none`, `git-crypt`, `sops`, `age`, `other`), `--privacy-ceiling`, `--repo`, and `--policy`:

| Policy | Meaning |
|---|---|
| `auto` (default) | Cairn opens it when its card matches the question. |
| `confirm` | Cairn proposes it and does not read it until you name it. |
| `explicit` | Never proposed; opened only when named. |

Routing applies three rules in order: **policy** (above; and for a model calling through MCP, a brain that may hold `red` notes is always treated as `explicit`), **vocabulary** (the question shares words with the card: vocabulary counts 3, topics 2, scope 1; accents and plurals are ignored), then **personal first** (ties go to your own vault, then your own brains, then shared ones; when no card matches, only your own vault is opened). At most 3 brains are opened (`--max`, `--max-brains`). `cairn brain route` lists every brain under `open`, `confirm`, `offline` or `skip` with the reason; nothing is skipped silently. A routed `ask` fits the best notes of all brains read into one token budget and says which brains it read, which wait for your yes and which were offline. Other brains are always read under the public/internal ceiling above, read-only.

A brain is **offline** when its folder or git clone is not on this machine (`missing`), when its notes are still encrypted (`locked`: git-crypt not unlocked, sops files not decrypted) or when it is URL-backed (`remote`).

### Automations declare the brains they need

An automation that cannot do its job without a brain says so, and stops instead of answering without it:

```powershell
cairn brain require finance,accounts            # exit 0 when all can be read, 3 otherwise
cairn brain require --from month-end.json       # { "requires": { "brains": ["finance"] } }
cairn brain ask "month-end closing" --require finance
```

Exit code 3 means "a required brain cannot be read": the message names the brain, why, and what to do (clone it, unlock it, register it). Over MCP, `brain_ask` takes `require: [...]` and fails the same way. Requiring a brain counts as naming it, so `confirm` and `explicit` brains are opened.

### The Brains screen

**Brain** in the hub and the app opens every brain Cairn knows, one tile each: what it holds, how private it may be, when Cairn opens it, and whether its backup is up to date (a tile says when one needs a look). Below the tiles, **Which brain answers?** shows, as you type a question, which brains an agent would open, which would ask you first and which stay closed, with the reason, the same way `cairn brain route` does. **How brains work** explains the words used here (card, zones, privacy, opening policy, backup).

A tile opens the brain's own page, with five tabs:

| Tab | What you do there |
|---|---|
| Overview | What the brain holds (scope, zones with their note counts and default privacy, topics) and how Cairn uses it (when it opens, privacy, access, encryption, where it lives) |
| Notes | Search and read its notes. Cairn shows one brain's notes at a time: another brain's tab offers to show its notes here |
| Settings | Edit its card (a sentence on what it holds, topics, the words that point to it in every language you write in, languages) and how Cairn treats it (when it opens, most private note it may hold, encryption, whether agents may write). **Save…** previews the change. The card is written into the brain (`_brain/card.json`) when Cairn may write there, else kept in Cairn's list of brains. **Remove…** forgets the brain; its folder stays |
| Backup | Its git state and **Commit and push…**, **Pull…**, **Check the remote** (below), with the checks every push runs |
| Health | Whether Cairn can read it, card problems (each one in words, with the exact fix; the Brains list shows the first one under *Card needs a fix*), and for the brain shown in Notes, its index and note checks |

Old links (`#/brain?q=…`, `?note=…`) still open the notes of the brain shown.

### `cairn brain sync`: save a brain to its remote

A brain kept in a git repository is backed up only once it is pushed. The **Backup** tab of each brain's page (Brain screen, then the brain's tile) shows its backup: its remote, its branch, the notes not saved yet, the commits to push or pull, and the newest commit the remote has. **Commit and push…** previews the files, the earlier commits and the target, then commits and pushes; **Pull…** brings the remote's commits (when both sides have new ones, Cairn merges them note by note, see below); **Check the remote** only fetches. The same in a terminal:

**GitHub without typing an address.** In **Brain › Add a brain › From GitHub**, press **Choose from my GitHub** to pick one of your repositories. In **Start a new one**, tick **Back it up to a private GitHub repository**: once the brain is made, Cairn shows the repository it would make and waits for your yes. A brain that has no backup yet offers the same in its **Backup** tab. All three use the GitHub CLI (`gh`); if you are signed out, **Sign in to GitHub** shows a code to type on GitHub's own page. If git cannot open a private repository afterwards, run `gh auth setup-git` once so that git uses the same sign-in.

**No repository yet?** Step 4 of the guided setup sets one up. When the GitHub CLI (`gh`) is installed and signed in (`gh auth login`), **Make it for me…** previews, then makes a private, empty repository in your own account and ties the brain to it; Cairn never sees your token. Without `gh`, the step opens GitHub's new-repository page with the name and *Private* filled in. You still send the first backup yourself. See [A first brain, and its backup](howto/hub.md#a-first-brain-and-its-backup).

```powershell
cairn brain sync --all                       # the state of every brain, no network
cairn brain sync --push -m "Notes of the day"  # preview only
cairn brain sync --push -m "Notes of the day" --yes
cairn brain sync --brain life --pull
cairn brain sync --brain team --mode shared  # several people write in it (solo: back to one)
```

Before anything is committed, every file the push would send is checked, and the push is refused (exit 2) when one looks like a secret (the line is named, never repeated) or is a key or `.env` file. Commits not pushed yet are checked too, and a first push checks every tracked file.

**Two people, one brain.** When the remote has commits you do not have, a push or a pull brings both sides together note by note; there is nothing to merge in a terminal. Changes in different notes, or in different places of one note, are simply both there. `log.md` and the journal of the day keep every line of both. In the front matter, the strictest `privacy` and `classification` win, `updated` takes the latest date, lists such as `tags` are put together, and a retired note stays retired. JSON settings of the brain are merged key by key.

- **The same passage changed on both sides**: the version shared first stays in place, and the other is kept word for word in a `## Conflict` section at the end of the note, with who wrote it. Keep the right text, delete the section, push. `cairn brain doctor` lists the notes that still have one (and notes with git markers or copies left by OneDrive, Dropbox or Syncthing).
- **Two different new notes with the same name**, or a file that cannot be merged (a picture): both are kept, yours as `Name (You).md`.
- **Deleted on one side, edited on the other**: the edited note stays.
- **When Cairn cannot decide** (a file on one side has the name of a folder on the other, two brains with no common history), nothing is written and the message says why.

Your brain folder changes only at the very end, in one step that git refuses if a file was edited meanwhile, and nothing is ever force-pushed. The version before a merge stays in the brain's history; the result of the command gives its commit. Merged notes pass the same checks as any other before they leave.

**Shared mode: a team brain that stays in step by itself.** A brain is *solo* unless you say otherwise. Set it to *Shared with a team* in its Settings tab (**Who writes in it**), or with `--mode shared`. Two things change:

- **The journal is one note per day and per person**, `Journal/2026-12-23 Ana.md`, with an `author` property. The name is your git name (`git config user.name`). Handoffs and `log.md` do not change, and journals already written stay as they are.
- **Cairn saves and shares it by itself, on the computers that chose it.** Every hour, while the hub runs, the job **Share team brains** (Scheduled) commits what is in the folder under your name, merges the notes of the others and pushes.

The mode is written in the brain (`_brain/config.json`) and travels with it. Sending by itself does not: it is chosen on each computer, for each brain (**On this computer** in the same Settings tab, or the same command), and kept in `~/.cairn/hub/shared-brains.json`. A brain you receive is never sent by itself because a file in it says so, even when the job already runs for another brain.

What leaves, and what stays:

- **Every file in the folder is sent within the hour**, pictures and PDFs included. Cairn looks for secrets in text files only.
- **Privacy-red notes never leave by themselves**, even when the brain says it is encrypted. Send one with a push you start; it then follows the rule below.
- **Ignored files stay.** When someone else changes `.gitignore`, the files your computer ignored until then are held back and named on Home: push them yourself, or ignore them again. To accept the new rules for good, turn **On this computer** off and on.
- **The checks of a push you start apply too**: a secret or a key file stops the job, and Home says so. Home also says when the same passage was changed twice.

It never force-pushes, never makes the first push of a brain, and leaves read-only and foreign brains alone. Offline, your notes are committed on your computer and leave at a later run.

**Private (privacy-red) notes** follow the brain's **Private notes on push** rule (Settings tab, `--private-notes` on `brain brains add`, `privateNotes` in `_brain/card.json` for the main vault):

- **Private repository only** (`auto`, the default): red notes go to a remote a stranger cannot read. Cairn checks it at each push that carries one, anonymously (`git ls-remote` with no credential helper, no prompt, no token): if the repository answers without a login it is public; a folder or share remote counts as private. If it is public, or cannot be checked (offline), the push stops and offers **Push the rest, keep the private notes here** (`--keep-private-local`).
- **Keep on this computer** (`local`): red notes are never committed; a push sends the rest. New ones are added to `.git/info/exclude` (a block Cairn owns), so git stops listing them.
- **Encrypted only** (`block`): the strict rule; a red note leaves only encrypted.

A file encrypted on the remote always passes: one covered by `filter=git-crypt` in `.gitattributes` when git-crypt is unlocked on this computer (both are checked), or a `.sops.*` file. A `sops`, `age` or `other` encryption label cannot be checked, and anyone who writes in the brain can set it: the push asks you to confirm it each time it would let a private note go (`--encrypted`). A red note already in a commit not pushed yet cannot be left out any more: make the repository private, or undo that commit. Cairn never pushes on its own unless you chose the shared mode, never pushes a read-only clone it made, a foreign brain or a read-only team brain, and a pull never overwrites notes not saved yet.

**A brain inside a repository** (the brain that comes with a pack lives in the pack's repository) is versioned by that repository, not by a repository of its own. Its Backup tab and `cairn brain sync` say so (“Versioned by the repository …”) and show that repository's branch and remote, limited to the brain folder: the files not saved, the commits that touch the folder to push or pull, and its last commit. Nothing is committed, pushed, pulled or fetched from there, and no repository is started inside it: part of a repository is saved with that repository's own commit and push (for a pack's brain, with the pack's repository). Git signs in with your credential manager; Cairn never asks for a password.

### `cairn brain guard`: stop a secret before it is committed

A secret committed once stays in the brain's history, even after the line is deleted. `cairn brain guard` installs a git pre-commit hook in the repository that holds the brain:

```powershell
cairn brain guard install [--vault <dir>] [--strict] [--no-chain]
cairn brain guard status [--vault <dir>] [--json]
cairn brain guard uninstall [--vault <dir>]
cairn brain guard run [--vault <dir>] [--strict] [--json]   # what the hook runs
```

At each commit the hook reads only the staged files, from the index (what is committed, not what is on disk), in two git calls, so the commit stays fast. It blocks the commit when a staged line looks like a secret (the same rules as `cairn security scan`; the file and line are named, the text never) or a key, `.env` or credentials file is staged. Staged notes of the brain are checked by `cairn brain lint`: findings are printed as warnings, and block the commit only when the guard was installed with `--strict`. Binary files and files over 5 MB are listed as not scanned. `git commit --no-verify` skips the hook once, on purpose.

The hook is a small `sh` script that calls the Node that runs Cairn and Cairn's CLI by absolute paths with forward slashes, so Git for Windows runs it as it is (a bare `cairn` would not start from Git's shell). If Cairn moves, the hook stops commits and says to run `install` again. A pre-commit hook another tool installed is never overwritten: it is kept as `pre-commit.before-cairn` and run first (its failure still stops the commit), and `uninstall` puts it back. `--no-chain` refuses instead and changes nothing. The hook goes where git looks for hooks (`core.hooksPath` included).

### `cairn brain doctor`

One read-only check of everything retrieval depends on; it creates and repairs nothing. Exit code 2 when it finds an error.

| Finding | Severity | Meaning |
|---|---|---|
| `privacy-above-ceiling` | error | A brain holds notes more private than its ceiling (paths listed for your own brain). |
| `brain-unreachable` | warn | Missing, locked or remote, with the fix. |
| `card-missing`, `card-invalid`, `card-no-vocabulary` | warn (info for your own brain) | The brain cannot be routed to, or its card has a problem (an unknown field, a `privacyCeiling` that is not `green`, `orange` or `red`). One finding per problem, each with its `fix`. |
| `red-unencrypted` | warn | May hold `red` notes and lives in a git repository without encryption. |
| `retrieval-setting`, `glossary`, `index-provider`, `trigram-unsupported` | warn | A setting that is ignored, and why. |
| `near-duplicate` | warn | Two current notes of your brain share 80 % or more of their text (word 5-gram shingles, Jaccard): each is a distractor for the other in every answer. Merge them, or mark the older one `status: superseded` with `superseded_by`. Retired notes and notes under about a dozen words are not compared; at most 20 pairs are listed (`near-duplicate-more` counts the rest). |
| `instruction-like` | info | A note's text reads like orders to an AI (ignore-instructions phrasing in English or French, addressing the AI, chat role tags, send-to-a-web-address, hidden characters), usually from an imported page or ticket. Check where it came from; quote it as data or remove it. At most 10 notes are listed (`instruction-like-more` counts the rest). The patterns catch blatant cases only, so no finding does not prove a brain clean. |
| `superseded-unlinked` | info | A note marked `status: superseded` does not name its replacement in `superseded_by`, or names a note that is not in the brain. Search already ranks it below current notes; the link is what lets a reader reach the current fact. Set `superseded_by: "[[<current note>]]"`. At most 10 notes are listed (`superseded-unlinked-more` counts the rest). |
| `card-copy-stale`, `cards-overlap`, `red-needs-name`, `index-missing`, `index-outdated`, `typos-reduced`, `index-json` | info | Worth knowing; each comes with its fix. |

It also prints what routing costs (0 model tokens; the size of the cards on disk) and how search runs (strategy, index, trigram mode, token budget, glossary, providers).

### `cairn brain garden`

What to tend so a brain stays useful over months: a read-only report, no model, nothing written. Each finding has a severity, why it matters, the note's path, what to do and the exact command to run. Exit code 2 when a `warn` finding is listed, 0 otherwise.

```powershell
cairn brain garden                 # your brain (or the active one)
cairn brain garden --brain team    # another brain: only its public and internal notes are read
cairn brain garden --json
```

| Finding | Severity | Meaning |
|---|---|---|
| `stale` | info, warn past twice the limit | Not reviewed for longer than its type allows. The review date is the latest of `reviewed`, `verified` and `updated` (else `created`, else the date in its id). Fix: re-read it, then `cairn brain set <note> verified=<today>`, or update or supersede it. |
| `inbox-waiting` | warn | An Inbox note waiting longer than the Inbox limit: file it into a typed note or delete it. |
| `orphan` | info | No link to or from any other note (topics and daily notes are never orphans). |
| `summary-weak` | info | A placeholder summary (`TODO`, `TBD`...), one that repeats the title, or fewer than 5 meaningful words. |
| `duplicate-title`, `similar-notes` | warn | Current notes with the same title, or sharing 80 % or more of their title and summary words. |
| `superseded-linked` | warn | A current note links to a superseded (or deprecated, archived, obsolete) note; the replacement's own links do not count. |
| `broken-link` | warn | A wikilink, embed or Markdown link to no file, note title or alias of the brain (links in code are not read). |
| `stale-undated`, `inbox-undated` | info | No date to tell the age from. |
| `out-of-date` | warn | The note says something is not finished ("not merged yet", "still pending", "en attente"), nobody checked it for 7 days or more, and a **newer** note covers the same subject, or says the pull request it names is merged. Read both, then update the sentence, or record the check (`cairn brain set <note> verified=<today>`). |
| `replaced-current` | warn | Another note says it replaces this one (`supersedes`), but this one still reads as current, so your tools can be given either. |
| `open-claim` | info | The same kind of sentence, old, with no newer note about it. Not listed for work items, whose job is to hold open points. |
| `never-used` | info | No AI tool was given this note, counted only once there are at least 60 days and 100 questions to tell from. |

It does not repeat what other checks report, it counts them and names the command: a missing summary or one outside 40-200 characters is a `cairn brain lint` finding, and two notes whose bodies are 80 % the same text are a `cairn brain doctor` finding (`near-duplicate`). At most 50 findings per kind are listed; the rest are counted (`omitted` in `--json`). Unreadable files and notes hidden by classification are counted too (`skipped`).

The limits are set in `_brain/config.json`; an invalid value falls back to its default and is printed:

```json
{ "garden": { "staleDays": { "decision": 180, "gotcha": 365, "procedure": 120, "topic": null, "reference": 365 }, "inboxDays": 14, "openDays": 7 } }
```

`staleDays` is merged over the defaults (decision 180 days, gotcha 365, procedure 120, topic never; other types never unless set; `null` turns a type off). `openDays` is the age from which a "not done yet" sentence is checked against newer notes (`null`: never). Within a kind, the notes your tools were given most often come first. There is no `--propose`: Cairn proposals write only the personal pack and its config, never brain notes, so the garden prints the commands instead and refuses the flag with that explanation. The commands act on the brain `CAIRN_BRAIN` points to.

The same check runs when a tool reads a note. If the passage it is given says "not done yet" and a newer note covers the subject, the answer of `brain ask`, `brain_context` and `brain_get` carries one more line, `doubt`: the sentence, its date and the newer note to open. It is counted in the answer's token budget, it is fixed rules only, and a note is never changed or hidden because of it. Brains of more than 3,000 notes are checked by `brain garden` only.


### `cairn brain tend`: three notes a day

The garden lists everything a brain needs. `cairn brain tend` gives you **today's three**, and so does **Today**, at the top of the brain's page in the app: a wrong fact first, then a chore, then a hint. Nothing is written and no model runs.

```powershell
cairn brain tend                   # your brain (or the active one)
cairn brain tend --brain team
cairn brain tend --json
```

In a brain set to **shared** (its Settings tab), the notes are shared out between the people who committed to it in the last 60 days, and you. Every computer works out the same shares from the brain itself, so two people who are up to date never get the same note, and nobody has to assign anything. Shares are drawn again each Monday, so the notes of someone away do not wait for good; the three of the day change each day, so a note you skip does not come back every morning.

When a note only needed to be read again, **Still true…** (or the command printed) records today's date in `verified`. For the others, the line says what to change.

### `cairn brain timeline`: a project's history for a presentation

```powershell
cairn brain timeline                                   # Mermaid timeline of decisions, releases and milestones
cairn brain timeline --format md --since 2026-01-01    # a Markdown list
cairn brain timeline --types decision --format json --max 100
cairn brain timeline --brain team
```

A note counts as a kind when its `type` is that kind, a tag names it, or a folder does (`Releases/v1.0.md` is a release). Its date is `date`, `decided`, `released`, `released_on` or `created` (the first one set), else the date in its id. A note with `supersedes` shows the chain: *Use SQLite, replaced Use Postgres on 2026-03-10* (`chains` in `--json`). Paste the Mermaid output in a Markdown file, a slide or the Mermaid live editor; labels are made safe (one line, no `:`, `;`, `#`, `%%`, brackets or quotes, at most 80 characters) and Markdown output escapes formatting characters.

Only `public` and `internal` notes are shown, and a replaced note that is not is named *a note not shown here*. `--all-classes` shows the others too, for your own brain only (another brain is always read up to internal). At most 50 entries are kept, the most recent ones (`--max`, up to 500). Nothing is dropped silently: entries cut by the cap, notes hidden by classification, before `--since` or without a date are counted, on stderr for Mermaid (so the diagram stays pasteable), at the end of the Markdown list, and in `cut` and `skipped` in `--json`.

## Start from a profile

A preset turns on the packs a role needs in one step. Each one shows what it changes before it writes:

```powershell
cairn preset list
cairn preset show manager
cairn preset apply manager            # dry run: prints the packs it would add
cairn preset apply manager --apply    # writes the config
cairn install --apply
```

The shipped presets are `developer`, `tech-lead`, `product`, `ops`, `manager` (with the `manager` skills: status reports, one-to-ones, decision memos, meeting notes) and `life` (with the `life` skills for a personal brain made with `cairn init --template life`). A preset only adds packs, and maybe a model preset. `cairn preset revert` undoes exactly what it changed. To switch to another preset, revert the current one first. See [the extension model](SPEC.md#presets).

## Packs and usage

```powershell
cairn pack list
cairn pack info <name>
cairn pack enable <name>
cairn pack disable <name>
cairn pack agent <pack> <agent> off
cairn install --apply
cairn usage collect --since 30d
cairn usage report --by day
```

In the app, **Packs** (left rail) shows each pack as a card: what it holds, the words it adds to every turn and its switch. Filter on packs that are on, off or have an update; **Add a pack…** and **Check for updates** are at the top. Each switch shows what changes first, and a backup is kept.

Usage is local. Reports group by `day`, `model`, or `tool` and do not convert native cost units. For Claude Code, which records cache reads and writes apart, each group also gets `cache_hit_rate`: the share of input tokens read from the prompt cache. Caching saves 41 to 80 % of an agent loop's cost in published measurements, so a rate that drops means something keeps changing the start of the prompt (a date, a reordered tool list, a model switch mid-session).

Claude Code usage is in tokens, exact from its transcripts, and is never added to Copilot AIU or Kiro credits. `cairn usage report` also lists each Claude Code session: models, tokens by kind (input, output, cache writes, cache reads apart), sub-agents and the Cairn agents (`cairn:<role>`) that ran; `--json` has them under `claudeCode`. See [usage sources](usage/SOURCES.md).

### Choose the agents inside a pack

A pack is the smallest thing you turn on, but you do not have to take every agent in it. On the **Packs** screen (left rail), open a pack: each agent has its own switch, with a preview of what changes first. From a terminal, `cairn pack agent <pack> <agent> off` does the same (`on` brings it back, `--dry-run` only shows the plan). The choice is kept in `~/.cairn/config.json` under `packChoices`, survives pack updates, and the rest of the pack stays as it is.

This works in Cairn's own packs too: `brain-keeper` and `researcher` in Cairn core, `committer` and `docs-keeper` in the development pack, `presenter` and `designer` in the creative pack. When a mode or a skill mentions an agent you turned off, it keeps working: the coordinator does the step itself if it is small, or tells you the agent is off. The preview names the modes concerned.

Some agents stay with their pack, and the screen says why: the coordinator and the coach (Cairn itself works through them), an agent that is a step of a mode's sequence (`planner`, `developer` and `qa`: the mode cannot run without them), and the agents of a pack your organisation's policy requires. In the last two cases, turn the whole pack off instead if you can do without it.

### Take only the parts of a pack you need

> **Early feature.** This arrives in Cairn 1.3. In earlier versions it is switched off: turn it on in Settings › Early features, or with `cairn config set preferences.earlyFeatures pack-modules` (see [Early features](#early-features)).

The author of a pack can group its agents, skills, modes, MCP servers and recipes into optional modules. Such a pack has a **Take only what you need** section on its page: one switch for each module, with what it brings and the words it adds to every message, and buttons that choose the modules for a role in one go. A part that is off leaves your tools completely. What no module names is always there.

```powershell
cairn pack modules <pack>                  # what is on, what each brings, the profiles
cairn pack module <pack> <module> off      # one module
cairn pack profile <pack> <profile>        # all of them for a role; "default" follows the author again
cairn install --apply
```

Your choice stays when the pack is updated. A pack without modules works as before, and so does a pack with modules on an older Cairn: everything in it is on.

**You write a pack for several specialties?** Keep one pack, with one brain, and add modules rather than splitting it. Put what everyone needs in no module at all. Make one module for each specialty, not one for each agent: three to six are easy to choose from. In a pack people already use, leave `default` out, so nothing disappears for them. [The format](SPEC.md#modules) has an example; `cairn pack validate` says what is wrong.

### See what is inside a pack

On a pack's page, every agent, skill, coordinator mode, MCP server, brand, model list, rule and preset is a row you can click. A panel opens on the side with what is inside: an agent's instructions and the tools it may use, the text of a skill and the files beside it, a mode's route and steps, how an MCP server starts, a brand's colours and fonts. It works before you turn the pack on, and it only reads.

### Look at a pack before you turn it on

```powershell
cairn pack card <name | folder>            # what it holds, the words it loads, the hosts it contacts, what it needs
cairn pack card <name | folder> --check    # also look for the programs it needs
cairn pack review <name | folder>          # read its files for blatant risks
```

The **card** joins what Cairn measures with what the author declares (see [The card of your pack](#the-card-of-your-pack)). It says where each need comes from; a program that is missing gets a proposed install, which Cairn never runs. The **review** answers `high`, `review` or `low`, with the file and line of each reason: a download piped into a shell, hidden characters, a secret, a tool granted without asking and the like. It runs nothing from the pack and blocks nothing, and `low` means nothing was found, not that the pack is safe. See [the extension model](SPEC.md#pack-review).

### Recipes: exact answers without a model

An AI that counts, adds up or compares long lists by hand reads every line, costs tokens and can be wrong. A pack can hold **recipes** instead: tasks written once as fixed steps, which Cairn carries out itself. The agent names the recipe and the file, and gets the finished answer; the file never goes through the model.

```bash
cairn recipe list                                  # the recipes of the packs you turned on
cairn recipe show total-by-group                   # what you give, and each step in plain words
cairn recipe run total-by-group file=export.csv since=2026-02-01
cairn recipe test                                  # replay the examples of every recipe
```

A recipe never starts by itself: you run it, or an agent asks for it through the `recipe_run` tool. It only reads, and only files inside the folder you are in (or `--folder`). Numbers are exact, and a file it cannot read properly stops it with the line, instead of giving a wrong total. The answer says which file it comes from, how many rows, and what was left out.

To write one, start a pack with a working example: `cairn pack new my-pack --kinds recipes`, then change the columns to yours and check with `cairn recipe test --pack my-pack`. The steps you can use (read, match, keep, calculate, lookup, group, compare, sort…) are in the [specification](SPEC.md#recipes). Give each recipe an example with the answer you expect: Cairn replays it each time the pack is added or updated, and refuses the pack when the answer differs.

### Leave weekends and holidays out of the forecast

The quota cards on **Usage** project where your Copilot or Kiro credits will be at the reset, at the pace you have kept so far. If you do not work at weekends or go on holiday, that projection is too high: the pace already includes the days you rested and the days ahead count as if you will work them all.

In **Settings › Usage forecast**, mark the weekdays you do not work (or click *Weekends off*) and add periods off (a first day, an optional last day and a name). The forecast then counts only working days: the pace is per working day, and only the working days before the reset add to the projection. The quota card shows *Days off* with what is left out and how many working days remain. Days are those of this computer's time zone; past periods can be cleared in one click. It changes only the forecast, never what was used.

### Find a pack

```powershell
cairn pack search presentation
cairn pack search réseau --json
cairn pack search --index C:\team\pack-index.json
cairn pack search slides --index https://example.org/cairn/pack-index.json
```

`cairn pack search [terms]` looks for every term in the title, description, tags and id of the packs in a pack index, without minding accents or capitals, and prints each match with its Cairn range, its maintainer, whether it is shipped with Cairn or installable, and the exact command: `cairn pack enable <id>` for a pack shipped with this Cairn, `cairn pack add <repository>.git [--ref <tag>]` for the others. Without terms it lists the whole index.

The default index is [`docs/pack-index.json`](https://github.com/Nathan2BLK/C.A.I.R.N/blob/main/docs/pack-index.json) in your Cairn: it lists the packs shipped in this repository (`shipped: true`). `--index` takes another file, or an https URL: that is the only time the search goes online, and only to that address. An index must meet the `cairn.pack-index/1` schema, or it is refused whole:

```json
{
  "schema": "cairn.pack-index/1",
  "packs": [
    { "id": "river-tools", "title": "River tools", "description": "What it does.",
      "repository": "https://example.com/me/river-tools", "tags": ["rivers"],
      "cairn": ">=0.11 <2", "maintainer": "Me", "ref": "v0.1.0" }
  ]
}
```

`id`, `title`, `description`, `repository` (https, no login in the address), `tags`, `cairn` (a version range) and `maintainer` are required; `shipped`, `path` (the pack's folder in the repository) and `ref` (a tag or commit for `pack add`) are optional; any other field is refused. An index lists packs, it does not vouch for them: `cairn pack add` still validates a pack before installing it.
### What if another model had answered?

```powershell
cairn usage whatif                       # every priced model of the catalogue, last 30 days
cairn usage whatif --tier light          # the model Claude Code renders for the light tier
cairn usage whatif --model <id> --days 7 --json
```

`cairn usage whatif` takes the Claude Code rows of the usage ledger (tokens by kind, and the model of each reply) and prices the same tokens with the model that ran and with another one: `--model <id>`, or `--tier` (the model your tier mappings give Claude Code for it, else Claude Code's alias for the tier). Without either it compares every model that has a price. Prices come only from a `price` block in a model catalogue (a pack's `models.json` or your own `models.available` list, see [Model catalogues](SPEC.md#model-catalogues)): per million tokens of input, output, cache reads and cache writes. Cairn ships none, so a model without one says *no price*, and no difference is shown while any reply ran on a model without a price. A model id with a release date (`…-20250929`) takes the price of its base id. The result is an estimate (list prices, no discount, subscription or batch rate), labelled so with its method line; Copilot AIU and Kiro credits are counted apart and never priced or added.

### Which agent a session ran as

```sh
cairn usage agents                       # last 30 days, every tool with session files
cairn usage agents --since 7d --json
```

`cairn usage agents` says why each recent session lands under an agent, under *Default chat*, or under *Default chat: the tool dropped the agent picked*, read with the same readers as the hub's **Cost by agent**. It prints counts and agent names only, never message text, prompts, file paths or session titles, so it can be pasted in a bug report. What it reads:

- **Copilot** (app, CLI, VS Code agent host): an agent picked at start (`subagent.selected`), an agent named by the start event, and `/agent <name>` typed during a session (Copilot writes no event for it, only the agent's instructions in front of the next message: Cairn keeps the name, never the text). A session's agent is the one most of the messages you typed ran under. An agent Copilot selects while a hand-off runs is the agent called, not the session's. An agent Copilot drops before the first message (a folder that is not trusted, or the start-up race of github/copilot-cli#5124) leaves the session in the default chat: Cairn says so instead of crediting the agent.
- **Claude Code**: the `agent-setting` line a session started with `claude --agent cairn:coordinator` (or the `agent` setting) writes. A session started with plain `claude` is the default chat.
- **Kiro**: the agent mode of each session.

Known tool limit: VS Code's Chat panel does not apply an agent picked in its agent picker to Copilot agent-host sessions (microsoft/vscode#343405); those sessions really run as the default chat. The Agent view applies it.

`cairn usage agents --explain` adds, for Copilot, the shape behind each group: the agent events of each session (type, agent name, whether a hand-off was running), the field names of `session.start` and tag names Copilot puts in front of the first messages (only those found in 3 sessions or more), the event types, the fields whose name speaks of an agent or a mode, and what else the session folder holds (file names found in 3 sessions or more, field names of small JSON or YAML files, the client that wrote the session), how many messages you typed in each kind of session, and the Cairn agent files found in a session's own instructions. Still no text, prompts or paths: paste it when sessions you ran with an agent land under *Default chat*.

A pack can also come from its own git repository, yours or someone else's, public or private:

```powershell
cairn pack add https://example.com/me/river-tools.git --ref v0.1.0
cairn pack enable river-tools
cairn install --apply
cairn pack update river-tools --ref v0.2.0
```

A pack declares the Cairn versions it works with (`"cairn": ">=0.11 <0.13"` in its `pack.json`). Outside that range `cairn pack add`, `update`, `validate` and `enable` refuse it and `cairn pack list` and `cairn doctor` flag it; `cairn pack enable <name> --force` loads that version anyway (see [Versioning](SPEC.md#versioning)). One case loads without `--force`: a pack added with `cairn pack add` whose range ends in an earlier major of Cairn (`"<1"` on Cairn 1.x) keeps working, with a `pack-range-major` warning in `cairn pack list` and `cairn doctor` and the fix: `cairn pack update <name>` for a version made for this major, or `cairn pack disable <name>` if it misbehaves. A pack that needs a newer Cairn than yours is still skipped.

`cairn pack add` checks the pack against the pack contract before it installs anything, never enables it for you, and pins its version and content: if the files change afterwards the pack stops loading until `cairn pack update` validates it again. `cairn pack new <id>` creates a pack repository of your own and `cairn pack validate` checks it. See [the extension model](SPEC.md#external-packs).

`cairn pack add` (and the hub's preview) also lists what the pack can make your tools do once enabled: the MCP servers Cairn would write into your tools (name and full command or address), tools a server asks to run without a prompt, skills that pre-approve tools (`allowed-tools`), declare `hooks` or run a shell command when they load (`` !`command` ``), and the tools each agent asks for. Read that list before `cairn pack enable`. When a later version can do more, `cairn pack update` shows what it adds and changes nothing until you run it again with `--yes` (in the hub: the preview lists it, and **Update** is your confirmation). The background `packs-apply` job never installs such an update, a new major version, or a tag that was moved to another commit: it leaves them for you to review on the **Packs** screen.

A pack's MCP server never replaces one of your own: if your tool's MCP file already has a server with the same name, `cairn install` leaves yours, skips the pack's (`pack-mcp-name-taken`) and says so. Disabling a pack removes only the entries Cairn wrote. Kiro runs without a prompt only Cairn's own brain read tools; to let it run a pack server's tools without asking, list them yourself in `~/.cairn/config.json` (`"passthrough": { "kiro": { "mcp": { "<server>": { "autoApprove": ["<tool>"] } } } }`).

There is no need to clone a pack repository yourself, next to Cairn or anywhere else: `cairn pack add` fetches it (your git credential manager signs in to a private repository) and keeps it in one place, `~/.cairn/packs/<id>`, outside every repository, so it is never committed and a Cairn update never touches it. `~/.cairn/packs.lock.json` records where each pack comes from (address, tag or branch, commit, content hash).

To keep packs current:

```powershell
cairn pack outdated            # asks each pack repository what it holds now; nothing is downloaded or changed
cairn pack update --all        # moves every pack with an update: checked against the contract, pinned again
cairn install --apply          # installs the new versions for your tools
cairn pack sync                # on a new computer (after copying packs.lock.json) or after a hand edit: puts every pinned pack back
```

How a pack follows its repository depends on what it was added at: a version tag (`--ref v0.1.0`) is proposed the newest version tag (a new major version is flagged), a branch (`--ref main`, or no `--ref`) its newest commit, any other tag only if it was moved, and a full commit id never moves. `cairn pack sync` accepts only the exact content that was pinned: if the repository no longer holds it, it says so and `cairn pack update` lets you review what it holds now. The last check is kept in `~/.cairn/packs-updates.json`; the hub shows it on the **Packs** screen (**Check for updates**, then **Update to …** on a pack's page, with a preview).

## Create your own agents, skills, modes, rules and brain templates

Cairn helps you make what your team is missing, and checks it against its own practices before anything is saved. There are three ways in; they share the same checks.

**With the coach (easiest).** Say what you need in your own words: type `/create` in Claude Code, Copilot or Kiro chat with the Cairn coordinator, or open **Create** on the hub's left rail, write it in the box and press **Build it with the coach**: the coach answers in a chat on that page, with no folder to choose, and what it saves shows beside the chat (the same chat is in Workspace; without an AI tool that has Cairn's agents, copy the request to your tool instead). The coach asks what it needs, picks the smallest kind that fits, writes it with you, runs `cairn new ... --check` until it is clean, shows you the file and what it costs, and saves only when you say yes.

**In the hub.** **Create** › pick a kind (or **Fill in the form myself** after writing your sentence): a guided form with help and an example for each field, Cairn's checks beside it as you type (what must be fixed, what to improve, the words it adds to every turn) and the file it will write. **What you made** lists your creations to change or remove, or to send back to the coach. **Brain** there opens the add-a-brain dialog on a template.

**In a terminal.**

```powershell
cairn new                      # asks what to create, then each field, checking as you go
cairn new skill release-check  # the same interview for one kind
cairn new agent sql-reviewer --pack my-team --description "..." --roster "..." --tier standard --tools read,search --purpose "..." --workflow "Read the query | Check deletes" --output "Findings | VERDICT"
cairn new skill --from draft.json --check --json   # check a draft without saving (what the coach runs)
cairn new guide agent          # every field, with help and an example
cairn new list                 # what you made
cairn new agent --edit sql-reviewer --pack my-team --roster "..."
cairn new remove agent sql-reviewer --pack my-team
cairn install --apply          # then start a new session in your tool
```

Which kind? A **rule** is one line every session follows. A **skill** is a procedure loaded only when a task needs it. An **agent** is a specialist with its own context, tools and tier; the coordinator reads its roster line on every turn to decide to hand it work. A **mode** is a fixed route between agents for one kind of request. A **brain template** is the shape of a new brain, offered by a pack (see [Offer a template in a pack](#offer-a-template-in-a-pack)). A **pack** bundles them to share.

Where it goes: skills and rules go to your personal pack by default (yours only). Agents and modes live in a pack: Cairn keeps yours in your workshop, `<Cairn home>/workshop/<id>` (`my-team` unless you name it), and validates, adds, pins and turns it on each time you save. Shipped packs are never changed, so an update never overwrites your work. To share a workshop pack, push its folder to a repository; others add it with `cairn pack add <url>`.

What the checks enforce: kebab-case names that are not taken, a description and roster line that say "Use when ...", a roster line of at most 20 words, the fewest tools (a specialist never gets `dispatch`), a real tier, no secrets, no template text left, and the word budgets (coordinator 1000, rules 600, skill list 800, agent contract 700, skill body 1500). Errors (`x`) block a save. Warnings (`!`) are Cairn's practices: fix them, or save anyway on purpose (`--force`, or the hub's checkbox).

### The card of your pack

People read a pack's card before they turn it on. Cairn measures one half (what it holds, the words it loads, the hosts of its MCP servers); you write the other in the pack form, or with the coach: who it is for, how private its data is, which hosts it contacts and what it needs. It is saved as `card.json`.

```powershell
cairn new pack review-kit --title "Review kit" --description "..." --audience "Teams that review their own changes." --data internal --network api.github.com --technologies "Node.js [program]: runs the checks (https://nodejs.org) | GitHub [account, optional]: reads the pull requests"
cairn new pack --edit review-kit --network none   # change the pack's name or card later
```

A need is `Name [program|service|app|account]: why (https address)`; write `Name <id>` when the id Cairn gives it is not the one you want. A field the card cannot use stops the save, and a host an MCP server contacts that your card denies is a warning. In the hub, **What you made** has **Fill in its card** beside each pack. A pack keeps its id.

## Workspace

The **Workspace** starts and follows sessions of Claude Code, GitHub Copilot CLI, Kiro CLI and Codex (through its ACP adapter), using each tool's own command line, sign-in and models. Write in the box and press Enter; a folder is optional. Approvals start on **Controlled** (every request is yours to answer); **Accept edits**, **Assisted**, **Full trust** (one hour at most) and **Plan only** are yours to choose, and each request shows its risk ([how much agents do alone](howto/workspace.md#how-much-the-agents-do-alone)).

- **Its own window.** In the app, **Open the Workspace** opens a window with only the Workspace (**Control board** goes back, **Use it here instead** keeps it in the board). In a browser, **Own window** opens it in a tab. Closing the window does not stop sessions. `Ctrl N` (in that window) starts a chat; `Alt ↑` / `Alt ↓` move between sessions.
- **Where it works.** With a project folder, choose your folder or a [separate copy](howto/workspace.md#where-the-session-works) (git), then **Bring back to my folder**. A copy is not a locked room.
- **Change tool** mid-conversation with the **Tool** chip: you see what the new tool will receive (messages, changed files, plan, secrets masked) before you send.
- **Cairn team or not.** Each session says whether the Cairn coordinator leads it.
- **Proof of done.** Under the agent's last words of a turn, Cairn sets what it said (tests pass, it builds, committed, done) against what the session shows, by fixed rules: **Proved**, **Not verified** or **Contradicted**, with the reason. Cairn runs nothing for it, and answers *not verified* whenever it cannot tell ([how it decides](howto/workspace.md#check-what-the-agent-says)). In a terminal: `cairn workspace proof <session id>`. On [Control](#control), the **Proof of done** tile counts the last answers of your sessions by verdict, and a contradicted one is listed under **Needs you**.
- **Sign in.** A signed-out tool shows **Sign in**, then **Send my message again**. Cairn runs the tool's own login and never reads its credentials. In a terminal: `cairn workspace signin [tool]`.
- **How much you see:** **Story**, **Steps**, **Everything**, and **Trace** when several agents worked (`Ctrl O`). Faces and the plan cairn can be changed in **Customize**.

```powershell
cairn workspace tools                  # which tools are available
cairn workspace run --tool claude-code "Explain git worktrees in five lines"
cairn workspace list                   # past sessions
```

Details: [How to run agent sessions](howto/workspace.md).

## Control

**Control** gathers on one screen what you otherwise look for on four, and lets you act from there. At the top, **Needs you** lists what waits for you, one line each: a session that asks a question, a session that acts without asking, improvements to review, a tool on the way to its limit. Each line takes you where you answer it. A question an agent asks (run this command, edit this file) is answered right there, with the same **Allow**, **Allow for this session** and **Deny** as in the session; there is no "allow all", each one is read. When nothing waits, it says **All clear**. Home shows the same lines in its own **Needs you**, and its main button becomes **Answer 1 session** when an agent waits.

Between the two, **a line names every part of the screen**, each with the mark of the most pressing thing it raised: a look tells you where to go, and a press takes you to that part. The line stays in sight while you move down the page. What waits for you is listed with what failed first, then what needs your answer, then what to keep an eye on.

Under it, one tile per subject, each with a way further:

- **Now**: the sessions that run on this computer, what each one does, with its tool and its level of autonomy. A click opens the session. While a session is in a turn, **Stop all** (press and hold) ends the turn of every running session at once. Nothing is lost: each session keeps its work and waits for your next message.
- **Rights**: how many running sessions are on each level of autonomy, and which ones act alone for a while. You change a level in the session itself.
- **Models**: which model each tool uses for light, standard and deep work, and how many agents ask for each. **Give every agent its level in one go** applies a ready-made choice (Balanced, Economy, Max quality, or one a pack brings) after showing you what it changes. Finer changes are in **Team › Models**.
- **Spend**: what each tool used of its plan, in its own unit, with the forecast at reset. The detail is in **Usage**.

Other parts of Cairn add their own tile here as they arrive; a tile that has more to show opens on a page of its own, where the same line takes you back to Control or across to another part's page.

## Scheduled tasks

On **Scheduled**, **New task** asks an AI tool to do something by itself, or runs one of your scripts, on a preset or a cron expression. An AI task only reads, or edits one git folder you choose; it never runs a command, and web pages open only if you allow them. Time, frequency and daily-run limits apply, and a task turns itself off after three failures. A script runs as you, with everything your account may do, and waits for you if its file changes. Cairn's own jobs (pull brains, reindex, collect usage, back up the brain, run the audit and others) are on the same screen. Everything is off until you turn it on, and runs only while Cairn runs. See [How to schedule tasks](howto/schedule.md).

## Improve and Quality

**Improvements** lists the behaviour checks you are failing, from the latest audit. **Draft a fix** (or draft up to five at once) opens the coach on the page; it uses your tool's credits. Its draft then waits in the list: **Accept**, **Reject** or later **Revert** it, each with a preview. **Check again** runs the checks and the audit, at no credit cost. In a terminal: `cairn audit`, then `cairn propose list`, `show`, `accept`, `reject` or `revert`.

**Quality** answers two questions: did sessions get cheaper, and does the team still follow its rules? **Run the checks** replays your recorded sessions; no model is called. **Compare before and after…** takes the day you started using Cairn and compares sessions of the same size (short, medium, long), tool by tool, with a likely range; when that range holds both a drop and a rise it says *No clear change*. In a terminal:

```powershell
cairn eval replay
cairn eval baseline --split 2026-10-01
```

**Controlled experiments** test one change by running the same small tasks with and without it, on isolated tool profiles. `eval run` calls your tool's model and spends your credits, so it needs a cap; look at the plan first.

```powershell
cairn eval check --tool claude-code        # is the tool ready? prints the fix for what is not
cairn eval profile --tool claude-code      # the one sign-in step of the isolated profile
cairn eval run --suite evals/tasks --tool claude-code --arms baseline,cairn --dry-run   # from your Cairn folder
```

See [controlled experiments](EVAL.md#controlled-experiments-cairn-eval-run).

## Brands and creative tools

A pack can carry a brand (colours, fonts, rules, a theme) for presentations. To see and check the brands you have:

```powershell
cairn brand list
cairn brand show cairn-deck          # the short card an agent loads instead of the whole file
cairn brand check cairn-deck         # exits 1 when the brand has an error
cairn brand tokens cairn-deck --css  # the design tokens as CSS variables for any theme
```

Building a deck needs tools outside Cairn (Slidev, and for some work python-pptx, Pandoc, a headless Chromium). Cairn never installs them. `cairn doctor` lists the ones your enabled packs require, says which are missing or too old, and prints the install commands for your system with a link to each tool's documentation:

```powershell
cairn doctor            # engines required by the enabled packs
cairn doctor --engines  # every engine Cairn knows, required or not
```

See [the extension model](SPEC.md#branding) for the brand format and [Engines](SPEC.md#engines) for the list.

## Diagrams of your team and your brain

Two read-only commands draw what Cairn has set up, for slides or a document. Both print [Mermaid](https://mermaid.js.org) by default (paste it in a ```` ```mermaid ```` block: GitHub, Obsidian, Slidev and most Markdown tools draw it), `--format dot` for Graphviz, or `--format json` for your own tools:

```powershell
cairn team graph                         # coordinator -> the roles it may dispatch to
cairn team graph --format dot > team.dot
cairn brain map                          # the active brain: zones, topic hubs, strongest links
cairn brain map --brain work --max 25 --format json
```

- `cairn team graph` shows the coordinator, every role it may start (roles hidden from the roster are marked *by name only*), the harness agents each tool allows (dashed), and for each role its effective tier and the model each tool resolves for it (`default` means the tool's own default), grouped by the pack that brought it. It reads the same settings `cairn install` renders from. A pack that is enabled but not loaded is named on stderr.
- `cairn brain map` reads the notes straight from the brain (no index is built), groups them by zone (or top folder), draws topic notes as hubs and keeps the most linked notes (`--max`, 40 by default, at most 500) with their strongest links (a link in a property such as `topics` counts double a mention in the text; at most twice `--max` links). Only notes labelled `public` or `internal` are drawn, whatever brain you map, since a map is made to be shown. What is left out (notes over `--max`, links cut, notes withheld by their label, links to no note) is in the title of the diagram, on stderr and in the JSON (`cut`, `withheld`, `unresolved`).

### A showcase folder for a presentation

`cairn showcase` puts the numbers and the three diagrams in one folder you can drop into slides:

```powershell
cairn showcase                                # ./cairn-showcase-<date>, the last 30 days
cairn showcase --out C:\talks\cairn --days 90 --json
```

It writes `README.md` (a table of the key numbers), `numbers.json` (the same, for scripts), `team.mmd`, `brain-map.mmd` and `timeline.mmd`. It refuses a folder that already has files. Every number has its unit, the command that gives it and its date, and comes from the same function as that command: sessions and tokens (Claude Code), AIU (Copilot) or credits (Kiro) per tool, never added together; brain notes and links (`cairn brain map`); questions asked and answered and the tokens the brain avoided, labelled an estimate with its method line (`cairn usage savings`); the quality gate verdicts of the latest baseline (`cairn eval baseline`). A number without data says *no data* and why. Only notes labelled `public` or `internal` are counted or drawn. Usage rows made by `cairn demo` are called out as sample data, so a demo showcase is never taken for real use. `--home` and `--vault` point it at another Cairn home and brain, for example a `cairn demo` sandbox.

## Share

Register another brain, then propose and review a share:

```powershell
cairn brain brains add partner --kind cairn --path C:\path\brain --access write
cairn brain share propose --to partner --min-classification internal
cairn brain share apply <proposal.json> --approve all
```

`brains add`/`brains list`/`brains update`/`brains remove` manage the registry; `brains folder` connects [every brain of one folder](#all-your-brains-in-one-folder) (`cairn brain add`/`cairn brain list`/`cairn brain update` are shorter aliases for the first three; see [Brains from a repository](#brains-from-a-repository-and-brains-in-another-format) for `--git` and foreign brains). `propose` is read-only and selects notes that pass classification, privacy, visibility, and secret checks. `apply` requires explicit IDs (or `all`) and refuses a dirty git target or changed proposal content; it also requires the target brain to be registered with `--access write` (a brain registered read-only, such as one you only read from, refuses every write). Every write is recorded in `_brain/share-log.jsonl`.

## Brains from a repository, and brains in another format

### Your brain straight from GitHub (no local clone needed)

Your main brain, or any brain you edit, can be connected from its repository instead of a folder. Give `owner/name` (GitHub), a browser link, the https address, or even an SSH address: Cairn clones it over https into `~/Cairn/brains/<name>` as a normal git clone, after git confirms it can read it.

```powershell
cairn brain connect you/life-brain                 # your main brain, from GitHub
cairn brain connect https://gitlab.com/you/brain --ref notes --into D:\Brains
cairn brain connect C:\Users\you\Documents\Brain  # a folder works too, as before
cairn brain add --git you/finance-brain --access write   # another brain you edit (id = finance-brain)
```

- **Setup step 3** and the empty Brain screen take the same: choose **A git repository** (or paste `owner/name` in the folder field and it switches). **Preview…** checks access first (`git ls-remote`, nothing downloaded) and shows the clone folder, the config line and the background job; **Clone and connect** does it.
- **Brains › Add › From a git repository** asks how you use it: **My brain: I edit it** (the clone above, read and write, `own`) or **Read only** (Cairn's pinned copy, below). The short name defaults to the repository name.
- **Kept pulled**: "Pull connected brains" is turned on (every 6 hours, `--no-pull` to skip). It only fast-forwards, and never when you have changes or commits not pushed yet.
- **Pushed only when you ask**: the brain's **Backup** tab, or `cairn brain sync --push`. A brain set to *Shared with a team* is pushed every hour instead (see [shared mode](#cairn-brain-sync-save-a-brain-to-its-remote)).
- **Making the repository for you**: when the GitHub CLI is installed and signed in, the guided setup's backup step (`brain-remote` with `create`) can make the private, empty repository in your account, then tie the brain to it. Only the CLI holds the sign-in: Cairn runs `gh api` with fixed arguments and never sees the token; without `gh` the step opens GitHub's new-repository page with the name and Private filled in.
- **Sign-in**: git uses the account already set up on this computer (Git Credential Manager on Windows signs you in to GitHub once, in the browser). Cairn never asks for, reads or stores a password or token, and refuses an address that holds one. When git cannot sign in, the preview says so and how to fix it (run `git ls-remote <address>` once in a terminal and complete the sign-in).
- An existing clone of the same repository in the target folder is reused (and fast-forwarded); anything else there is refused. A repository without notes (no Markdown page, no `_brain` or `.obsidian`) is refused and its clone removed.

### All your brains in one folder

Keep each brain in its own subfolder of one folder (`~/Repos/Brains/brain`, `~/Repos/Brains/finance`), and give Cairn that folder once:

```powershell
cairn brain brains folder C:\Users\you\Repos\Brains           # what it finds; writes nothing
cairn brain brains folder C:\Users\you\Repos\Brains --apply   # connect them and remember the folder
cairn brain brains folder                                      # the saved folder, and what waits in it
cairn brain brains folder --forget                             # stop looking there; connected brains stay
```

- In the hub: **Setup › Brain › All your brains in one folder?**, or the **Brains** screen. You see what is connected before anything is saved.
- A subfolder counts as a brain when it has `_brain/config.json` or `.obsidian`. Only direct subfolders are looked at; the others are left alone.
- New brains are connected **read-only**. Open one and change its **Access** in Settings to let agents write in it.
- A brain you add to the folder later is connected the next time the hub starts, or at once with **Connect…**. One you remove from the list stays off until you give the folder again.
- A brain listed under a folder that is gone (you moved it, or the list came from another computer) is found again by its name.
- No main brain yet? Choose which one it is (`--main <subfolder>` in a terminal).

### When a brain moves, or the main vault is away

No brain is indispensable, the main vault included:

- **A brain moved** (a renamed parent folder, a brain moved into the brains folder): Cairn records each brain's `vault_id` when it is registered and looks for a missing brain next to where it was, in the brains folder and next to the main vault. Found by its `vault_id` or its repository at exactly one place, it is linked again when the hub starts; found by its name only, or at two places, its page offers **Link it there…**. In a terminal: `cairn brain brains relink` lists them, `--apply` links the sure ones, `relink <id> --path <folder> --apply` picks one. Only the registry line changes.
- **The main vault is away** (an unplugged drive, a moved folder): the list of brains lives in it, so Cairn keeps a copy on this computer at every change (`~/.cairn/state/brains/`). The Brains screen still lists every other brain, says the main vault is missing, and offers to make another brain the main vault. Plug it back and reload: everything is as before.
- **Another brain becomes the main vault** (Brains › a brain › Settings › **Make it the main vault…**, Setup › Brain, or `cairn brain brains main <id> --apply`): the list of brains moves with it, the old main vault stays in the list as a brain of its own, and the same steps bring you back.
- A `brains.json` that cannot be read (edited by hand) no longer empties the list: the copy is shown and the problem named; Cairn never writes over the broken file.

### Read-only copies

Register a brain straight from its git repository: Cairn clones it into its home (`~/.cairn/brains/<id>`), read-only, pinned at the commit it read, and never pushes. Git signs in with your credential manager, as for `cairn pack add`; the address is https (`owner/name` works for GitHub), without a password in it.

```powershell
cairn brain add pod --git https://github.com/your-team/pod-brain.git --ref main --kind pod
cairn brain brains update pod            # newest commit of its pinned ref
cairn brain brains update pod --ref v2   # move the pin
```

`update` refuses when files were changed in the clone (Cairn never edits it, so a change there is someone else's). `brains remove` unregisters it and leaves the clone in place.

A brain that does not follow Cairn's format (no `_brain` folder, unknown or missing note types, no card, for example a team wiki in another knowledge format with its own ingestion pages) can still be connected. `brain add` detects it (`--format foreign` forces it, `--format cairn` refuses the detection) and registers it as a **foreign brain**:

- **read-only, always**: `--access write` is refused, no MCP write tool reaches it, and Cairn writes nothing into its folder (no card, no index, no cache);
- **best-effort parsing**: every Markdown page is a note (hidden folders, `node_modules`, links and files over 2 MB are left out, at most 20 000 pages); the title comes from `title`, the first heading or the file name, the summary from `summary`, `description` or the first paragraph, the type from `type` or `page`; its own front matter stays queryable with `--where`;
- **no index**: each search reads every page, so it is slower on a big brain;
- **privacy fails closed**: its pages count as `red` and `confidential` until you declare what it holds, so no agent reads it at first. Declare it once you know: `cairn brain add pod --privacy-ceiling orange --classification internal`. A page's own label counts only when it is stricter;
- **flagged everywhere**: `brain list` shows `foreign: not Cairn-native, limited support`, the hub shows a *Not Cairn-native* badge, `cairn brain doctor` reports `foreign-brain` (and `foreign-closed` while nothing is declared).

Cairn suggests its card from its pages and keeps it in the registry only, so questions are routed to it like any other brain (`brain ask --route`, MCP `brain_ask` with `route`). For full support, convert it into Cairn notes instead (an OKF bundle: `cairn brain import --format okf --from <folder>`), or adopt it in place.

#### How Cairn reads it: the adaptation card

```bash
cairn brain adaptation ~/notes/wiki                    # look at a folder before adding it
cairn brain adaptation pod                             # a registered foreign brain
cairn brain adaptation pod --map title=titre --write   # your own choice of field, kept
cairn brain adaptation pod --map title= --write        # back to what Cairn measures
```

The card is measured from the folder, without a model. It says which tool the notes come from (by the files that tool leaves behind), which of their fields hold the title, summary, type, tags and date, on how many pages Cairn finds each, and **what is not read**: files in other formats, front matter read in part, properties written in the text, words that may say who can read a page.

- `brain add` does it for a foreign brain and keeps the field map in your list of brains, so search, routing and the MCP tools use it. Nothing is written into the brain. `brain update` measures a clone again.
- A field is used only when at least a fifth of the pages with front matter have it and its values look right (a type is short and repeats, a date is a date). Without enough evidence nothing is mapped, and the pages are read as described above. An unknown layout is read as plain Markdown.
- Your own `--map` wins over the measure and survives a new one.
- `privacy` and `classification` are never mapped. When a page has a field such as `confidentiality`, the card says so: declare the privacy of the whole brain for its most private page.
- Above 2,000 pages, the card is measured on an even sample.
- In the hub, the brain's page has a *How it is read* tab with the same card. Pick another field from the list, look at what changes, then use it.

#### Adopt a brain in place

A colleague's brain, a wiki export or an older vault can become a Cairn brain where it is, without rewriting a note: its page › Settings › **Adopt it…**, or `cairn brain brains adopt <id> --privacy-ceiling orange --classification internal --apply`. Cairn writes `_brain/config.json` (with `"conformance": "tolerant"`) and `_brain/card.json`, nothing else. Then:

- it is searched with an index, can be written to (turn **Agents may write** on) and can be made the main vault;
- its older notes (no Cairn `id`) are read best effort, as a foreign brain's, with the privacy and classification you declared as their floor (red and confidential when you declared none);
- `cairn brain lint` and the hub report each older note once, as a warning (`LEGACY_NOTE`), never as an error; new notes follow Cairn's format and are checked as usual.

To undo, delete its `_brain` folder: it reads as foreign again.

#### Brains that come with a pack

A pack can carry the knowledge that goes with it: its `brain/` folder (declared as `"contributes": { "brain": "brain/" }`) is a Cairn brain. When you add the pack, the brain appears in your list as `pack-<pack id>`, **From a pack**, read-only; `cairn pack update` brings its new notes, `cairn pack remove` takes it away. Questions reach it through its card like any other brain, and only notes a shared brain may show cross over. To change it, edit the pack's repository and release the pack. If you keep your own working copy of the same brain (same `vault_id`) in your list, Cairn keeps yours and leaves the pack's copy out.

#### A brain whose card describes no zones

A card written by hand or by an agent often lists no zones. The Brains screen then layers the brain by its top-level folders. To describe zones, `cairn brain card --zones` (run inside that brain, or with `CAIRN_BRAIN=<its folder>`) proposes one zone per folder with its usual note types, privacy and words; `--zones --write` writes them into its card and keeps the rest. Fields that are not card fields are named, since writing leaves them out. Then rename each zone and say what it holds.

A kind Cairn does not define (for example `sibling`, written into `brains.json` by an agent) is shown with a question mark; choose the right one in its Settings › **Kind**.

## Ingest

After connectors are configured in `_brain/config.json` with credentials stored in environment variables:

```powershell
cairn brain ingest list
cairn brain ingest plan [id] [--connector confluence|jira]
cairn brain ingest show <id>
cairn brain ingest done <id>
cairn brain ingest status
```

`list` syncs unless `--cached` is used. `plan` previews source content, and `done` writes a validated note; `--skip` marks an item without writing a note and `--hub` creates a hub-oriented output.

## Update and recover

For a git-clone install:

```powershell
cairn update --check   # fetch tags/remotes, show ahead/behind and release notes
cairn update          # same read-only check
cairn update --apply  # fast-forward, then install with a backup
cairn rollback
```

The clone must be clean. `--apply` only fast-forwards and runs `install --apply`; it never forces or rebases. `update --check --manifest <file>` remains an offline manifest check and cannot be applied.

### Before and after an update

```powershell
cairn compat                          # each pack you added and brain you connected, with this Cairn
cairn compat --for 1.2.0              # the same, before you take that version
cairn pack migrate <folder>           # a pack you write: what would change to reach the current formats
cairn pack migrate <folder> --write   # change it, keeping a copy of each file
```

`compat` is read-only and offline, and names the command to run when something is blocked. See [What Cairn keeps stable](STABILITY.md#before-and-after-an-update-cairn-compat).

### What changed since you last looked

```powershell
cairn changelog              # notes since the version you marked as seen
cairn changelog --mark-seen  # record the running version as seen
cairn changelog --since 0.11.0 --json
cairn changelog --last 3
```

`cairn changelog` prints the release notes of the Cairn that is running, from its own `CHANGELOG.md` (no network): each version after the one you last marked as seen, up to this one, newest first, with **Why update** and **Compatibility** first, then Added, Changed and Fixed. Nothing is marked by reading: `--mark-seen` records the running version in `~/.cairn/state/changelog.json`. Before the first `--mark-seen` it shows this version only. `--since <version>` and `--last N` choose another window. What it leaves out is listed under *Not shown*, with the reason: the `Unreleased` section, versions newer than this Cairn, versions before the window. A version without a Why update or Compatibility section says so. `--json` gives the same as data.

## Send feedback without leaking anything

Open **Feedback** on the hub's left rail (`g f`). Pick what it is about (something is broken, an idea, or a limit that is in your way), write a title and the boxes, and read the text on the right: it is exactly what will be sent.

- **Cairn sends nothing itself.** It cleans the text on your computer, then opens GitHub's own issue form in your browser with that text filled in. Nothing reaches the project until you press GitHub's **Submit** button, and you can still edit every word there. You need a free GitHub account, and the report is public. If no browser opens (some work computers block it), use **Copy the link**. A long report does not fit in a link: Cairn copies the text and opens a blank form to paste it into.
- **What it takes out:** keys, tokens and passwords, email addresses, links (only those to Cairn's own repository stay), internal addresses and IP numbers, and file paths. Taken out text shows as `[path removed]` and so on, and a line says how many of each.
- **Your own words.** Under *Your own words to keep out*, list the names that must never leave: your employer, your clients, your projects. Cairn removes them in any case, with or without spaces or accents (`Acme Cloud` also finds `acme-cloud`), even inside an email address. The list lives in your hub settings on this computer (`feedbackTerms`) and is never sent.
- **You confirm.** The **Open on GitHub** button waits until you tick *I read it*. Any change to the text, the kind or your word list clears the tick, so what you confirmed is what is sent.
- **Version and system** (for example `Cairn 1.1.0, Windows`) are added when you leave the box ticked, and nothing else about your computer. Notes, files, usage and diagnostics are never attached; add an exported diagnostics file yourself on GitHub, after reading it.
- A security problem does not belong in a public issue: use the private report form linked at the top of the screen.

Cleaning is a net, not a guarantee: it cannot know every name. Read the preview before you tick.

## Uninstall

```powershell
cairn uninstall                    # dry run: lists what would go, and what would stay and why
cairn uninstall --apply            # backs up, then removes
cairn uninstall --apply --tool kiro
cairn rollback                     # puts back what the last uninstall removed
```

`cairn uninstall` removes what `cairn install --apply` wrote in every tool, and only that, from the install manifest (`~/.cairn/rendered/install/manifest.json`): agents, skills, instructions, steering and hooks files, the Claude Code plugin folder `~/.claude/skills/cairn`, the `cairn` entry of each MCP config file (the other servers and settings stay; the file is re-indented, as install does), the Cairn block of a shared instructions file (the rest of the file stays), the rendered copies under `~/.cairn/rendered`, the pack lock entries install wrote, and the empty folders an install created. A file or block whose content changed since install was edited by someone: it is listed and kept unless `--force`. `--tool <copilot|vscode|kiro|claude-code>` removes one tool's entries; the next `cairn install --apply` writes them again.

It is a dry run unless `--apply`. `--apply` first takes the same backup as install, so `cairn rollback` restores everything it removed. It never touches brains, `~/.cairn/config.json`, packs (the personal pack included), backups, or files Cairn did not write; the background hub service has its own `cairn service uninstall`. The output (and `--json`) lists what was removed, what was left and why, and what was already absent.

### Private brain backup

```powershell
cairn backup init --remote https://example.com/you/brain-backup.git
cairn backup run --vault C:\path\brain        # copy, check for secrets, push
cairn backup status --vault C:\path\brain     # last backup, what is not backed up yet
cairn backup restore --to C:\path\restored    # rebuild the brain from the backup
```

`run` backs up the brain given with `--vault`, else `CAIRN_BRAIN`, else the brain in your config (`cairn config set vault`). It refuses a folder that is not a brain (no `_brain/config.json`), your home folder and a drive root. It copies the brain (without its `.git`; its `.gitignore` is not applied) and your `~/.cairn/config.json` into one commit and force-pushes it to the `cairn-backup` branch of the remote: the remote keeps the latest backup only. A file that looks like it holds a secret, or a key or `.env` file, stops the backup before anything is pushed (exit 1): the file, the line and the kind of secret are listed, never the value. Move the secret out of the brain, then run it again. The search index (`_brain/cache`) is never backed up. **Private (privacy-red) notes** follow the brain's **Private notes on push** rule, as for `cairn brain sync --push`: with `auto` (the default) they go only to a remote a stranger cannot read (checked anonymously; a folder or share counts as private), and a public remote, or one that cannot be checked, stops the backup; with `local` or `block` they stay on this computer and are listed in `skipped`, the rest is backed up. When the brain is a git repository, the commit records the brain commit it copied.

`status` reads the remote (one shallow fetch, nothing written outside a temporary folder) and prints the time and commit of the last backup, then what the brain has that the backup does not: files added, modified or deleted, and, for a brain kept in git, the commits made since. Its `state` (in `--json`) is `not-configured`, `never` (no backup yet), `up-to-date`, `changes`, `unknown-local` (no brain given or configured, so the brain was not compared) or `unreachable` (exit 1).

`restore` copies the brain of the last backup on the configured remote (or `--from <remote>`) into `--to`, which must be missing or empty: a folder with anything in it is refused and nothing is written. It then runs the same checks as `cairn brain lint` and prints the findings (exit 2 when there are any; the brain is restored anyway, exit 1 when nothing was restored). The config.json the backup also holds is not restored, your current settings stay, and the brain's git history is not in the backup. Point Cairn at the restored brain with `cairn config set vault <folder>`.

## Agent and MCP tools

All three agent integrations expose the same local `cairn` MCP server:

| Tool | What it does |
|---|---|
| `brain_context` | Returns note counts, top topics, and recent eligible notes. |
| `brain_search` | Searches metadata and summaries without returning note bodies. |
| `brain_ask` | Answers a question in one call: ranked notes with matching passages inside a token budget, plus a confidence band. Takes the same `where`, `links_to` and `rel` filters as `brain_search`. With `route: true` Cairn chooses among the registered brains from their cards; `require: [...]` fails the call when a needed brain cannot be read. Excerpts that read like instructions to an AI carry `flags`, and any answer with note text ends with a `dataNotice` (note text is data, not orders); `brain_get` sections do the same. |
| `brain_get` | Reads a summary, outline, or selected section. A superseded or retired note carries a `notice` naming its replacement. |
| `brain_digest` | Catches up on what changed: notes created and updated since a date (`days`, default 7, or `since`), grouped by type with decisions, gotchas, releases and procedures first, plus state changes; titles, summaries and paths only, inside a token budget (`budget`, default 1500). States what it cut and what it did not show. |
| `brain_new` | Creates a validated, deduplicated, secret-checked note. `force` only passes the duplicate check: an existing note is never replaced over MCP. |
| `brain_capture` | Captures a quick thought into the Inbox: title from the first line, type only from an explicit prefix (the answer names the rule), or filed in its type's folder when `type` is given. `brain_new` needs a type, a title, a 40-character summary and, for knowledge types, a source, and never writes to the Inbox, so it does not cover this. |
| `brain_append` | Appends secret-checked text to a note section. |
| `brain_link` | Links two existing notes. |
| `brain_log` | Adds a compact activity log entry. |
| `brain_handoff_write` | Writes a session handoff note (done, next steps, files, branches; machine and date added) to the vault's Journal and closes the previous open one. |
| `brain_handoff_latest` | Returns the most recent open handoff, possibly written on your other machine (never one labelled `privacy: red`). |

`recipe_run` joins the list when a pack you turned on has a recipe (see [Recipes](#recipes-exact-answers-without-a-model)).

Every answer of every tool goes through the secret redaction (the rules above): a secret that reached a note another way (an edit in Obsidian, a foreign brain, an import) is sent as `[redacted: <kind>]`. When the search index cannot be refreshed, each result's privacy is read again from its file before it is returned.

Every tool except the two handoff tools (always the vault the server was started on) takes an optional `brain: "<id>"` argument naming a registered brain (see Multiple brains above) instead of the vault the server was started on. Reading another brain applies the same public/internal classification ceiling as the CLI and never writes a search-index cache into it; writing to another brain (`brain_new`, `brain_capture`, `brain_append`, `brain_link`, `brain_log`) additionally requires that brain to be registered with `access: write` — a read-only brain refuses every write. A URL-backed brain is refused with "is URL-backed and is not supported"; an unregistered or unreachable brain id is refused without ever naming its filesystem path back to the model.

| Host | Installed integration | Practical use |
|---|---|---|
| Copilot | User agents, instructions, brain skill, and MCP config | Use a Cairn agent or ask Copilot to search/read/write the brain. |
| VS Code agent mode | Nothing of its own: VS Code reads the agents, instructions, skills and MCP config the Copilot adapter writes in `~/.copilot` | Select a Cairn agent and enable the `cairn` tools in Agent mode. |
| Kiro | Always-on steering, one custom agent per enabled role, brain skill, MCP config, and session hooks | Prefer the `cairn-coordinator` agent; direct specialist selection is also available. |

MCP never returns notes with `privacy: red`; notes with `visibility: personal` are returned to the local owner's agent. It never provides the broader ingest, sharing, update, or install command surface.
