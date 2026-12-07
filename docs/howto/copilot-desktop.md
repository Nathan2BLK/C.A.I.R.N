# How to use Cairn in the GitHub Copilot desktop app

Prerequisite: finish [Getting started](../GETTING-STARTED.md) (`cairn install --apply`, then `cairn doctor` shows Copilot as installed).

1. Open the app and start a **new** session (an open session does not pick up new tools).
2. Open **Customization** and check:
   - **MCP Servers**: `cairn` has a green check. If it is off, switch its toggle on.
   - **Skills**: `cairn` is listed.
3. In the agent picker choose **coordinator**. The other roles (planner, developer, qa, committer, docs-keeper, brain-keeper) are sub-agents that the coordinator calls; they are not listed on purpose.
4. Test: ask "search my brain for <a topic you know>". You should see `brain_search` results from your notes.

If another plugin (for example `agent-dev-team`) is enabled, it ships agents with the same names. Disable it to avoid duplicates.

Problems: see [Troubleshooting](../TROUBLESHOOTING.md) and [Provider notes](../PROVIDER-NOTES.md).
