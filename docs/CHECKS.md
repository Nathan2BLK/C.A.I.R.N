# Checks and budgets

`cairn check` is the umbrella quality gate. `cairn budget` shows the context budgets on their own.

```
cairn check [--strict] [--json] [--home <dir>]
cairn budget [--json] [--home <dir>]
```

Both use the enabled pack selection (`cairn pack list`, `--home` or `CAIRN_HOME`) and measure the rendered install output, so what is counted is what the tool loads. Nothing is written to the install home.

## What `cairn check` runs

| Check | Finds |
|---|---|
| Definition lint | All `cairn lint definitions` findings (see [DEFINITION-LINT.md](DEFINITION-LINT.md)) |
| Budget | The `cairn budget` findings below |
| Render determinism | Renders the install (Copilot, VS Code, Kiro, Claude Code adapters) twice into temp directories and reports every file whose bytes differ or that exists in only one render (`render-determinism`) |
| Pack set | What the enabled packs did not load or had to resolve (`check: packs`): a pack skipped and why (`pack-skipped`), an unmet or disabled `requires` (`requires-disabled`, `requires-version`, `requires-missing`, `requires-cycle`, `requires-skipped`), a collision (`collision-cross-layer` warns: the earlier layer wins; `collision-same-layer` is an error: the later pack is skipped), a protected name (`coach-protected`), an invalid built-in entry (`builtins-invalid`), an unreadable or invalid artifact (`pack-artifact`), a name in the config that is not a pack (`pack-unknown`, warn) and a malformed config (`config-packs-invalid`), and a personal pack kind of the wrong type (`personal-pack-unreadable`, warn; reported by the Personal pack row). `cairn install` adds `lock-conflict`, `lock-invalid`, `lock-link-refused`, `personal-manifest-invalid` and `personal-manifest-link-refused` to its `warnings`. Every rule is described in [SPEC.md](SPEC.md), "Finding rules". Manifest findings (`pack-layer-claim` and others) are the lint's |
| Kiro conformance | Renders the install for Kiro (`check: kiro`, `core/check/kiro.mjs`) and reports, as errors: a Cairn role the coordinator cannot start (`kiro-dispatch-unreachable`: missing from its `subagent/` tools, e.g. an agent of an added pack), a `subagent/` entry with no agent file (`kiro-dispatch-unknown`), a selector that lets the coordinator start any agent (`kiro-dispatch-open`: `*`, `@builtin`, `subagent`), a specialist allowed to start agents (`kiro-specialist-dispatch`), no coordinator (`kiro-coordinator-missing`), an undocumented or CLI 2.x agent field (`kiro-agent-field`), a name that is not kebab-case or differs from its file (`kiro-agent-name`), no `skill://` resource (`kiro-agent-resources`), an agent field of the wrong type or a resource that is neither `file://`, `skill://` nor a knowledge base (`kiro-agent-field`, `kiro-agent-resources`; more than 32 `file://` resources warns), an unknown permission capability, effect or pattern list (`kiro-permission`), a hook file that is not a V3 `v1` document (`kiro-hooks`: CLI 2.x trigger, unknown field, action without its command or prompt, bad timeout, duplicate name; a PascalCase trigger Cairn has not verified warns), a skill Kiro would not load (`kiro-skill`: no front matter, name not its folder or not kebab-case up to 64, description missing or over 1,024), steering front matter Kiro would not read (`kiro-steering`: not first, unknown inclusion, `fileMatch` without pattern, `auto` without name and description; always-loaded over 40,000 characters warns), an MCP entry with both or neither of command and url or a field of the wrong type (`kiro-mcp`; an undocumented field, `autoApprove: ["*"]` or a disabled server warns), a CLI setting that would break Cairn's files (`kiro-setting`: an engine other than `v3`; a `chat.defaultAgent` naming no rendered Cairn agent warns) and a workflow recipe Kiro would refuse or fail (`kiro-workflow`: name not its file, unknown node type, duplicate id, a `cairn-*` agent not rendered, an undeclared input, a repeat without a valid cap or with two stop conditions, over 50 steps or 8 levels). A mode flow that is not rendered as a workflow is a `kiro-workflow` warning with its reasons |
| Organisation policy | `check: policy`: every violation of the `policy.json` of an installed org pack (`policy-pack-forbidden`, `policy-pack-not-allowed`, `policy-pack-required`, `policy-model-tier`, `policy-model-not-allowed`, `policy-preset-required`, `policy-cairn-version`, warn), a `policy.json` in a pack that is not an org pack (`org-policy-not-org`, warn: ignored), an invalid org policy (`org-policy-invalid`, error: not applied) and the policy of an org pack that does not load (`org-policy-not-loaded`, warn). See [SPEC.md](SPEC.md#organisation-policy) |
| Personal pack | A personal skill whose name a rendered core skill uses (in any letter case) is not rendered (core wins) and is reported (`personal-skill-collision`, warn); a personal skill folder whose name is not kebab-case is not rendered and is reported (`personal-skill-invalid-name`, warn); a personal skill that uses a protected name (`proposal-review`) is not rendered (`coach-protected`, error). See [AUDIT.md](AUDIT.md) |

A harness that cannot be rendered is a `render-failed` finding, never an omission. This includes an agent that requests a capability no adapter can render (the adapter throws instead of dropping it) and a coordinator contract without exactly one `## Team` anchor or, when packs contribute modes, without its two mode anchors. One bad pack no longer breaks the render: an invalid MCP declaration, an unreadable `agents.json`, an invalid roster line, modes file or built-in entry, or two packs of one layer defining the same agent, skill, server or mode skips that pack (the later id) with a `packs` finding while everything else renders. `--json` lists every finding, every measured artifact (`budget.harnesses[].artifacts`) and every compared file (`determinism.files`).

The coordinator's generated roster (one line per listed agent, one group per enabled pack) is part of the rendered coordinator, so it counts toward the coordinator budget, the always-loaded total and the pack addition. A test pins core + dev + brain-skill + an organisation pack (the `example-org` test fixture) within the coordinator (1,000), always-loaded (1,850) and pack-addition (200) budgets.

## `cairn doctor` findings

`cairn doctor` (and `--json`, field `findings[]`) reports what needs the user. Only server names are read from MCP configs and reported, never their values; a config file over 1 MB is not parsed (`mcp-config-unreadable`).

| Rule | Severity | Finds |
|---|---|---|
| `mcp-missing` | warn | An enabled agent requests `mcp:<server>` and a tool where Cairn is installed has no such server (`~/.copilot/mcp-config.json`; VS Code also `Code/User/mcp.json`; `~/.kiro/settings/mcp.json`). Gives the declaration's `configure` text and a JSON snippet built from the declaration |
| `mcp-undeclared` | warn | An enabled agent requests a server no enabled pack declares |
| `mcp-config-unreadable` | warn | A tool's MCP config is not valid JSON |
| `mcp-declaration-invalid` | warn | MCP access could not be checked (invalid declaration or pack selection) |
| `brain-on-path` | warn / info | The first runnable `brain` on PATH is the legacy `brain-cli` (warn) or unknown (info); every other `brain` found is listed (info). Search order is PowerShell's: per PATH entry (quotes removed) `.ps1`, then PATHEXT, then the extensionless shim (listed, not run by Windows). `brainOnPath` in the report has `status` (`cairn`, `legacy`, `other`, `absent`), `path` and every `candidates[]` entry classified |
| `vault-contract-legacy-cli` | warn | The vault `AGENTS.md` tells agents to run bare `` `brain <command>` `` (line numbers only; lines marked "legacy" are skipped) |
| `pack-skipped`, `pack-unknown`, `requires-*`, `collision-*`, `coach-protected`, `pack-artifact`, `builtins-invalid`, `config-packs-invalid` | warn / error | The same pack findings as `cairn check` (`check: packs`): a pack that does not load and why, a collision, an unmet requirement, a name in the config that is not a pack. Manifest findings of enabled packs (`pack-layer-claim`, `cairn-version-unsatisfied`, `kind-refused`, ...) are listed too |
| `policy-*`, `org-policy-*` | warn / error | The organisation policy findings of `cairn check` (`check: policy`); `policy` in the report names the org packs with a policy and counts the violations. `cairn policy` lists them in full |
| `pack-lock-drift`, `pack-unlocked` | info | A pack changed since the last install, or is enabled but not in `~/.cairn/packs.lock.json`; `cairn install --apply` refreshes the lock |
| `lock-invalid` | error | `packs.lock.json` is not valid; it is never overwritten (fix or delete it) |

`report.packs` lists `enabled`, `loaded`, `skipped` (pack, layer, rules), `lock` (path, drifted, unlocked, stale) and `userLayer` (enabled, `disabledBy` `flag` or `config`, the kinds the personal pack has, whether it is rendered). `cairn doctor --disable-user-layer` (or `cairn config set personal.enabled false` for good) renders as if the personal pack were off: the report shows the same checks without it, and `userLayer.preview` lists each rendered file that would change or disappear. It never writes: the personal pack's files and the config stay as they are.

`report.mcp.servers` lists each requested server, the agents that request it and its status per tool: `configured`, `missing`, `provided`, `n/a` or `unreadable`. `cairn install` (dry run and apply) adds the same MCP findings as `warnings`; servers the install itself writes (`managed`) are not reported.

Exit codes: 0 when clean or with warnings only; with `--strict`, 1 when there is any `warn` finding. An `error` finding (a pack identity or protection error from lint, a same-layer collision, an invalid lock) exits 1 without `--strict`. `info` findings (advisory budgets, deliberate lint choices such as an unrestricted agent) never fail. Usage errors exit 1. The pre-push hook and CI run `cairn check --strict`.

## Budgets

Words are whitespace-separated tokens of the rendered file (frontmatter and the managed marker included; for the Kiro agent JSON, its description and prompt). Limits are constants in `core/check/budget.mjs` (design PH-10 §2). Per decision D14 they warn first and block only with `--strict`.

| Budget | Words | Severity | Measured on |
|---|---|---|---|
| Always-loaded total | 1,850 (Claude Code: 3,050 = 1,850 + agent list 400 + skill list 800) | warn | instructions + coordinator; Claude Code also the agent list and the skill list |
| Compiled instructions | 600 | warn | Copilot `copilot-instructions.md`, Kiro `steering/cairn.md`, Claude Code the operating rules at the end of `agents/coordinator.md` |
| Coordinator | 1,000 | warn | Copilot `agents/coordinator.agent.md`, Kiro `agents/cairn-coordinator.json`, Claude Code `agents/coordinator.md` without the operating rules and the `tools:` line |
| Other agent | 700 each | warn | Copilot `agents/*.agent.md`, Kiro `agents/cairn-*.json` (description and prompt), Claude Code `agents/*.md` without the operating rules and the `tools:` line (Cairn's mapping to Claude Code tool names, not prompt text) |
| Agent list (Claude Code) | 400 | warn | `cairn:<name>: <description>` of every plugin agent |
| Skill list (Claude Code) | 800 | warn | `cairn:<name>: <description> <when_to_use>` of every skill the model may invoke |
| SKILL.md body | 1,500 | info (advisory) | `skills/*/SKILL.md` without frontmatter |
| Pack addition | 200 per pack | info (advisory) | instruction and coordinator words that disappear when the pack is left out (on Claude Code too: what a pack adds to the agent and skill lists is held by their own limits); the `core` pack is the base and is covered by the instructions and coordinator budgets |

### Claude Code

Claude Code has no instructions file: a plugin cannot ship a `CLAUDE.md`, so the adapter appends the operating rules to every agent prompt (`adapters/claude-code`). The budget reads the plugin as Claude Code loads it for a session led by `claude --agent cairn:coordinator`, where every turn holds:

- **instructions**: the operating rules, split out of `agents/coordinator.md` at their heading (`# Cairn operating rules`, or `## Personal rules` without the core pack). They are counted once; each agent's own figure (`coordinator`, `agent`) leaves them out, as Copilot and Kiro count their instructions file apart from the agent files. Every agent file must end with the same rules: one that does not is a `budget-claude-code-rules` warning, since its own figure would then include or miss them.
- **coordinator**: the rest of `agents/coordinator.md` (frontmatter, contract, roster, modes, the Claude Code note).
- **agent list** (`agentList`): Claude Code shows the main thread every agent it can start, by name and description, to choose a delegate. Every plugin agent is counted (an upper bound: the coordinator itself and roles outside its `Agent(...)` allowlist may not be shown).
- **skill list** (`skillList`): Claude Code lists every skill's name and description (`when_to_use` appended) on every turn; the body loads only when the skill is used. A skill with `disable-model-invocation: true` is not listed (its description is not in context, per the Claude Code skills documentation); it is reported in `notListed`, not counted.

In `--json`, the Claude Code harness has `agentList`, `skillList` and `notListed`, and its artifacts include `agents/coordinator.md#operating-rules` and the two lists beside the rendered files. Each list counts words of `cairn:<name>: <text>`; Claude Code's own cut of a long description (1,536 characters) is not applied. Hooks (the session-start digest) and MCP tool definitions are not counted, as on the other harnesses.

Kiro loads steering files without an `inclusion` header on every turn. Only `steering/cairn.md` is always included; roles are Kiro custom agents (`agents/cairn-<role>.json`), loaded only when the coordinator starts one. A role steering file that would load every turn (an older render) is a `budget-unbudgeted-always-loaded` warning, so `--strict` fails.
