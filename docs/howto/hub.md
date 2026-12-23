# How to use Cairn

Cairn shows what it does for you (your AI team, your notes, what your sessions cost, whether the team behaves well) and lets you act on it with buttons instead of commands. It runs on your own laptop and nothing leaves it.

There are two ways to open it, and both show the same screens:

- **The Cairn desktop app** (Windows): the standard way. Cairn in its own window, with a Start menu entry and a tray icon. See [How to install the Cairn desktop app](desktop.md).
- **`cairn hub` in a terminal** (macOS and Linux, which have no app yet, or Windows without the app): the same screens in a browser tab. The next section explains how. Where the app is installed, `cairn hub` tells you to open the app; `cairn hub --browser` opens a browser tab anyway.

Typing `http://127.0.0.1:4777/` in a browser by hand shows only a page that says to open Cairn from the app: the screens get their access only from an address Cairn opens for you (the app, or `cairn hub`). That keeps other web pages and programs on your computer from acting as you. The documentation at `/docs/` stays open.

Prerequisite for `cairn hub`: Cairn is cloned and Node is installed (see [Getting started](../GETTING-STARTED.md), steps 1 and 2). You do not need to run the install first: Cairn can do it for you from the Setup screen.

## The first time: the guided setup

The first time Cairn opens on a laptop where it is in no AI tool yet, it shows a guided setup instead of Home: seven steps, one per screen, each one done on the spot.

1. **Welcome**: what Cairn does, the name it greets you with, the theme.
2. **Your AI tools**: the tools found on this laptop (nothing is changed by looking). Switch off one you do not want Cairn to touch. A signed-out tool offers **Sign in** ([how](workspace.md#sign-in-to-a-tool-again)).
3. **Install the team**: the list of files first, then the install, with a backup.
4. **Your brain** (optional): no brain yet? Cairn makes you a personal one. Already have one? Point at its GitHub repository, Obsidian vault or folder.
5. **First session**: say hello to the coordinator, in the Workspace with a first message ready, or in your own tool.
6. **Usage and checks** (optional): count what your sessions used, run the behaviour checks, switch on the background jobs.
7. **You are set**: what is done, what you left for later and where each part lives, then the 60-second tour.

### A first brain, and its backup

On step 4, **No, make me one** makes a personal brain on this computer: choose what it starts from (the **Life brain** suits a personal one: paperwork, health, money, home, projects; **None of these fits?** makes your own template and brings you back), give it a name, read the preview, confirm. Cairn makes the folder in `~/Cairn/brains/<name>`, with its notes already organised and a history of every change (a git repository). Nothing leaves the computer.

The same screen then shows how to back it up to GitHub, in three steps:

1. **Make a private, empty repository on GitHub.** If the GitHub CLI (`gh`) is installed and signed in on this computer (`gh auth login`, once), the step shows **Make it for me…**: you read the preview, and `gh` makes `you/<name>` as a private, empty repository and Cairn ties your brain to it (so step 2 is done too). The CLI keeps the sign-in: Cairn holds no GitHub account, app or token. Without it, **Open GitHub: new repository** opens the page with the name and **Private** already filled in; leave everything else unticked (no README).
2. **Tell Cairn where it is** (when you made the repository yourself): type `owner/name`. Cairn checks that the repository is empty and that a stranger cannot read it, then only records its address. A public repository, or one that already holds files, is refused with the reason.
3. **Send the first backup.** You see every file before it leaves; each one is checked for passwords, keys and notes marked private.

Git signs in with the account already set up on this computer (your git credential manager). Cairn never asks for a password or a token and keeps none. If git does not know your name yet, the preview says so and gives the two commands to run once. Later backups are on the brain's **Backup** tab; Cairn never pushes on its own. The backup is optional: you can continue without it and do it later from the same step.

A step shows as done from what Cairn sees on the laptop, not from having been opened. Any step can be passed (**Skip for now**, **Continue without it**) and you can go back. **Finish later** closes the guide and keeps your place. While it is under way, a line at the top of the other screens brings you back to it.

It opens by itself only once, and never where Cairn is already installed. To open it again: **Settings › Help and support › Guided setup**, or "guided setup" in the search (Ctrl K). The same steps stay as a checklist on **Setup › Get started**.

## Start it from a terminal

1. Open a terminal (on Windows: **PowerShell**).
2. Type one line and press Enter:

   ```powershell
   cairn hub
   ```

   Without the `cairn` launcher, use the path of your Cairn copy: `node C:\path\to\Cairn\cli\bin\cairn.mjs hub`.
3. Your browser opens Cairn at `http://127.0.0.1:4777/` (the first address carries a one-time `?launch=` key that gives this tab access; it disappears from the address bar at once). If another program uses that port, Cairn takes the next free one.
4. Leave the terminal window open while you use Cairn. To stop it, click in the terminal and press **Ctrl+C** (or close the window).

Useful options: `--no-open` (do not open the browser; prints the address with its launch key instead), `--browser` (open a browser tab even where the desktop app is installed), `--vault C:\path\brain` (read this brain folder), `--port 4800` (another port).

## Keep it running in the background

The desktop app does this for you. Without the app, instead of keeping a terminal window open, let Cairn run in the background:

```powershell
cairn service install
```

- Cairn now runs in the background, without a window, and starts again each time you sign in (no admin rights: on Windows a value under `HKCU\...\CurrentVersion\Run`, on macOS a LaunchAgent, on Linux a systemd user unit).
- On Windows a **Cairn** shortcut appears in the Start menu: it opens Cairn as an app window (Edge or Chrome without tabs or address bar), and starts it first if needed.
- After an update (Setup, or the maintenance job), Cairn restarts on the new version by itself and the open page reloads. No Ctrl+C, no relaunch.
- `cairn hub` now simply opens the Cairn that already runs in the background (in a browser tab on macOS and Linux; on Windows with the app installed, it points you to the app, and `--browser` opens a tab).
- **Settings > Running in the background** turns start at sign-in on or off. **Scheduled** has each of Cairn's own jobs (pull connected brains, reindex, check the setup, collect usage stats, check for and install updates, write a weekly brain digest into your Journal, back up your brain and watch that the backup is recent, run the audit) with when it runs, next to [the tasks you schedule yourself](schedule.md). All are off until you turn them on. They run one at a time, at low priority, and only while Cairn runs.
- **Weekly brain digest** writes `Journal/Weekly digest 2026-W50.md` (for example) into your own brain once per week: notes created and updated the week before by type, and the titles of new decisions and gotchas. **Watch the brain backup** flags, on the job and in Home's alerts, a private brain backup (`cairn backup`) older than 7 days (the `maxAgeDays` setting, 1 to 90) or a backup remote that cannot be read; it is skipped while backup is not set up.

Other commands: `cairn service status` (running? which version? sign-in start on?), `cairn service open`, `cairn service restart`, `cairn service stop`, `cairn service start` (background now, without sign-in start), and `cairn service uninstall` (stop and remove sign-in start; your settings stay). The log is `~/.cairn/hub/service.log`.

## What you find there

| Screen | What you do there |
|---|---|
| **Home** | See the week at a glance: credits used, the cost and quality goals, what needs you, recent notes. **Arrange home** moves the cards. On a new laptop the guided setup opens first (see above); Home then shows a short "get started" checklist until the steps are done. |
| **Improve** (Improvements) | What there is to fix and what the coach drafted. Each behaviour check you are failing has a **Draft a fix** button that opens the coach right there; **Check again** runs the checks and the audit (no credits). Read each proposal with its evidence, then accept, reject or later revert it. Nothing changes until you accept. |
| **Brain** | Search your notes and read them in steps (summary, outline, one section). "Open in Obsidian" opens the note to edit it. The health strip shows problems and can rebuild the search index. From Cairn 1.2 (earlier: Settings › Early features), each brain's page has a **Map** tab: every note and the links between them (typed links stronger than mentions, notes not written yet dashed), coloured by zone, type, cluster or age, a *Zones* layout, a local graph around one note, the path between two notes, a time-lapse, and at a glance its hubs, bridges and orphans. *Find a note* (`/`) answers from the names first, then from the text of the notes: the arrow keys show each answer on the map, Enter goes to it, and *Back* returns to the note before. *Missing links* are notes that name another note without linking it, as dotted lines: copy the link to paste in Obsidian, or a request for your agent. Rest the pointer on a note for its card, right-click for its actions. *List* shows the same notes as a table. **Add a brain…** registers a folder, clones one from GitHub or starts a new one; a brain's **Backup** tab saves it. A brain that several people write in can be set to *Shared with a team* in its **Settings** tab ([shared mode](../USER-GUIDE.md#cairn-brain-sync-save-a-brain-to-its-remote)). |
| **Packs** | Every pack as a card with what it holds and its switch. Open one to turn each agent on or off (the coordinator, the coach and the steps of a mode stay on), click any agent, skill, mode or MCP server to see what is inside, and read what the pack needs. See [Choose the agents inside a pack](../USER-GUIDE.md#choose-the-agents-inside-a-pack). |
| **Create** | Make your own agents, skills, modes, rules, packs and brain templates: say what you need and the coach builds it with you on the page, or fill the guided form. Cairn's checks run as you go and nothing is saved without your yes. See [Create your own](../USER-GUIDE.md#create-your-own-agents-skills-modes-rules-and-brain-templates). |
| **Team** | **Agents** and **Skills**: what is installed in your tools, what each one does and how often it was used. **Work**: your sessions as traces of who handed what to whom; drag across a passage to zoom in, and click one of your requests to see what it set in motion. **Models**, in two steps. *Which model each tier uses*: pick a **Lineup** (a tier set an enabled pack ships, or your own models only) and read what each tier (light, standard, deep) gives in Copilot and Kiro, with its fallbacks; **Customize** lets you type your own lists (first choice, then fallbacks) and the models each tool offers today. *Which tier each agent uses*: pick a **Preset** (built-in, from a pack, or your own), then switch any agent, Cairn's or a pack's, between Light, Standard and Deep; *own model* gives one agent its own model in one tool, the rare exception. If an added pack's lineups or presets are missing, the card says why (pack off, cannot load, or no `models.json`). |
| **Sessions** (Workspace) | Start and follow sessions of Claude Code, Copilot CLI, Kiro CLI or Codex, approve what they ask, and change tool in the middle of a conversation. **All sessions** puts every waiting question first, work is grouped into projects (a folder and what your sessions did in it), and **Creations** shows the documents, pictures and code they made. With a folder, a session works [in it or on a separate copy](workspace.md#where-the-session-works); under Approvals you choose [how much agents do alone](workspace.md#how-much-the-agents-do-alone). In the app, **Open the Workspace** gives it a window of its own ([how-to](workspace.md)). |
| **Scheduled** | What Cairn does by itself, and when: your own tasks, with an AI or a script, and Cairn's own jobs. Presets or a cron expression, safe limits, and what each run did ([how-to](schedule.md)). |
| **Usage** | What your sessions cost, per day, model, tool and session, and how much of each tool's monthly quota you use, with a projection to the reset date. Copilot and Kiro numbers are exact, each in its own unit. Drag across days of a chart (or Shift and the arrows) to add them up and list the sessions started then. |
| **Quality** | The cost goal (30% fewer credits per session than before Cairn) and the quality goal (the team behaves at least as well), the 12 behaviour checks, a before and after comparison of sessions of the same size (it says *No clear change* when it cannot tell) and the audit findings. Running the checks costs no credits. |
| **Feedback** | Report a bug, suggest an idea or say where Cairn is too rigid, without anything private leaving the computer. You write, Cairn takes out secrets, emails, file paths, links and the words you list, shows what will be sent, and GitHub opens with it filled in. See [Send feedback](../USER-GUIDE.md#send-feedback-without-leaking-anything). |
| **Setup** | Install Cairn into Copilot, VS Code, Kiro and Claude Code, see which tools are signed in, connect a brain, check this laptop and see if an update exists. Packs have their own screen. |
| **Settings** | Theme, accent, density, motion, text size, corners, side bar and previews; which cards Home shows; whether private notes are shown; the guided setup, the tour and the support report; start at sign-in. |
| **What's new** | The release notes of every version installed, newest first: why it is worth having, what it means for your brains, packs and settings, then everything that changed, folded; what is merged but not released yet shows as *Coming next*. Open it with the spark button in the top bar (a dot on it after an update), `g n` or Ctrl+K. Opening it marks the notes read. |

## Look without opening

Rest the pointer on a pack, an agent, a brain, an improvement, a session or a side bar icon: a card says what it is and how it is doing (**Space** does it from the keyboard). Right-click, or **Shift+F10**, lists what you can do with it; Shift and right-click opens your system's menu. Anything that writes a file still shows its preview first. Press **P** or the card's pin to keep it at the foot of the window (up to four); two of a kind open side by side. **Settings › Appearance › Previews** can limit cards to the Space key.

Press **Ctrl+K** anywhere to jump to a screen, run an action or search your notes. Press **?** to see all shortcuts.

## Every change shows a preview first

Buttons that change something (install, turn a pack or one of its agents on or off, accept an improvement, collect usage, rebuild the index) first open a preview: the command it runs and every file it writes. Nothing changes until you confirm. To undo:

- an accepted improvement: **Revert** it on the Improvements screen; it removes exactly what was written;
- an install or a pack change: Cairn backs up every file it changes; run `cairn rollback` in a terminal to restore the last backup.

After an install, start a new session in your tool so it loads the new files.

## Your quota

The Usage screen has one quota card per tool. The card turns orange when your pace would pass 80 % of the quota by the reset date, and red when it would pass 100 %.

- **Kiro**: nothing to do. Kiro records its own limit and reset date, and the card reads them. Kiro updates its count when you open its usage panel.
- **Copilot**: GitHub keeps the quota, not this laptop, so pick one of two ways on the card:
  - **Enter it yourself**: your monthly credits (Copilot Business: 50,000) and the next reset date. Nothing leaves the laptop.
  - **From GitHub, with your permission**: press **Allow GitHub access…**, read the preview, then **Allow access**.
    - Cairn then asks GitHub for your quota with the GitHub CLI you are already signed in with (`gh auth login`). It does so when you press **Refresh now**, or at most every 15 minutes, and gives up after 10 seconds in total.
    - This uses an internal GitHub API that is not documented and may stop working. If it fails, the card uses the values you entered and says why.
    - **Revoke…** turns it off; a fetch still running at that moment is thrown away.

Without a quota the card shows what you used this cycle and your pace per day, but no percentage. Money appears only if you enter a rate per credit.

In the first two days of a cycle the card says **Too early to project**: a pace from a few hours swings too much to turn the card orange or red. If a quota the card read from Kiro or GitHub belongs to a cycle that already reset, the card ignores it and says "snapshot stale". For Kiro, open its usage panel to refresh it; for Copilot, press **Refresh now**.

## Sample data

When you see **Sample data** in the top bar, Cairn shows invented examples instead of your data. This happens when Cairn stopped in the background (for example, the terminal running `cairn hub` was closed): start it again and reload the page. You can also look at the samples on purpose by adding `?mock` to the address (`?mock=firstrun` shows a new laptop).

## Try Cairn on a sample setup

To explore the hub, or present Cairn, without touching your own setup, make a demo:

```powershell
cairn demo                 # a new temporary folder
cairn demo --dir C:\cairn-demo --open
```

`cairn demo` creates, in one folder and nowhere else, a Cairn home (`home/`, with its config and a usage ledger of invented sessions for Claude Code, Copilot and Kiro), a sample brain (`brain/`, from the `work` template, with a dozen invented notes about an imaginary photo app: systems, decisions, gotchas, procedures and two topic hubs, all linked and each labelled *sample data*; it passes `cairn brain lint`) and empty tool session folders (`sources/`). It prints the command to run the hub on it, `cairn hub --home <dir>/home --vault <dir>/brain --port <a free port>`, and the same command with the variables that keep the hub off your own tool sessions, for bash and PowerShell. `--open` starts that hub right away (Ctrl+C stops it); `--json` prints the paths and commands for scripts. `--dir` must be a new or empty folder. Delete the folder when you are done.

## Privacy

- Cairn listens on `127.0.0.1` only: other computers cannot reach it, and it makes no call to the internet. The one exception is reading your Copilot quota from GitHub, which you can allow, and revoke, on the Usage screen.
- Notes marked private (`privacy: red`) are hidden unless you allow them in Settings; Cairn says how many it hides.
- Cairn never shows or stores what you wrote in a chat: usage and behaviour checks use counts, tool names and session ids only.

## If something looks wrong

- **"Connect your brain"**: Cairn did not find your notes folder. On the Brain or Setup screen, paste the path of your Obsidian vault (or of an empty folder) and press **Preview…**: you see the one line of the Cairn config that changes, then **Connect**. Cairn reads it at once; no restart. (In a terminal: `cairn hub --vault C:\path\brain`.)
- **A number says "Not enough data"**: the goals need a few sessions before and after you started using Cairn. This is normal in the first weeks.
- Anything else: [Troubleshooting](../TROUBLESHOOTING.md). The data these screens read is described in [the API reference](../hub/API.md).
