# Cairn pilot: Kiro checklist

## Before you start

- Node 22.23.4, 24.22.1 or 26.12.1 or later on its line (`cairn doctor` names the patched minimum) and Git.
- A current Kiro installation.
- A local or pilot-provided brain folder.
- Never put passwords, tokens, customer data, or company secrets in test notes, screenshots, or issue reports.

## Install and verify

1. Clone Cairn and confirm the version:
   ```powershell
   git clone https://github.com/Nathan2BLK/C.A.I.R.N.git
   cd C.A.I.R.N
   node cli/bin/cairn.mjs --version
   ```
2. Set a launcher on `PATH`, or use the full `node cli\bin\cairn.mjs` command below.
3. Select the brain, initialize if needed, and install:
   ```powershell
   cairn brain info
   cairn doctor
   cairn install --dry-run
   cairn install --apply
   ```
   If creating a test brain, use `cairn init --vault C:\path\pilot-brain --git`, then set `CAIRN_BRAIN` to that folder and restart Kiro.
4. In Kiro, open the MCP view and confirm `cairn` is connected. Reload Kiro if the server is absent.

## First five things to try

1. Ask Kiro: “Use Cairn to show the brain context.”
2. Ask: “Search my brain for onboarding.”
3. Pick a result and ask for its summary, then an outline.
4. Ask Cairn to append a clearly marked test line to a pilot note's `Log` section.
5. Run `cairn brain lint` in a terminal and review the result.

Verify that Kiro exposes `brain_context`, `brain_search`, `brain_get`, `brain_new`, `brain_append`, `brain_link`, and `brain_log`. It should not expose private company tools unless separately approved.

## Report an issue

Include: Cairn version, `cairn doctor --json`, Kiro version, the exact prompt or command, expected versus actual behavior, and a short timestamped reproduction. Redact paths and content first. Do not attach the brain, `_brain/config.json`, MCP settings, tokens, or screenshots containing private notes.
