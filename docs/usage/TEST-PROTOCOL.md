# Usage sources: test protocol

Goal: for each surface, find out exactly which file, key and field a single message writes, and how fresh it is. The results confirm or correct [SOURCES.md](SOURCES.md). The probe reads only names, dates and numbers; it never reads message content or credentials, and it never touches Microsoft Copilot (`Microsoft.Copilot_*`, Microsoft 365).

## Before you start

- Run the commands from a plain PowerShell window, in the Cairn repo (or use `cairn` if it is installed):

  ```powershell
  node cli\bin\cairn.mjs usage probe snapshot
  node cli\bin\cairn.mjs usage probe diff
  ```

- `snapshot` saves `~\.cairn\usage\probe\<time>.json`. `diff` compares the latest snapshot with the state now, prints what changed and saves "now" as a new snapshot. A second `diff` therefore shows only what changed since the first one. To compare with an older snapshot, give its name: `usage probe diff 2026-12-08T11-15`.
- Keep the default `--surface all`: the point is to see where a message lands, including places you would not expect. `--json` gives the full list.
- **Background agents add noise.** Any running Copilot app or VS Code agent session also writes. Before each test, stop or let finish every other agent session (including the one you use to work with Cairn) and wait one minute.
- Use the **same model** for every Copilot test (a cheap one), and note it.
- Message to type each time: `Reply with the single word: ok`
- Note the credits used shown by each tool's own UI **before and after** each test. Copilot: the usage figure in GitHub's billing or Copilot settings page. Kiro: the usage panel.

## Steps for every test

1. Close what the section says.
2. `usage probe snapshot`
3. Type the message in the interface under test and wait until the answer is complete.
4. Wait 30 seconds, then `usage probe diff` (writes made during the turn).
5. Close the chat, session or app as the section says, wait 30 seconds, then `usage probe diff` again (writes made at shutdown).
6. Fill the section's row in the results table.

## Setups

### 1. VS Code alone, Chat panel

- Close the Copilot app, Kiro and any `copilot` terminal. Open VS Code with a small folder.
- Open the **Chat** panel (not the Agent view), start a new chat, run the steps, and close the chat tab at step 5.
- Expected (hypothesis): nothing in `vscode-chat.chat-sessions`; a new `copilot.session-state` session with `client_name` `vscode-agent-host` and new `copilot.session-store-db` rows, if the panel now runs on the agent host.

### 2. VS Code alone, Agent view

- Same as 1, but use the **Agent view** (agent sessions).
- Expected: new rows in `vscode-agent.agent-session-data` (`turns`, `total_nano_aiu`, `quota.premium_interactions.usedRequests`); a new `copilot.session-state` session (`vscode-agent-host`) with a `usage_record`; new `copilot.session-store-db` usage rows.
- Look at whether `quota.premium_interactions.usedRequests` moves and by how much, compared with the UI.

### 3. GitHub Copilot app alone

- Close VS Code and Kiro. Open the Copilot app and start a new session in a small project.
- At step 5, archive or close the session.
- Expected: `copilot-app.data-db` `sessions[<id>].total_nano_aiu` grows; new `copilot.session-store-db` rows; a `copilot.session-state` session with `client_name` `github/autopilot`; no quota anywhere.

### 4. Both open (VS Code Agent view and Copilot app)

- Open both. Take one snapshot, send the message in the **app** only, and diff. Then send it in **VS Code** only, and diff.
- Expected: each message shows up once, under its own client. Watch for a message counted twice (the same `total_nano_aiu` in two sessions) or a write made by the other app.

### 5. Copilot CLI

- Close VS Code, the app and Kiro. In a terminal, in an empty folder, run `copilot --version` and note the version (1.0.78 installed on 2026-12-08). If you choose to update the CLI first, note it.
- Run `copilot`, send the message, then `/exit` at step 5.
- Expected: a new `copilot.session-state` session. Note its `client_name` (unknown today), whether `session-store-db` rows appear, and whether any `quota` keys appear.

### 6. Kiro

- Close VS Code, the app and any `copilot` terminal. Open Kiro on a small folder.
- Run the steps with a Kiro chat. At step 5, close Kiro, then reopen it, wait 30 seconds and run one more `diff`.
- Expected: `kiro.sessions` gets a new `usage_summary` (credits). Note whether `kiro.state-vscdb` `usageState.usageBreakdowns[0].currentUsage` changes right after the turn, only after the reopen, or not at all, and whether `usageState.timestamp_iso` moves.

## Results

Fill one row per setup. "Consumption keys" and "Quota keys" are the probe lines that changed (copy them from the diff). "Delta" is the change in the probe value next to the change in the UI.

| # | Setup | Model | Time | UI before → after | Consumption keys that changed | Delta (probe / UI) | Quota or reset keys that changed | Written at turn or at close? | Notes |
|---|---|---|---|---|---|---|---|---|---|
| 1 | VS Code Chat | | | | | | | | |
| 2 | VS Code Agent view | | | | | | | | |
| 3 | Copilot app | | | | | | | | |
| 4a | Both, message in app | | | | | | | | |
| 4b | Both, message in VS Code | | | | | | | | |
| 5 | Copilot CLI | | | | | | | | |
| 6 | Kiro | | | | | | | | |

Keep the snapshot files: they hold no content and are the evidence for phase 2.
