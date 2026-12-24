<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/readme/banner-light.svg">
    <img src="docs/readme/banner-dark.svg" width="100%" alt="Cairn: one AI team and one memory, in every tool you use.">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/Nathan2BLK/C.A.I.R.N/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/Nathan2BLK/C.A.I.R.N?style=flat-square&label=release&labelColor=151b1e&color=4e6212"></a>
  <a href="https://github.com/Nathan2BLK/C.A.I.R.N/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/Nathan2BLK/C.A.I.R.N/ci.yml?branch=main&style=flat-square&label=CI&labelColor=151b1e"></a>
  <a href="LICENSE"><img alt="Apache 2.0 licence" src="https://img.shields.io/badge/licence-Apache%202.0-79b8cc?style=flat-square&labelColor=151b1e"></a>
  <img alt="Node 22.23.4 or later, no dependencies" src="https://img.shields.io/badge/node-%E2%89%A522.23%20%C2%B7%20zero%20deps-c9a0c4?style=flat-square&labelColor=151b1e">
  <img alt="Desktop app: Windows only" src="https://img.shields.io/badge/app-Windows-d9a066?style=flat-square&labelColor=151b1e">
  <img alt="From a clone: Linux and Windows tested in CI, macOS not tested" src="https://img.shields.io/badge/clone-Linux%20%C2%B7%20Windows%20%C2%B7%20macOS%20untested-8a8f94?style=flat-square&labelColor=151b1e">
</p>

<p align="center">
  <a href="https://github.com/Nathan2BLK/C.A.I.R.N/releases/latest/download/Cairn-setup-x64.exe"><b>Download for Windows</b></a>
  &nbsp;·&nbsp; <a href="#quick-start">Quick start</a>
  &nbsp;·&nbsp; <a href="#how-it-works">How it works</a>
  &nbsp;·&nbsp; <a href="docs/USER-GUIDE.md">User guide</a>
  &nbsp;·&nbsp; <a href="CHANGELOG.md">What's new</a>
</p>

**C.A.I.R.N** (Cross-provider AI Infrastructure, Rules and Notes) gives **Claude Code, GitHub Copilot, VS Code and Kiro** the same AI team and the same memory. You write the team once (a coordinator and its specialists, their skills and rules); Cairn installs it into each tool in that tool's own format, connects it to your notes, a plain Markdown brain in a folder you own, and measures what it costs and how well it behaves, without calling a model. Everything runs on your computer and every change can be undone.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/readme/hub-home-light.webp">
    <img src="docs/readme/hub-home-dark.webp" width="100%" alt="The Cairn app, Home screen: a trail of stones, one per working session, the things that need you today, credits by tool and the cost and quality goals.">
  </picture>
  <br>
  <sub>The Cairn app, Home. Each stone is one working session; the ground rises as your brain grows. (Sample data.)</sub>
</p>

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>One team, every tool</h3>
      The same coordinator and specialists (planner, developer, QA, brain keeper…) in Claude Code, Copilot, VS Code and Kiro. Stop rewriting prompts for each tool, and switch tools without losing your team.
    </td>
    <td width="33%" valign="top">
      <h3>One memory you own</h3>
      The team reads and writes your notes through a small MCP server: Markdown files you open in Obsidian and back up with git. Several brains, each with its own privacy rules; a brain you share with a team can save, pull and push itself every hour, and merges note by note.
    </td>
    <td width="33%" valign="top">
      <h3>Checks before trust</h3>
      Cost per session, behaviour checks replayed from your own transcripts, audits and budgets. Improvements arrive as proposals with evidence; nothing changes until you accept.
    </td>
  </tr>
</table>

## How it works

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/readme/how-it-works-light.svg">
    <img src="docs/readme/how-it-works-dark.svg" width="100%" alt="How Cairn works: packs define one team, Cairn installs it into Claude Code, GitHub Copilot, VS Code and Kiro, the tools read and write your brain through MCP, and the Cairn app measures the sessions and proposes improvements that go back into the packs.">
  </picture>
</p>

1. **Define.** Packs hold the team: agents, skills, rules and model tiers (light, standard, deep). `core` is always on, `dev` adds the development roles, `creative` the presentation roles, and you can add your own or your organisation's.
2. **Install.** `cairn install` writes the team into each tool you have, as a Claude Code plugin, Copilot agents, VS Code agent mode files or Kiro steering. It shows a preview first, backs up every file it touches and `cairn rollback` puts back the exact bytes. Your work repositories stay free of Cairn files.
3. **Work.** In any of those tools the coordinator hands work to the right specialist, and every agent searches, reads and writes your brain through the `cairn` MCP server, with privacy that fails closed.
4. **Measure and improve.** The Cairn app reads the session logs already on your computer: usage and credits per tool, the cost and quality goals, the team at work. The audit and the coach turn what they find into proposals; the ones you accept go back into the packs.

## Download

**Windows**: [download Cairn](https://github.com/Nathan2BLK/C.A.I.R.N/releases/latest/download/Cairn-setup-x64.exe) and run the installer. It installs for your user only (no admin rights), brings everything it needs (Cairn and its Node.js runtime) opens a guided setup on the first run and tells you when a new version is out, with its release notes: you choose whether and when to install it, and every older version stays available. **Testing a release candidate?** Install it from [the releases page](https://github.com/Nathan2BLK/C.A.I.R.N/releases) (the newest one marked *Pre-release*); from 1.0.0-rc.2 on, an installed release candidate is offered the next one and then the final release by itself. See [the desktop app](docs/howto/desktop.md) and the [code signing policy](docs/CODE-SIGNING.md) (free code signing provided by SignPath.io, certificate by SignPath Foundation; application in progress).

**Linux**: take `Cairn-linux-x64.deb` (Ubuntu, Debian) or `Cairn-linux-x64.AppImage` (other distributions) from [a release that lists them](https://github.com/Nathan2BLK/C.A.I.R.N/releases): see [the desktop app on Linux](docs/howto/desktop.md#on-linux).

## Quick start

On Windows, the app is the way in: it brings its own Node.js and opens a guided setup on the first run. From a clone, on any platform (Node 22.23.4, 24.22.1 or 26.12.1 or later on its line, nothing else to install):

```powershell
node cli/bin/cairn.mjs setup
```

`setup` walks you through the first run in the terminal: it checks Node and which AI tools are on this computer, uses your configured brain or attaches an existing folder or creates one from a template, offers a preset, shows what the install would write for each tool found and applies it once you say yes, then runs `cairn verify` and tells you what to open next. `--dry-run` shows all of it and writes nothing; `--yes` takes the defaults without asking (a new brain goes in `Documents\cairn-brain`, or pass `--brain <folder>`). Run again, it says *already set up* for each step that is.

<details>
<summary>The same steps by hand</summary>

```powershell
node cli/bin/cairn.mjs doctor
node cli/bin/cairn.mjs init --vault C:\path\brain --owner "Your Name" --git
node cli/bin/cairn.mjs config set vault C:\path\brain
node cli/bin/cairn.mjs install --dry-run
node cli/bin/cairn.mjs install --apply
```

Without a brain (`init`, then `config set vault` or `CAIRN_BRAIN`), the brain tools have nothing to read. See [Getting started](docs/GETTING-STARTED.md).

</details>

Then open your tool and talk to the coordinator: [Claude Code](docs/howto/claude-code.md), [Codex](docs/howto/codex.md), [Copilot desktop](docs/howto/copilot-desktop.md), [VS Code](docs/howto/vscode.md), [Kiro](docs/howto/kiro.md).

## The Cairn app

On Windows, [install the Cairn app](#download): the standard way, Cairn in its own window, with a `cairn` command for your terminal. On Linux the same app comes as a `.deb` and an AppImage, with the releases that list them; there is no macOS app yet. From a clone on Linux or macOS (not tested in CI) or as a fallback (`--browser` on Windows), the same screens open in your browser with `cairn hub` (or `node cli/bin/cairn.mjs hub`); a tab opened by hand at `127.0.0.1` gets no data. It shows your week of AI work, the improvements waiting for you, your brains, packs and the agent team, your sessions, scheduled tasks, usage and the quality goals, and setup for each tool. Every change to your files shows a preview first. It runs on `127.0.0.1` only and needs no build. It goes online only for what you start or turn on (updates, pack and brain pulls, the Copilot quota): the list is in [SECURITY.md](SECURITY.md). See [How to use Cairn](docs/howto/hub.md).

The table below shows what else is on the left rail. Some of it is newer than the latest final release: the [release notes](CHANGELOG.md) say what each version holds.

| Screen | What you do there |
|---|---|
| **Improve** | See which behaviour checks you are failing and have the coach draft a fix. Nothing changes until you accept. |
| **Packs** | Turn packs on or off, switch single agents off, open every part of a pack and read its card: what it needs and can do. |
| **Create** | Make your own agents, skills, modes, rules, brain templates and packs, with the coach or a form. |
| **Sessions** | The [Workspace](docs/howto/workspace.md): run Claude Code, Copilot CLI, Kiro CLI or Codex sessions, answer their questions, see which agent works, change tool mid-conversation. One page holds every question waiting, work is sorted by project, and Creations shows what the sessions made. Each session works in your folder or on a separate copy, and you choose how much agents do alone. |
| **Scheduled** | Have an AI task or a script of yours run at the times you choose, within limits made for unattended work. |
| **Feedback** | Report a bug or an idea: the text is cleaned on your computer and opens as a GitHub issue that you send yourself. |

<table>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: light)" srcset="docs/readme/hub-brain-light.webp">
        <img src="docs/readme/hub-brain-dark.webp" alt="Brains screen: every brain as a cairn, with its notes, backup, privacy and health.">
      </picture>
      <b>Brains.</b> Every brain you connect, its backup to git, its privacy and its health. Cairn picks the brain that answers from its card; no model decides.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: light)" srcset="docs/readme/hub-team-light.webp">
        <img src="docs/readme/hub-team-dark.webp" alt="Team screen: the coordinator handing work to its specialists, grouped by model tier.">
      </picture>
      <b>Team.</b> Who hands work to whom, each agent's model tier, the skills they load, and a trace of every session.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: light)" srcset="docs/readme/hub-usage-light.webp">
        <img src="docs/readme/hub-usage-dark.webp" alt="Usage screen: each tool against its own budget, per day and per session.">
      </picture>
      <b>Usage.</b> Each tool in its own unit and against its own quota (AIU, tokens, Kiro credits), never added together.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: light)" srcset="docs/readme/hub-quality-light.webp">
        <img src="docs/readme/hub-quality-dark.webp" alt="Quality screen: the cost goal and the behaviour checks against their baseline.">
      </picture>
      <b>Quality.</b> The cost goal (credits per session against before Cairn) and the behaviour checks, replayed locally from recorded sessions.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: light)" srcset="docs/readme/hub-packs-light.webp">
        <img src="docs/readme/hub-packs-dark.webp" alt="Packs screen: each pack as a card with what it holds and its switch.">
      </picture>
      <b>Packs.</b> Each pack with what it holds; one switch per pack, and one per agent inside it.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: light)" srcset="docs/readme/hub-workspace-light.webp">
        <img src="docs/readme/hub-workspace-dark.webp" alt="Sessions screen: a live session with the steps of each agent and a question waiting for an answer.">
      </picture>
      <b>Sessions.</b> The Workspace: watch which agent does what and answer when one asks.
    </td>
  </tr>
</table>

## Documentation

| Start | Go further | Build with Cairn |
|---|---|---|
| [Getting started](docs/GETTING-STARTED.md) | [Architecture](docs/ARCHITECTURE.md) | [Contributing](CONTRIBUTING.md) |
| [User guide](docs/USER-GUIDE.md) | [Provider notes](docs/PROVIDER-NOTES.md) | [Specification](docs/SPEC.md) |
| [The app and `cairn hub`](docs/howto/hub.md), [desktop app](docs/howto/desktop.md) | [Checks and budgets](docs/CHECKS.md) | [Definition lint](docs/DEFINITION-LINT.md) |
| Your tool: [Claude Code](docs/howto/claude-code.md), [Codex](docs/howto/codex.md), [Copilot desktop](docs/howto/copilot-desktop.md), [VS Code](docs/howto/vscode.md), [Kiro](docs/howto/kiro.md) | [Transcript replay evaluation](docs/REPLAY.md) | [Cairn API](docs/hub/API.md) (local, on 127.0.0.1) |
| [Troubleshooting](docs/TROUBLESHOOTING.md) | [Hub performance](docs/PERFORMANCE.md) | [Deck branding and Slidev theme](docs/PACK-CAIRN-DECK.md) |
| [Workspace](docs/howto/workspace.md), [running on a schedule](docs/howto/schedule.md), [Kiro checklist](docs/KIRO-CHECKLIST.md) | [What Cairn guarantees](docs/GUARANTEES.md), [Threat model](docs/THREAT-MODEL.md), [Security standards](docs/SECURITY-STANDARDS.md) | [What 1.x keeps stable](docs/STABILITY.md), [Changelog](CHANGELOG.md) |

The same documentation, with search and an architecture explorer, is built into the app (`cairn hub`, then the book icon) and works offline. Use `npm test` and `npm run lint` for the project checks.

## License

Copyright 2026 Nathan Deblecker. Licensed under the [Apache License 2.0](LICENSE); see [NOTICE](NOTICE). The name and logo follow the [name policy](TRADEMARKS.md). Contributions are accepted under the same licence with a Developer Certificate of Origin sign-off (see [Contributing](CONTRIBUTING.md#licence-and-sign-off)). Security reports: [SECURITY.md](SECURITY.md); threat model: [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md).

## Where Cairn comes from

Cairn started as a personal project: a fully controlled agentic architecture for my own setup. As it grew, it opened up to contributions from a community.

## History of this repository

Cairn was first developed in a private repository, since deleted; this repository is now the only one. Its history up to the first public release was rebuilt from that repository: one commit per released version (tagged `v0.1.0` to `v0.9.0`), made from a cleaned snapshot of that version and dated with the release date of the changelog. Organisation-specific packs were removed from every snapshot and live in their own repositories. Everything after the first public release is ordinary history.

<p align="center"><sub>Pictures on this page: sample data drawn by the app (<code>node scripts/hub-playtest.mjs</code>) and <code>node scripts/readme-art.mjs</code>, in the Waymark identity (<a href="DESIGN.md">DESIGN.md</a>).</sub></p>
