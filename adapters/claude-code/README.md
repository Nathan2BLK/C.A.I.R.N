# Claude Code adapter

Cairn generates one Claude Code plugin from the enabled packs and regenerates it whenever the packs or the model tiers change. The plugin holds no logic: agents and skills are pack data, and its hooks (session start and end, after an edit) call the `cairn` command. Nothing in this folder names a pack, an agent or a skill.

## What is generated

| File | Content |
|---|---|
| `.claude-plugin/plugin.json` | Plugin metadata, the session hooks and the managed MCP servers, all inline |
| `agents/<name>.md` | One file per pack agent: description, tools, model, then the contract and the operating rules |
| `skills/<name>/SKILL.md` | Every skill of the enabled packs, plus personal skills |
| `README.md` | What the plugin is and how to regenerate or disable it |

The install target is `~/.claude/skills/cairn/`. A folder there that holds `.claude-plugin/plugin.json` is a skills-directory plugin: Claude Code loads it in place at the next session start as `cairn@skills-dir`, with no marketplace, no install command and no cached copy. Removing the folder, or `claude plugin disable cairn@skills-dir`, turns everything off at once.

## How Cairn principles map to Claude Code

| Principle | Rendering |
|---|---|
| Only the coordinator dispatches | The coordinator's `tools` holds `Agent(cairn:<role>, ...)` built from the roster, so a session started with `claude --agent cairn:coordinator` can start the listed roles and nothing else. No other agent has the `Agent` tool; an agent that asks for every tool gets `disallowedTools: Agent` |
| A model tier per agent | `light`, `standard` and `deep` become the aliases `haiku`, `sonnet` and `opus`. Aliases follow Claude Code's own catalogue, so a new model generation needs no change here. A user mapping in `models.modelMappings["claude-code"]` wins and may be an alias, a full model id or `inherit` |
| Neutral tool vocabulary | `capabilities.json` maps each capability (`read`, `search`, `edit`, `run`, `web`, ...) to Claude Code tool names. `Bash` and `PowerShell` are both listed so the same file works on Windows with or without Git Bash |
| Hooks only call the CLI | `SessionStart` runs `cairn hook session-start --harness claude-code`, whose output (the brain digest) is added to the session context. `SessionEnd` runs `cairn hook session-stop --harness claude-code`. `PostToolUse` on `Edit`, `Write` and `MultiEdit` runs `cairn hook post-edit --harness claude-code`: when the edited file is a brain note and the edit touched its front matter, the note is linted and its errors go back to Claude (`decision: block`, the edit stays); any other file prints nothing |
| Zero footprint elsewhere | Everything is inside the plugin folder. A plugin cannot ship a `CLAUDE.md`, so the operating rules are appended to every agent prompt instead of being written into the user's `~/.claude/CLAUDE.md` |

## Staying correct when Claude Code changes

1. `capabilities.json` is the dated record of everything this adapter assumes: manifest fields, agent frontmatter fields, tool names, hook events, model aliases, and what it avoids on purpose. It carries the date and the Claude Code version it was verified with, and the documentation pages it was verified against. `capabilityAge()` reports when the review period has passed.
2. Conformance tests (`test/claude-code-adapter.test.mjs`) fail when the generator emits a field, tool or event the list does not record.
3. Official validation: the same test file runs `claude plugin validate --strict` on the generated plugin. The workflow `.github/workflows/claude-code-plugin.yml` runs it with the newest Claude Code on every change to adapters or packs, and once a week.
4. Replay: recorded Claude Code hook payloads (`test/fixtures/claude-code/hooks/`) run through the real `cairn hook` command.

When the weekly run fails, read the validator message, update `capabilities.json` (and its date), then the generator if needed.

## Try it without installing

```
node adapters/claude-code/render-plugin.mjs --out /tmp/cairn-plugin
claude plugin validate /tmp/cairn-plugin --strict
claude --plugin-dir /tmp/cairn-plugin --agent cairn:coordinator
```

## Wiring

`cairn install` renders this adapter with the others (adapters/index.mjs). Only `~/.claude/skills/cairn` is an install root; Cairn never edits `~/.claude/settings.json` or `CLAUDE.md` files. `claude-code` is a harness for MCP declarations (the `cairn` server is written inline in plugin.json; servers the user adds in `~/.claude.json` count as configured), for the roster (packs may allow built-in agents such as `Explore`) and for model mappings (`modelMappings["claude-code"]`; without one the tier alias is used). User guide: [docs/howto/claude-code.md](../../docs/howto/claude-code.md).

Claude Code transcripts feed the usage ledger and `cairn eval replay` / `cairn eval baseline` (`core/transcripts/claude-code.mjs`, [docs/REPLAY.md](../../docs/REPLAY.md#claude-code)). Not wired yet: the context budget.
The context budget (`cairn budget`, `cairn check`) measures this plugin as Claude Code loads it: the operating rules once, the coordinator prompt, and the agent and skill lists ([docs/CHECKS.md](../../docs/CHECKS.md#claude-code)); `agentFileParts()` reads an agent file back for it. Claude Code transcripts feed the usage ledger. Not wired yet: reading them for `cairn eval replay`.
