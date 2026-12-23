---
title: FAQ
description: Short answers to the questions people ask before and after installing Cairn.
---

## Before you start

### Do I need to be a developer?

No. On Windows, install the app and follow the guided setup; everything is done with buttons, and you see changes to your files before they happen. See the [quick start](/docs/use/quick-start/).

### Is there a Linux or macOS app?

No. The app is for Windows only. On Linux, run Cairn from a clone (Node 22.23.4 or a newer patched release and Git): the same screens open in your browser. macOS works the same way but is not tested.

### Does Cairn cost anything or need an account?

No Cairn account. Cairn is free and open source. Your AI tools still count their own credits or tokens when you use them, including for Workspace sessions, scheduled AI tasks and the coach; Cairn's job is to help you spend fewer. A few optional things need a GitHub account (sending feedback, backing up a brain there).

### Does it send my data anywhere?

Cairn and the hub run on your laptop only (`127.0.0.1`), with no telemetry. Cairn goes online only for what you start or turn on, such as updates, pack downloads, a brain backup or your Copilot quota: see [SECURITY](/docs/reference/security/). Your AI tools send what you ask them to their own providers, as before.

### Will it change my projects?

Installing writes only in your user folders, where your tools look for their settings (`~/.copilot`, `~/.kiro`, `~/.claude`), and in its own folder (`~/.cairn`). Your code repositories never receive Cairn files. Agents you start in a folder from the Workspace or a scheduled task can edit files there, within the approvals you set.

### Can I undo the install?

Yes. Every install keeps a backup of the files it replaces. `cairn rollback` restores the last one. Removing a pack and installing again removes only the files Cairn wrote (they carry a marker).

## Using it

### Which agent do I pick?

`coordinator` in the Copilot app and VS Code, `cairn-coordinator` in Kiro, `cairn:coordinator` in Claude Code. It hands work to the specialists itself. See [Which tool do I use?](/docs/use/choose-your-tool/)

### My tool does not show Cairn.

Start a **new** session; restart the tool if needed. Tools load new agents and skills only when a session starts. In VS Code, the `cairn` tools may need to be switched on once in Customizations.

### Can I choose which agents I get?

Yes. On the **Packs** screen, turn packs on or off and switch single agents off. A few stay on: the coordinator, the coach, and agents a mode or your organisation needs.

### Can I make my own agents and skills?

Yes, on the **Create** screen, with `/create` in a chat with the coordinator, or with `cairn new`. See [Create your own](/docs/reference/user-guide/#create-your-own-agents-skills-modes-rules-and-brain-templates).

### Can several people write in the same brain?

Yes, through a git repository you all have. Set the brain to *Shared with a team* and choose, on each computer, whether it is sent every hour. When two people rewrote the same passage, both versions are kept for you to settle. See [shared mode](/docs/reference/user-guide/#cairn-brain-sync-save-a-brain-to-its-remote).

### Can Cairn run things on its own?

Only what you turn on, on the **Scheduled** screen, and only while Cairn runs. See [how to schedule tasks](/docs/use/tools/schedule/).

### Is what I type on the Feedback screen private?

It stays on your computer until you submit it on GitHub, where it is public. Cairn removes secrets, emails, paths, links and the words you list, but read the preview: it cannot know every name.

### What is my "brain"? Do I need Obsidian?

A folder of Markdown notes on your laptop. Obsidian is a comfortable editor for it, but optional: any text editor works, and the team reads and writes notes through Cairn. See [The brain](/docs/build/brain/).

### Can the AI read my private notes?

Not if they are marked private. Notes with `privacy: red` are never given to the AI tools, and the hub hides them unless you allow it in Settings (it tells you how many it hides).

### Why does the hub say "Sample data"?

The Cairn running in the background stopped (for example, you closed the terminal running `cairn hub`), so the page shows invented examples. Open the app or start the hub again and reload. You can also look at the samples on purpose by adding `?mock` to the address.

### Why are Copilot, Kiro and Claude Code numbers separate?

Each counts in its own unit: AI credits (AIU), Kiro credits and tokens. Cairn reads each from the files on your computer and never converts or adds them.

### A goal says "Not enough data".

The cost and quality goals compare sessions of the same size before and after you started with Cairn. They need a few on each side; "Not enough data" or "No clear change" is normal in the first weeks.

## For developers

### Why are there no npm dependencies?

Cairn runs on Node 22.23.4 or a newer patched release with built-in modules only, so installing it means cloning it. This documentation site is the one exception, and only for people who change it: its build tool lives in `docs-site/` and its output is committed. See [Contributing](/docs/build/contributing/).

### Where is the full command list?

The [CLI reference](/docs/reference/cli/), generated from `cairn help`.
