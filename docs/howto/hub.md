# How to use the Cairn Hub

The Cairn Hub is a small website that runs on your own laptop. It shows what Cairn does for you (your AI team, your notes, what your sessions cost, whether the team behaves well) and lets you act on it with buttons instead of commands. Nothing leaves your laptop.

Prerequisite: Cairn is cloned and Node is installed (see [Getting started](../GETTING-STARTED.md), steps 1 and 2). You do not need to run the install first: the hub can do it for you.

## Start it

1. Open a terminal (on Windows: **PowerShell**).
2. Type one line and press Enter:

   ```powershell
   cairn hub
   ```

   Without the `cairn` launcher, use the path of your Cairn copy: `node C:\path\to\Cairn\cli\bin\cairn.mjs hub`.
3. Your browser opens the hub at `http://127.0.0.1:4777/`. If another program uses that port, the hub takes the next free one and prints the address to open.
4. Leave the terminal window open while you use the hub. To stop it, click in the terminal and press **Ctrl+C** (or close the window).

Useful options: `--no-open` (do not open the browser), `--vault C:\path\brain` (read this brain folder), `--port 4800` (another port).

## Keep it running in the background (like an app)

Instead of a terminal window, let Cairn run the hub for you:

```powershell
cairn service install
```

- The hub now runs in the background, without a window, and starts again each time you sign in (no admin rights: on Windows a value under `HKCU\...\CurrentVersion\Run`, on macOS a LaunchAgent, on Linux a systemd user unit).
- On Windows a **Cairn** shortcut appears in the Start menu: it opens the hub as an app window (Edge or Chrome without tabs or address bar), and starts the hub first if needed.
- After an update (Setup, or the maintenance job), the hub restarts on the new version by itself and the open page reloads. No Ctrl+C, no relaunch.
- `cairn hub` now simply opens the background hub when it runs.
- In the hub: **Settings > Background and maintenance** turns start at sign-in on or off, and each maintenance job (pull connected brains, reindex, check the setup, collect usage stats, check for and install Cairn updates) with how often it runs. All are off until you turn them on. They run one at a time, at low priority, and only while the hub runs.

Other commands: `cairn service status` (running? which version? sign-in start on?), `cairn service open`, `cairn service restart`, `cairn service stop`, `cairn service start` (background now, without sign-in start), and `cairn service uninstall` (stop and remove sign-in start; your settings stay). The log is `~/.cairn/hub/service.log`.

## What you find there

| Screen | What you do there |
|---|---|
| **Home** | See the week at a glance: credits used, the cost and quality goals, what needs you, recent notes. On a new laptop it shows a short "get started" checklist. |
| **Improvements** | Read what the coach suggests, with the evidence, and accept, reject or later revert each change. Nothing changes until you accept. |
| **Brain** | Search your notes and read them in steps (summary, outline, one section). "Open in Obsidian" opens the note to edit it. The health strip shows problems and can rebuild the search index. |
| **Team** | The agents and skills installed in your tools, what each one does and how often it was used. Also the **Models** card, in two steps. *Which model each tier uses*: pick a **Lineup** (a tier set an enabled pack ships, or your own models only) and read what each tier (light, standard, deep) gives in Copilot and Kiro, with its fallbacks; **Customize** lets you type your own lists (first choice, then fallbacks) and the models each tool offers today. *Which tier each agent uses*: pick a **Preset** (built-in, from a pack, or your own), then switch any agent, Cairn's or a pack's, between Light, Standard and Deep; *own model* gives one agent its own model in one tool, the rare exception. If an added pack's lineups or presets are missing, the card says why (pack off, cannot load, or no `models.json`). |
| **Usage** | What your sessions cost, per day, model, tool and session, and how much of each tool's monthly quota you use, with a projection to the reset date. Copilot and Kiro numbers are exact, each in its own unit. |
| **Quality** | The cost goal (30% fewer credits per session than before Cairn) and the quality goal (the team behaves at least as well), the 12 behaviour checks and the audit findings. Running the checks costs no credits. |
| **Setup** | Install Cairn into Copilot, VS Code and Kiro, turn packs on or off, check this laptop and see if an update exists. |
| **Settings** | Theme, density, accent colour, which cards Home shows, whether private notes are shown, start at sign-in and the background maintenance jobs. |

Press **Ctrl+K** anywhere to jump to a screen, run an action or search your notes. Press **?** to see all shortcuts.

## Every change shows a preview first

Buttons that change something (install, turn a pack on or off, accept an improvement, collect usage, rebuild the index) first open a preview: the command it runs and every file it writes. Nothing changes until you confirm. To undo:

- an accepted improvement: **Revert** it on the Improvements screen; it removes exactly what was written;
- an install or a pack change: Cairn backs up every file it changes; run `cairn rollback` in a terminal to restore the last backup.

After an install, start a new session in your tool so it loads the new files.

## Your quota

The Usage screen has one quota card per tool. The card turns orange when your pace would pass 80 % of the quota by the reset date, and red when it would pass 100 %.

- **Kiro**: nothing to do. Kiro records its own limit and reset date, and the card reads them. Kiro updates its count when you open its usage panel.
- **Copilot**: GitHub keeps the quota, not this laptop, so pick one of two ways on the card:
  - **Enter it yourself**: your monthly credits (Copilot Business: 50,000) and the next reset date. Nothing leaves the laptop.
  - **From GitHub, with your permission**: press **Allow GitHub access…**, read the preview, then **Allow access**.
    - The hub then asks GitHub for your quota with the GitHub CLI you are already signed in with (`gh auth login`). It does so when you press **Refresh now**, or at most every 15 minutes, and gives up after 10 seconds in total.
    - This uses an internal GitHub API that is not documented and may stop working. If it fails, the card uses the values you entered and says why.
    - **Revoke…** turns it off; a fetch still running at that moment is thrown away.

Without a quota the card shows what you used this cycle and your pace per day, but no percentage. Money appears only if you enter a rate per credit.

In the first two days of a cycle the card says **Too early to project**: a pace from a few hours swings too much to turn the card orange or red. If a quota the card read from Kiro or GitHub belongs to a cycle that already reset, the card ignores it and says "snapshot stale". For Kiro, open its usage panel to refresh it; for Copilot, press **Refresh now**.

## Sample data

When you see **Sample data** in the top bar, the hub shows invented examples instead of your data. This happens when the terminal running `cairn hub` was closed: start it again and reload the page. You can also look at the samples on purpose by adding `?mock` to the address (`?mock=firstrun` shows a new laptop).

## Privacy

- The hub listens on `127.0.0.1` only: other computers cannot reach it, and it makes no call to the internet. The one exception is reading your Copilot quota from GitHub, which you can allow, and revoke, on the Usage screen.
- Notes marked private (`privacy: red`) are hidden unless you allow them in Settings; the hub says how many it hides.
- The hub never shows or stores what you wrote in a chat: usage and behaviour checks use counts, tool names and session ids only.

## If something looks wrong

- **"Connect your brain"**: Cairn did not find your notes folder. On the Brain or Setup screen, paste the path of your Obsidian vault (or of an empty folder) and press **Preview…**: you see the one line of the Cairn config that changes, then **Connect**. The hub reads it at once; no restart. (In a terminal: start the hub with `--vault C:\path\brain`.)
- **A number says "Not enough data"**: the goals need a few sessions before and after you started using Cairn. This is normal in the first weeks.
- Anything else: [Troubleshooting](../TROUBLESHOOTING.md). The data the hub reads is described in [the hub API](../hub/API.md).
