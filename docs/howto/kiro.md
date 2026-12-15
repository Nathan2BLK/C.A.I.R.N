# How to use Cairn in Kiro

Prerequisite: finish [Getting started](../GETTING-STARTED.md) (`cairn install --apply`, then `cairn doctor` shows Kiro as installed).

1. Restart Kiro and open a **new** chat session.
2. In the agent selector (bottom right, next to "Autopilot") open the list and pick **cairn-coordinator** under GLOBAL. This is the recommended entry point: it can route work to every enabled specialist. Specialist agents such as `cairn-jira-expert` are also selectable directly when you already know which one you need.
3. Test: ask "search my brain for <a topic you know>". You should see the skill `cairn` loaded and a `@cairn/brain_search` call with results.

What Cairn installs for Kiro:

| File | What it does |
|---|---|
| `~/.kiro/steering/cairn.md` | The Cairn rules, always included |
| `~/.kiro/skills/<name>/SKILL.md` | The skills of the enabled packs |
| `~/.kiro/agents/cairn-<role>.json` | One custom agent per enabled role, with its tools, model (from tiers), steering and skills. Only `cairn-coordinator` can start sub-agents |
| `~/.kiro/settings/mcp.json`, entry `cairn` | The brain tools. Reads (`brain_ask`, `brain_search`, `brain_get`, `brain_context`, `brain_digest`, `brain_handoff_latest`) run without a prompt (`autoApprove`); every write still asks. On Windows the entry starts Node with Cairn's CLI file (Kiro starts MCP servers without a shell, which cannot find the `cairn.cmd` of a global npm install); elsewhere it starts `cairn` |
| `~/.kiro/hooks/cairn.json` | Session start: the brain digest. After a compaction: the digest again. After the agent writes a brain note: its lint errors, so the agent fixes them. Session end (CLI) |
| `~/.kiro/workflows/cairn-implement.workflow.json`, `cairn-validate.workflow.json` | The `IMPLEMENT` and `VALIDATE` modes as Kiro workflows (dev pack): planner, then developer, then qa, each in its own session |

Run a workflow in the Kiro CLI with `/workflow run cairn-implement --task "..."` (workflows need `chat.enableWorkflows`); in the IDE, ask Kiro to run `cairn-implement` for your task.

Settings Cairn can manage for you (`~/.cairn/config.json`, block `passthrough.kiro`, see [Provider notes](../PROVIDER-NOTES.md#native-tool-options-passthrough)): `settings` such as `"chat.defaultAgent": "cairn-coordinator"` to open every Kiro CLI chat on the coordinator, native MCP fields of the `cairn` server, and agent fields Cairn does not own (`excludedTools`, `includePowers`...). Cairn never writes `permissions.yaml`, `sandbox.json` or a workspace `.kiro` folder: those stay yours.

Kiro does not report token usage, so `cairn usage` shows zero for it.

Problems: see [Troubleshooting](../TROUBLESHOOTING.md) and [Provider notes](../PROVIDER-NOTES.md).
