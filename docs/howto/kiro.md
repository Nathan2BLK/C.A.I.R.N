# How to use Cairn in Kiro

Prerequisite: finish [Getting started](../GETTING-STARTED.md) (`cairn install --apply`, then `cairn doctor` shows Kiro as installed).

1. Restart Kiro and open a **new** chat session.
2. In the agent selector (bottom right, next to "Autopilot") open the list and pick **cairn-coordinator** under GLOBAL. The other roles are written as steering files, not as selectable agents.
3. Test: ask "search my brain for <a topic you know>". You should see the skill `cairn` loaded and a `@cairn/brain_search` call with results.

What Cairn installs for Kiro: steering files, the skill `cairn`, the `cairn-coordinator` agent, the MCP entry in `~/.kiro/settings/mcp.json` and session hooks. Kiro does not report token usage, so `cairn usage` shows zero for it.

Problems: see [Troubleshooting](../TROUBLESHOOTING.md) and [Provider notes](../PROVIDER-NOTES.md).
