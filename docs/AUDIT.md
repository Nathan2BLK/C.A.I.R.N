# Audit and proposals

`cairn audit` looks at how your install is used and where it is heavy, without calling a model. `cairn propose` turns an audit finding into a reviewed change to your personal pack. The coach drafts; the CLI applies; you decide.

```
cairn audit [--days N] [--json] [--home <dir>] [--no-collect]
cairn propose new --from-audit <finding-id> --kind <instruction-add|skill-add|note> --file <draft.md> [--home <dir>]
cairn propose list|show <id>|accept <id>|reject <id> [--reason <text>]|revert <id> [--json] [--home <dir>]
```

## Audit checks

`--days` sets the window (default 30). Packs are the enabled packs plus the personal pack when it has content. Every check either runs or is listed as `not-run` with a reason, in the text output and in `notRun` of `--json`; nothing is skipped silently.

Before the checks, the audit collects usage into the ledger the cost check reads, like `cairn usage collect --since <days>d`, from the transcript roots it reads (`CAIRN_COPILOT_SESSIONS`, `CAIRN_KIRO_SESSIONS`, `CAIRN_USAGE_LEDGER`). It prints `Usage collected: <added> new row(s) (<scanned> scanned).`; `--json` and the saved audit have `usageCollect`. `--no-collect` skips it and the output says so. A collection error is a warning (on stderr too with `--json`) and the audit goes on.

| Check | Finds | Severity | Not run when |
|---|---|---|---|
| `budgets` | Budgets over their limit or within 10% of it (always-loaded, instructions, coordinator, each agent, each skill, each pack addition), measured like `cairn budget` | warn when over, info when near or advisory | never (a harness that cannot render is a `render-failed` finding) |
| `unused` (copilot) | Installed agents never dispatched (`task`) or selected (`subagent.selected`, how the coordinator is used), and installed skills never loaded, in Copilot sessions written in the window | info | no transcripts at `~/.copilot/session-state` (or `CAIRN_COPILOT_SESSIONS`), no session in the window, or the transcript root cannot be read |
| `unused` (kiro) | The same, in Kiro sessions (`~/.kiro/sessions`, or `CAIRN_KIRO_SESSIONS`): dispatches (`invoke_sub_agent`), the selected custom agent (`agentMode`, `cairn-<role>` counts as `<role>`) and skill loads (`load_resource skill::<name>`, disclosed skills). Subjects end in `@kiro`, so ids differ from the Copilot findings | info | no Kiro transcripts, no session in the window, or the Kiro root cannot be read |
| `steering` (kiro) | `kiro-role-steering-always-loaded`: a `cairn-<role>.md` role file Kiro included (`steering_inclusion`) in a turn that started after the installed copy in `~/.kiro/steering/` was written with `inclusion: manual`. Evidence: session ids, turn count, per-file counts, `manualSince`. The summary also counts role inclusions before that time and role files installed without `inclusion: manual`. The file time stands for the install time, so a later `cairn install` moves it forward | warn | no Kiro transcripts or no session in the window, or no installed role file has `inclusion: manual` |
| `duplicates` | Same agent or skill name in two packs (only one copy installs), near-identical descriptions, and repeated paragraphs (12+ tokens) between agents and skills, within and across packs. Token-overlap Jaccard >= 0.6 | info | never |
| `drift` | Installed files that are modified or missing since the last install (`core/install/drift.mjs`) | warn | no install manifest (`cairn install --apply` not run) |
| `replay` | Failing and invalid scenarios in the latest `~/.cairn/evals/results/replay-*.json`; without results, a `replay-not-run` finding with the command `cairn eval replay` | warn; info for not run | never |
| `cost` | Top 5 sessions by cost per native unit (never converted) from `~/.cairn/usage/ledger.jsonl` (or `CAIRN_USAGE_LEDGER`), with share of the window total, tokens and dispatch, skill and turn counts from the Copilot or Kiro transcript. `ledger-stale`: sessions with a transcript in the window but no ledger row at all; evidence `sessions`, `withLedger`, `withoutLedger`, `byHarness`, `days` and `zeroUsage`. Copilot sessions whose `session.shutdown` totals are all 0 (no model call) are left out of these counts and listed by id as `zeroUsage` (evidence, cost summary and a text line); sessions without a shutdown event stay in. It is reported even when the ledger is missing or empty | info; warn for `ledger-stale` | no ledger or no valid ledger row in the window and no transcript session to flag (malformed or invalid rows are counted in the reason), or the Copilot transcript root cannot be read |

Each finding has a stable `id` (`<check>-<hash of check, rule and subject>`), `check`, `rule`, `severity`, `subject`, `message` and `evidence`. Evidence holds counts, names, file names and session ids only; the unused usage summary lists only names in the installed inventory and counts any other agent or skill name under unrecognized. Message text and tool argument values stay inside the transcript reader and are never output or stored.

The last audit is saved to `~/.cairn/audit/latest.json`; `cairn propose new` looks the finding up there. The audit is advisory and exits 0; usage errors exit 1.

## Proposal lifecycle

```
cairn audit --json            -> coach drafts a file per finding
cairn propose new ...         -> proposed   (~/.cairn/proposals/<id>.json)
cairn propose accept <id>     -> accepted   (written to ~/.cairn/packs/personal/)
cairn propose reject <id>     -> rejected
cairn propose revert <id>     -> reverted   (exactly what accept wrote is removed)
cairn install --apply         -> renders the personal pack
```

Intake refuses:
- a proposal without evidence: `--from-audit` is required and must be a finding id in the saved audit;
- content that the secret scan (`core/security`) flags, naming the category and line, never the value;
- an empty draft or one that contains proposal marker comments;
- a `skill-add` without SKILL.md frontmatter (`name` in kebab-case, `description`), or whose name is a skill any shipped pack defines, or that already exists in the personal pack;
- the same content of the same kind that is already proposed or accepted.

The proposal file records `status`, `created`, `decided`, `reverted`, `reason`, `contentHash`, the content, and the evidence (finding id plus a copy of the finding and its evidence).

Accept re-checks the content hash, the secret scan and the name collision, then writes only inside `~/.cairn/packs/personal/`:

| Kind | Written to |
|---|---|
| `instruction-add` | a delimited block appended to `instructions.md` |
| `skill-add` | `skills/<name>/SKILL.md` |
| `note` | `notes/<id>.md` (kept for reference, not rendered) |

Accept takes the skill folder name from the validated frontmatter and refuses if the proposal's recorded `target.skill` differs. It records each write (file, operation, hash, whether accept created the file, and the directories it created). Revert removes exactly that block or file and leaves other content byte for byte; it deletes `instructions.md` only if accept created it (a file that existed before, even empty, gets its previous content back), and removes only the directories accept created, and only when they are empty. It refuses without changing anything if a written file was edited since. Accept never touches repository packs or core contracts, and nothing is written outside the Cairn home: every write and delete by accept, revert, proposal saves and audit saves is refused when any existing path component below the Cairn home is a symlink or junction, or resolves outside it. Run `cairn install --apply` to render.

`--home` moves only the Cairn home (audit, proposals, personal pack, default ledger). It does not change where transcripts are read: set `CAIRN_COPILOT_SESSIONS` for the Copilot session root, `CAIRN_KIRO_SESSIONS` for the Kiro session root (installed steering is read from `steering/` beside it) and `CAIRN_USAGE_LEDGER` for the ledger.

## Personal pack rendering

When `~/.cairn/packs/personal/` has instructions or skills, the install renders it as the `personal` pack:

- Instructions are appended after the core instructions under a `## Personal rules` heading: in `~/.copilot/copilot-instructions.md` (Copilot and VS Code) and `~/.kiro/steering/cairn.md` (Kiro). Proposal markers are not rendered.
- Personal skills render like other skills, after core skills. Names compare case-insensitively. On a name collision the core skill wins; `cairn check` reports `personal-skill-collision` (warn). A skill folder whose name is not lowercase kebab-case (for example `Review`) is not rendered; `cairn check` reports `personal-skill-invalid-name` (warn).
- `cairn budget` and `cairn check` count the personal pack as a pack addition (advisory, 200 words), so it stays visible; its words also count toward the instructions and always-loaded budgets.

## Coach role

The coach cannot run commands. The coordinator runs `cairn audit --json` and gives the output to the coach in the brief. The coach cites finding ids and drafts one file per proposal (an instruction bullet, a SKILL.md or a note). The user runs `cairn propose new` with those files, reviews with `cairn propose show`, and accepts or rejects. The CLI applies; the coach never edits the personal pack.
