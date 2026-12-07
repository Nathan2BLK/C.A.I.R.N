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
| Render determinism | Renders the install (Copilot, VS Code, Kiro adapters) twice into temp directories and reports every file whose bytes differ or that exists in only one render (`render-determinism`) |
| Personal pack | A personal skill whose name a rendered core skill uses (in any letter case) is not rendered (core wins) and is reported (`personal-skill-collision`, warn); a personal skill folder whose name is not kebab-case is not rendered and is reported (`personal-skill-invalid-name`, warn). See [AUDIT.md](AUDIT.md) |

A harness that cannot be rendered is a `render-failed` finding, never an omission. `--json` lists every finding, every measured artifact (`budget.harnesses[].artifacts`) and every compared file (`determinism.files`).

Exit codes: 0 when clean or with warnings only; with `--strict`, 1 when there is any `warn` finding. `info` findings (advisory budgets) never fail. Usage errors exit 1. The pre-push hook and CI run `cairn check --strict`.

## Budgets

Words are whitespace-separated tokens of the rendered file (frontmatter and the managed marker included; for the Kiro agent JSON, its description and prompt). Limits are constants in `core/check/budget.mjs` (design PH-10 §2). Per decision D14 they warn first and block only with `--strict`.

| Budget | Words | Severity | Measured on |
|---|---|---|---|
| Always-loaded total | 1,850 | warn | instructions + coordinator |
| Compiled instructions | 600 | warn | Copilot `copilot-instructions.md`, Kiro `steering/cairn.md` |
| Coordinator | 1,000 | warn | Copilot `agents/coordinator.agent.md`, Kiro `agents/cairn-coordinator.json` |
| Other agent | 700 each | warn | Copilot `agents/*.agent.md`, Kiro `steering/cairn-*.md` |
| SKILL.md body | 1,500 | info (advisory) | `skills/*/SKILL.md` without frontmatter |
| Pack addition | 200 per pack | info (advisory) | always-loaded words that disappear when the pack is left out; the `team` pack is the base and is covered by the instructions and coordinator budgets |

Kiro loads steering files without an `inclusion` header on every turn. Only `steering/cairn.md` is always included; role files `steering/cairn-<role>.md` are rendered with `inclusion: manual` and the Kiro coordinator reads them when it dispatches. A role file that would load every turn is a `budget-unbudgeted-always-loaded` warning, so `--strict` fails.
