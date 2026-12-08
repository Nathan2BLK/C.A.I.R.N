---
title: FAQ
description: Short answers to the questions people ask before and after installing Cairn.
---

## Before you start

### Do I need to be a developer?

No. You need to type a few commands once, in PowerShell, to download Cairn and open the hub. After that, the [Cairn Hub](/docs/use/hub-tour/) does the rest with buttons, and each change shows a preview first.

### Does Cairn cost anything or need an account?

No account. Cairn itself is free to run and makes no internet call. Your AI tools (Copilot, Kiro) still count their own credits when you use them; Cairn's job is to help you spend fewer.

### Does it send my data anywhere?

No. Cairn and the hub run on your laptop only (`127.0.0.1`). They have no telemetry and do not upload notes, usage or anything else.

### Will it change my projects?

No. Cairn writes only in your user folders, where Copilot, VS Code and Kiro look for their settings (`~/.copilot`, `~/.kiro`) and in its own folder (`~/.cairn`). Your code repositories never receive Cairn files.

### Can I undo the install?

Yes. Every install keeps a backup of the files it replaces. `cairn rollback` restores the last one. Removing a pack and installing again removes only the files Cairn wrote (they carry a marker).

## Using it

### Which agent do I pick?

`coordinator` in the Copilot app and VS Code, `cairn-coordinator` in Kiro. It hands work to the specialists itself. See [Which tool do I use?](/docs/use/choose-your-tool/)

### My tool does not show Cairn.

Start a **new** session; restart the tool if needed. Tools load new agents and skills only when a session starts. In VS Code, the `cairn` tools may need to be switched on once in Customizations.

### What is my "brain"? Do I need Obsidian?

A folder of Markdown notes on your laptop. Obsidian is a comfortable editor for it, but optional: any text editor works, and the team reads and writes notes through Cairn. See [The brain](/docs/build/brain/).

### Can the AI read my private notes?

Not if they are marked private. Notes with `privacy: red` are never given to the AI tools, and the hub hides them unless you allow it in Settings (it tells you how many it hides).

### Why does the hub say "Sample data"?

The terminal window running the hub was closed, so the page shows invented examples. Start the hub again and reload. You can also look at the samples on purpose by adding `?mock` to the address.

### What do "exact" and "estimated" mean next to numbers?

Copilot records the exact credits of each call on your laptop, so its numbers are exact. Kiro does not record them per call, so Cairn estimates them. The two are never added together.

### A goal says "Not enough data".

The cost and quality goals compare sessions before and after you started with Cairn. They need a few sessions on each side; this is normal in the first weeks.

## For developers

### Why are there no npm dependencies?

Cairn runs on Node 22 or later with built-in modules only, so installing it means cloning it. This documentation site is the one exception, and only for people who change it: its build tool lives in `docs-site/` and its output is committed. See [Contributing](/docs/build/contributing/).

### Where is the full command list?

The [CLI reference](/docs/reference/cli/), generated from `cairn help`.
