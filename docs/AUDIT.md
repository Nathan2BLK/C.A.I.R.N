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
| `budgets` | Budgets over their limit or within 10% of it (always-loaded, instructions, coordinator, each agent, each skill, each pack addition), measured like `cairn budget`, in the tools Cairn is set up in (all of them before the first install) | warn when over, info when near or advisory | never (a harness that cannot render is a `render-failed` finding) |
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

The proposal file (schema `cairn.proposal/2`, below) records `status`, `history`, `created`, `decided`, `reverted`, `reason`, `contentHash`, the files, and the evidence (finding id plus a copy of the finding and its evidence). Files written by earlier versions (`cairn.proposal/1`, one `content` string) are still read, normalised in memory, and saved back in their own shape when a decision changes them; they are never migrated.

Accept re-checks the content hash, the secret scan, the name collision and the preview (a proposal whose preview is `blocked`, including a kind that cannot describe itself, is refused), then writes through the kind's write root (the personal pack, `~/.cairn/packs/personal/`, for the three kinds below; see "Two write roots"):

| Kind | Written to |
|---|---|
| `instruction-add` | a delimited block appended to `instructions.md` |
| `skill-add` | `skills/<name>/SKILL.md` |
| `note` | `notes/<id>.md` (kept for reference, not rendered) |

Accept takes the skill folder name from the validated frontmatter and refuses if the proposal's recorded `target.skill` differs. It records each write (file, operation, hash, whether accept created the file, and the directories it created). Revert removes exactly that block or file and leaves other content byte for byte; it deletes `instructions.md` only if accept created it (a file that existed before, even empty, gets its previous content back), and removes only the directories accept created, and only when they are empty. It refuses without changing anything if a written file was edited since. Accept never touches repository packs or core contracts, and nothing is written outside the Cairn home: every write and delete by accept, revert, proposal saves and audit saves is refused when any existing path component below the Cairn home is a symlink or junction, or resolves outside it. Run `cairn install --apply` to render.

## Proposal schema `cairn.proposal/2`

```json
{ "schema": "cairn.proposal/2", "id": "20261208135500-a1b2c3d4", "kind": "note", "author": "audit",
  "status": "proposed", "created": "2026-12-08T13:55:00.000Z", "decided": null, "reverted": null, "reason": null,
  "history": [ { "status": "proposed", "at": "2026-12-08T13:55:00.000Z", "reason": null } ],
  "contentHash": "<64 hex>", "bytesHash": "<64 hex>", "target": {},
  "evidence": { "findingId": "…", "check": "…", "rule": "…", "severity": "…", "subject": "…", "message": "…", "evidence": {}, "audit": {} },
  "files": [ { "path": "notes/20261208135500-a1b2c3d4.md", "content": "…\n" } ],
  "config": [],
  "protected": false, "checks": [ { "name": "validate", "status": "pass" } ], "written": [] }
```

- `files[]` are paths relative to the personal pack (`/` separated, no `..`, no `:`, backslash, control character or `< > " | ? *`, no Windows reserved names such as `CON` or `NUL`, no segment ending in a dot or space) with the text to write. `config[]` holds `{ key, value }` changes for kinds on the config root. A proposal on the personal root has no `config`; a proposal on the config root has no `files`.
- `contentHash` is the canonical hash from `core/spec/hash.mjs`: sha256 over the files sorted by path, each as `path\0content\0`, text normalised (LF, no BOM, no trailing whitespace on a line or at the end). Each config change counts as a virtual file `config:<key>` whose content is the canonical JSON of the value (keys sorted). Because that normalisation ignores trailing spaces, `bytesHash` also covers the exact bytes (same layout, no normalisation); accept refuses unless both match.
- `history` lists every status the proposal had, with the time and (for a rejection) the reason. `decided`, `reverted` and `reason` stay as before for existing readers.
- `protected` and `checks` are computed by the kind's preview. The values stored at intake are only a snapshot: every reader (CLI, hub) recomputes them and ignores the stored ones, and a kind that cannot be described is reported as protected. A change is protected when its kind says it touches protected text (for example coordinator text) or its preview shows the always-loaded budget rising. Screens must show the flag. "A protected proposal is never auto-accepted" is a rule for future automation: there is no auto-accept in Cairn today, and the rule is enforced where auto-accept is introduced.
- `recordHash` (set at accept) is sha256 over the proposal id, `contentHash` and the whole `written` record. Revert and preview refuse an accepted proposal whose record no longer matches it. It catches edits and bugs, not an attacker who can also recompute it; revert therefore re-validates every recorded byte, hash, size, directory and previous value itself (see below).
- Paths may contain `{id}` in a kind's draft; intake replaces it with the proposal id (the id comes from the content hash before the replacement, so the same content proposed twice is still caught as a duplicate).
- `written` is the undo record accept stores, one entry per write: `create-file`, `append-block`, `remove-file` (the removed bytes are kept, base64, up to 256 KiB, and a file holding a secret is refused) on the personal root, and `set-key` or `unset-key` on the config root (key, whether it existed, the previous value, a hash of the value written, and the parent objects accept created).

## Two write roots

| Root | Where | Rules |
|---|---|---|
| `personal` | `~/.cairn/packs/personal/` | every write through `safeHomePath` (no link anywhere below the Cairn home); only text files; at most 64 files of 256 KiB; the secret scan runs on every file |
| `config` | `~/.cairn/config.json` | the kind declares `configKeys` (dotted paths, `*` is exactly one segment, never only `*`); a key outside them is refused at intake, preview and accept, and by the context if a kind tries it anyway; values must be plain JSON, at most 64 KiB and 8 levels deep, with no secret; the previous value is recorded (and refused if it already looks like a secret); revert refuses, changing nothing, when the key was changed, removed or set again since accept; keys `__proto__`, `constructor` and `prototype` are never allowed |

A kind writes only to the root it declares. `config.json` is rewritten as formatted JSON (two spaces); other keys keep their values. JSON artifacts (for example a future `builtins.d/<proposalId>.json`) are one file per proposal, so create-file and revert are reused. One proposal writes each file or config key once (a second write is refused, and revert refuses a record that lists one twice), and `appendBlock` must append the text of the proposal's own file for that path. Accept is all or nothing: if a later write fails, what the proposal already wrote is undone; if that undo fails too, the original error stays first and says so.

Revert validates before it writes: the record hash; for `remove-file` the base64, size (at most 256 KiB), the hash of the bytes and a secret scan of the restored text; for config keys the allowlist, the previous value (plain JSON, size, no secret) and the `createdParents`; for every entry that each recorded directory is a parent of the file it wrote. Directories are removed only when listed, a parent of that file, inside the personal pack (or `packs` above it), and empty. Any failure changes nothing and the proposal stays `accepted`. The checked steps then run one after the other, last write first. If the disk fails in the middle, the steps already done stay done and the proposal stays `accepted`; check the files before retrying, because an already undone block or file is then reported as edited or absent. Revert works from the record, so it still works if the kind module is no longer installed (except config keys, whose allowlist belongs to the module).

Values that look like secrets never leave the store: `ctx.config.get`, the descriptor (`previous`, `value`), `cairn propose ... --json` and the hub's proposal endpoints show `[redacted: looks like a secret]` instead. Descriptors are frozen copies; the live proposal is never frozen.

## Kind modules and the preview descriptor

Each kind is a module in `core/proposals/kinds/<kind>.mjs` registered in `core/proposals/kinds/index.mjs`. The three built-in kinds (`instruction-add`, `skill-add`, `note`) are modules like any other.

```js
export default {
  kind: 'my-kind',                    // kebab-case
  title: 'Short name for screens',
  writeRoot: 'personal',              // or 'config' (then also configKeys: ['packs', 'templates.defaults.*'])
  draft({ content }) { return [{ path: 'things.d/{id}.json', content }]; },   // optional: what `propose new --file` builds
  validate(proposal, ctx) { ctx.checkFiles(proposal); /* kind rules; throw ctx.refuse(…) */ return {}; },  // returns the target
  preview(proposal, ctx) { return { summary, changes: [fileChange(…)], undo, followUp? }; },
  apply(proposal, ctx) { return { written: [ctx.personal.createFile(path, text)] }; },
  revert(record, ctx) { return ctx.undo(record); },
};
```

To add a kind: write the module, add one import and one entry to `core/proposals/kinds/index.mjs`, give it a test that accepts, reverts and shows each refusal, and document it here. `ctx` offers `personal.createFile`, `appendBlock`, `removeFile`, `config.get`, `set`, `unset`, `checkFiles`, `checkConfig`, `refuse`, `assertNoSecret` and `undo`. There is no other way to write, so the safe-path, secret, link, journal and rollback guarantees apply to every kind. Kinds validate at intake, at preview and again at accept (`ctx.phase`: `intake`, `preview`, `accept`).

`previewProposal({ home, id })` (`core/proposals/preview.mjs`) returns the descriptor the hub, `cairn propose show` and every kind rely on. It is deeply frozen and its shape is pinned by `test/proposals-contract.test.mjs`; a change needs a new `schema` version. The kind returns `{ summary, changes, undo, followUp?, alwaysLoadedDelta?, protectedReasons?, checks? }` and the registry completes and checks the rest.

```json
{ "schema": "cairn.proposal-preview/1", "id": "…", "kind": "instruction-add", "status": "proposed",
  "title": "Personal rule", "summary": "Add a rule to your personal instructions",
  "writeRoot": "personal",
  "effects": { "layer": "personal", "writeRoot": "personal", "alwaysLoadedDelta": null },
  "changes": [ { "root": "personal", "operation": "append-block", "target": "instructions.md",
                 "summary": "Append this text as a marked block at the end of instructions.md",
                 "bytes": 35, "lines": 1, "previous": null, "value": null } ],
  "touches": { "files": ["instructions.md"], "keys": [] },
  "checks": [ { "name": "schema", "status": "pass", "detail": "cairn.proposal/2" },
              { "name": "content-hash", "status": "pass", "detail": null },
              { "name": "validate", "status": "pass", "detail": null } ],
  "blocked": null, "protected": false, "protectedReasons": [],
  "undo": "Revert removes exactly that block and leaves every other byte of instructions.md as it was; it refuses if the block was edited since.",
  "followUp": "Run `cairn install --apply` to render the personal pack." }
```

- `writeRoot` is `personal` or `config`; every change has that `root`. `operation` is `create-file`, `append-block`, `remove-file`, `set-key` or `unset-key`. `target` is a path in the personal pack or a dotted config key; `touches` lists them. `bytes` and `lines` describe file text (null for keys and removals); `previous` and `value` describe config keys (null for files).
- `checks[].status` is `pass`, `fail` or `skipped` (validate is skipped once a proposal is no longer `proposed`). Any `fail` sets `blocked` to the reason, as does a `preview()` that throws; accept refuses a proposal with `blocked`.
- `alwaysLoadedDelta` is `null` or `{ <harness>: words }`; a rise sets `protected`. `protected` is true exactly when `protectedReasons` is not empty.
- The hub returns it as `preview` in `GET /api/proposals/<id>` and in the preview of the `proposal-accept` action; the existing fields (`content`, `files` as written files in the list, the `plan.files` shape) are unchanged.

`--home` moves only the Cairn home (audit, proposals, personal pack, default ledger). It does not change where transcripts are read: set `CAIRN_COPILOT_SESSIONS` for the Copilot session root, `CAIRN_KIRO_SESSIONS` for the Kiro session root (installed steering is read from `steering/` beside it) and `CAIRN_USAGE_LEDGER` for the ledger.

## Personal pack rendering

When `~/.cairn/packs/personal/` has instructions or skills, the install renders it as the `personal` pack:

- Instructions are appended after the core instructions under a `## Personal rules` heading: in `~/.copilot/copilot-instructions.md` (Copilot and VS Code) and `~/.kiro/steering/cairn.md` (Kiro). Proposal markers are not rendered.
- Personal skills render like other skills, after core skills. Names compare case-insensitively. On a name collision the core skill wins; `cairn check` reports `personal-skill-collision` (warn). A skill folder whose name is not lowercase kebab-case (for example `Review`) is not rendered; `cairn check` reports `personal-skill-invalid-name` (warn).
- `cairn budget` and `cairn check` count the personal pack as a pack addition (advisory, 200 words), so it stays visible; its words also count toward the instructions and always-loaded budgets.

## Coach role

Proposals are drafted on request, never on their own. On the hub's Improvements screen, "What Cairn found" lists the failing behaviour checks of the latest audit; "Draft a fix" opens the coach's chat on the page with those finding ids. The coach drafts one file per finding (an instruction bullet or a SKILL.md) and records it with `cairn propose new`, which only adds it to the list. From a terminal, give the coordinator the output of `cairn audit --json` and ask the coach for the same thing. The user reviews and accepts or rejects (the screen, or `cairn propose show`, `accept`, `reject`). The CLI applies; the coach never edits the personal pack.
