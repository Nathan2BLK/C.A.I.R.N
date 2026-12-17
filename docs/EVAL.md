# Retrieval evaluation

For behavior evaluation over recorded agent sessions (`cairn eval replay`, `cairn eval compare`, `cairn eval baseline`), see [REPLAY.md](REPLAY.md). For speed and answer size on 10 000 and 50 000 notes, see the [big-brain benchmark](BENCHMARK.md).

`cairn brain eval` measures the vault retrieval index with a JSON query set:

```json
[
  {
    "query": "how to restore a backup",
    "expect": ["Procedures/Restore From Backup.md", "note-restore"],
    "notes": "optional context for maintainers"
  }
]
```

The query set must match the vault it runs against (the repo's `evals/brain/queries.json` targets `test/fixtures/eval-vault`, so set `CAIRN_BRAIN` to that path; against your real vault it scores 0%). Run it from the vault or with `CAIRN_BRAIN` set:

```sh
cairn brain eval --set evals/brain/queries.json --k 5
cairn brain eval --set evals/brain/queries.json --k 5 --min 0.85 --json
```

The report includes recall at k, mean reciprocal rank (MRR), nDCG at k (binary relevance), a 95 % bootstrap interval for each of the three (`interval`, fixed seed, 2000 resamples over questions), latency p50/p95, and incomplete queries. Compare two runs by their intervals: when they overlap, the change is not shown to be real. Below 40 questions the report adds a note that the interval is wide; about 40 labelled questions are what IR studies need for a trustworthy 95 % interval (arXiv 2407.02464). `--min` makes the command exit 1 when recall is lower than the threshold.

To build a personal set, collect 20–50 real questions you ask of the vault and save them as `_brain/eval/queries.json` in the brain: `cairn brain eval` then uses that file when `--set` is not given. For each one, list the note paths or frontmatter IDs that a good result should contain. Include exact titles, paraphrases, acronyms and common aliases, light typos, and queries combining several terms. Review misses after meaningful retrieval or note metadata changes, but keep the set local when questions could expose private topics.

## Question kinds and the multilingual set

An entry may carry a `kind`. The report then adds `byKind` (recall and MRR per kind), so one weak family of questions cannot hide behind a good average:

```json
{ "query": "tax return", "expect": ["fr-impots"], "kind": "cross-language" }
```

An entry may also carry `also`, the other phrasings an agent would pass (`brain search --also`): `evals/brain/queries-multilingual-also.json` is the cross-language family with the question added in the other language (recall at 5: 100 %, against 42 % for the same questions alone).

`evals/brain/queries-multilingual.json` (50 questions) targets `test/fixtures/eval-vault-multilingual` (28 invented notes in French, English, Chinese and Japanese). Its kinds: `fr-same`, `en-same`, `fr-no-accents`, `fr-morphology`, `no-space` (Chinese and Japanese) and `cross-language` (a question in one language, the note in another). `--strategy scan|fts` runs the set on one retrieval path. Measured on this set, recall at 5:

| Kind | Lexical only | With `glossary.sample.json` as `_brain/glossary.json` |
|---|---|---|
| Same language, accent-free, morphology, no-space | 100% | 100% |
| Cross-language | 42% (scan), 25% (FTS candidates) | 92% |

`test/brain-ladder.test.mjs` pins these floors, including the cross-language gap: it is the number an optional semantic index provider has to beat before it is worth its cost.

## Controlled experiments (`cairn eval run`)

> **Early feature.** This arrives in Cairn 1.1. In earlier versions it is switched off: turn it on in Settings > Early features, or with `cairn config set preferences.earlyFeatures experiments` (see [Early features](USER-GUIDE.md#early-features)).

`cairn eval replay` and `cairn eval baseline` read what already happened. They compare *before* with *after*, and a before/after comparison is confounded: the model, the tasks, the day, the quota and the person's habits all changed too. `cairn eval run` makes the comparison **paired and controlled** instead: the same tasks, run for each of two named setups (arms), in a fresh folder each time, judged by an oracle that never asks a model.

```sh
# 0. Once per tool: the isolated profile and the exact sign-in step (nothing of your own tool folders is used).
cairn eval profile --tool copilot

# 1. What would run, in which order, and what it could cost. No model is called, no result is written.
cairn eval run --suite evals/tasks --tool copilot --arms baseline,cairn --reps 3 --dry-run

# 2. The real run: confirm, set the cap, go. (A tool that reports its cost live takes --cap 5usd.)
cairn eval run --suite evals/tasks --tool copilot --arms baseline,cairn --reps 3 --max-sessions 18 --seed 42
```

| Option | Meaning |
|---|---|
| `--suite <dir>` | A folder of tasks: `<dir>/<id>/task.json` (below). |
| `--tool <id>` | Any tool `cairn workspace tools` reports as found (`copilot`, `kiro`, `claude-code`...). Nothing is hard-coded to one tool. |
| `--arms <a,b>` | Exactly two of `baseline`, `cairn`, `candidate`. |
| `--candidate <path>` | The agent, skill, instruction or rule under test (needed when `candidate` is an arm). |
| `--reps N` | Repetitions of each task per arm (default 3, at most 50). |
| `--model <id>` | The same model for every session (default: the tool's own default; it is recorded either way). |
| `--cap 5usd` / `--max-sessions N` | The spend cap (below). One of them is required for a real run. |
| `--seed S` | Seeds the schedule (default: random, recorded in the result). |
| `--split tune\|heldout\|all` | Which tasks (default `tune`; `heldout` tasks are for final checks, use them sparingly). |
| `--task <id,id>` | Only these tasks. |
| `--dry-run` | Print the plan and stop. |
| `--yes` | Start without the confirmation question (the cap is still required). |
| `--json` | The plan or the result as JSON. |
| `--brain-fixture <folder>`, `--pass-env <NAME>` | The fixture brain of the `cairn` and `candidate` arms; a tool credential variable to keep (see Profiles). |
| `--profile <arm>=<folder> --profile-env <NAME>` | Instead of the isolated profiles: folders you prepared (see Profiles). |

### Arms

An arm is a labelled **profile**: what the agent tool is given. A comparison is always between two of them.

- `baseline`: no Cairn: no instructions, agents, skills, hooks or Cairn MCP server.
- `cairn`: the Cairn render for that tool, with a **fixture** brain (`test/fixtures/eval-vault`), never your own.
- `candidate`: the `cairn` profile **plus one new definition** under test (`--candidate <path>`). Use `--arms cairn,candidate` to find out whether a new agent, skill, instruction or rule really works better than the current setup, with the same tasks and the same schedule.

### The schedule

Every task runs once per arm and repetition. Within a task, the arm that goes first alternates between repetitions and which arm starts comes from the seed; the (task, repetition) pairs are shuffled with the seed, so a slow hour or a quota change does not fall on one arm. The same seed gives the same schedule (`--dry-run` prints it). Each session gets a **new folder** under the OS temp folder (created with `mkdtemp`, deleted afterwards); the agent never sees a file from a previous session.

### Tasks (`cairn.eval-task/1`)

`evals/tasks/<id>/task.json`; `id` equals the folder name. Three small examples ship in `evals/tasks`.

```json
{
  "schema": "cairn.eval-task/1",
  "id": "fix-add",
  "family": "bugfix",
  "split": "tune",
  "prompt": "The function `add` in src/math.mjs returns the wrong result. Fix it.",
  "fixture": { "kind": "dir", "path": "fixture" },
  "oracle": { "kind": "node-test", "hiddenDir": "hidden", "allowedPaths": ["src/**"], "forbiddenPaths": ["checks/**"], "onlyExtensions": [".mjs"] },
  "approvals": { "commands": [["node", "--test"]] },
  "script": [{ "afterEvent": "tool.call:edit", "action": "interrupt" }, { "afterEvent": "turn.ended", "action": "send", "text": "Now add a test." }],
  "expects": ["07-small-fix-inline"],
  "timeoutSec": 300,
  "maxTurns": 3
}
```

- `fixture`: `{ "kind": "dir", "path" }` is copied into the session folder; `{ "kind": "generator", "module", "seed" }` names a `.mjs` file that exports `generate({ seed, dir })` and returns `{ prompt, hidden: { "<relative path>": "<content>" }, meta }`. A generator must be **deterministic** (the runner builds the fixture twice and refuses the task when the two differ) and writes the starting files into `dir`. It is code that runs on your computer: use only suites you trust. Paths in a task are resolved from the task's folder and must stay inside the suite's parent folder (`evals/`), so tasks can share a generator or a fixture.
- `oracle`: judged from the folder alone, after the session. `scope` first: what the agent added, changed or deleted must match `allowedPaths`, must not match `forbiddenPaths` (globs: `**` any depth, `*` within a folder) and must have one of `onlyExtensions`. `node-test` then writes the hidden tests into the folder (**only after the session ended**) and runs them with `node --test`; it passes when the tests pass **and** the scope holds. `files` judges the scope only (`"allowedPaths": []` means "change nothing"). Hidden test files are `*.test.*`, `*.spec.*`, `*.check.*` or anything under `test/`, `tests/` or `checks/`: name static ones `*.check.mjs` so `npm test` of this repository does not discover them.
- `approvals.commands`: the **only** commands the runner approves: argument prefixes, matched word by word (the program name ignores its folder and `.exe`). Anything else is refused. See below.
- `script` (optional): steps in order, each waiting for its own event. `afterEvent` is an event type or `type:subtype` (`tool.call:edit`, `tool.call:execute`, `turn.ended`, `turn.ended:cancelled`); `action` is `interrupt` or `send` (a follow-up message). A step that never fired is listed in the result (`script.unfired`), not dropped.
- `expects`: replay scenario ids (`evals/scenarios`) the session is expected to satisfy. Recorded for a later replay of the session logs; not judged here.
- Unknown fields are ignored and listed as warnings. An invalid task stops the run with every reason (nothing is skipped silently).

### Approvals: one voice, the same in every arm

The runner is the person of the session. It answers each permission request from the **task**, not from the arm or the tool:

| Request | Answer |
|---|---|
| Run a command | Only one plain command (no pipe, redirect, chaining or substitution) that starts with an `approvals.commands` prefix. |
| Edit a file | Only inside the session folder, a file Cairn's edit guard accepts (no links, nothing that runs code or configures a tool), and inside the oracle's scope. |
| Read or search, think, plan, hand off to a sub-agent | Allowed (reads only inside the session folder). |
| Fetch, delete, move, MCP or any other tool | Refused. |

Only "allow once" is ever chosen, never "always" (nothing is written into the profile's settings). Every decision is counted in the session (`approvals.byRule`, and the refused ones with what was asked, `approvals.refusedList`), so a tool that is refused something its arm needs is visible, not silent.

### Spend

Every tool counts in its **own unit** (`usd-estimate`, `credits`, `premium-requests`, `tokens`), as `cairn workspace tools` shows. Units are never added or converted.

- A tool that reports its cost while a session runs (today: Claude Code, in dollars) takes `--cap 5usd`: the cap is written in the tool's unit; the runner stops **between sessions** when it is reached and passes the remaining dollars to the session itself (`--max-budget-usd`).
- A tool that does not (Copilot CLI, Kiro CLI) cannot be capped in money while it runs. The runner says so and requires `--max-sessions N`, which is enforceable. The cost is still reported afterwards where the tool or the usage ledger has it; otherwise the session says `unreported`, with the tokens the tool did report.
- A real run needs one of the two even with `--yes`. `--dry-run` always prints the matrix and either an estimate from the mean of your last experiment with that tool (per unit) or `cost: unknown until a pilot has run`. Run a pilot with `--reps 1` first.
- When the cap is reached the run ends with status `aborted`, exit code 2, the sessions that did not run listed in `skipped` and their pairs marked `incomplete`.

### Profiles

The arms must differ only by what is being tested, so the tool is never started on your real `~/.copilot` or `~/.claude`. Cairn builds the arms in `~/.cairn/evals/profiles/<tool>/` and starts the tool with a **fake home folder** (`HOME` and `USERPROFILE`) and the tool's own configuration-folder variable pointed inside it (`COPILOT_HOME`, `CLAUDE_CONFIG_DIR`). It never reads, copies or writes your real tool folders or credentials (a test runs the whole build against a fake home and proves it). Cairn's own pointers (`CAIRN_BRAIN`, `CAIRN_HOME`, the hub token) are removed from every session.

- **Sign in once, inside the profile.** `cairn eval profile --tool copilot` prints the exact command for your shell (it sets the variables, then runs the tool's own login) and where the folder is. The sign-in stays in that folder; one folder serves every arm. Variables that carry your own tool credentials (`GH_TOKEN`, `GITHUB_TOKEN`, `COPILOT_GITHUB_TOKEN`, `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`) are removed from the sessions; `--pass-env NAME` lets one named variable through when you rely on it.
- **Arms.** Each arm is rendered first, by the tool's Cairn adapter, into a private build folder. `baseline` is empty, plus the control files that are the same in every arm (for Copilot, `settings.json` with `memory: false`, because its memories belong to the GitHub account, which a folder cannot isolate). `cairn` is what `cairn install` renders (the default packs) with a fresh copy of the **fixture brain** (`test/fixtures/eval-vault`, or `--brain-fixture <folder>`), reset before every session. `candidate` is `cairn` plus the candidate, saved through the code behind `cairn new`, so it is checked by the same definition lint (`core/author/check.mjs`, `core/lint/definitions.mjs`) and refused when it has an error, even in `--dry-run`. Warnings are listed and recorded.
- **Candidate forms.** `--candidate <SKILL.md or its folder>` (a skill); `<name>.md` with front matter `name`, `description` and optionally `tools: [read, search]`, `roster`, `tier` (an agent: it joins the roster, the entry agent stays the same in both arms); a `.json` agents.json entry; or a `.md` with one rule per line (at most 10, added to the personal rules). One definition per candidate. Only `SKILL.md` of a skill folder is rendered, and the verdict says so.
- **Applied before every session.** The arm's definitions (the *surface*: instructions, agents, skills, hooks, MCP configuration, settings) are written over the live folder before each session, replacing the other arm's; the tool's own state (sign-in, sessions, caches) is left alone. The **manifest hash** is SHA-256 over the sorted (path, file hash) pairs of the surface; an MCP configuration contributes its server **names** only, not the commands and paths that start them, so the same setup hashes the same on another machine. It is recorded per arm, checked before the session and again after it: a changed profile (also one the tool changed itself) ends the run and names the files (`aborts[].changed`).
- **Evidence.** After each session the runner checks that the tool left its session in the isolated profile (`session-state/<id>` for Copilot, `projects/*/<id>.jsonl` for Claude Code). If not, the run stops after that session (`isolation-unconfirmed`): your real profile may have been used.
- **Entry agent.** In the `cairn` and `candidate` arms the session asks for the Cairn coordinator (`coordinator` for Copilot, `cairn:coordinator` for Claude Code); `baseline` runs the tool's default agent. The request is recorded (`agent.requested`).
- **The Cairn MCP server.** In those two arms the runner approves an MCP call that names `cairn` (the fixture brain); every other MCP or "other" request stays refused.
- **Which tools.** Copilot CLI and Claude Code. Kiro CLI is **refused**: it documents no variable or flag that moves its configuration folders. Codex has no Cairn render. `cairn eval run --dry-run` says so, and a real run refuses with the same text.
- **Not verified** (each result file lists these under the arm's `isolation.unverified`): that Claude Code honours `CLAUDE_CONFIG_DIR` and loads the plugin from `skills/cairn` of that folder (documented upstream, not run here); that sessions land in the isolated folder (checked after every session); how sign-in behaves when the tool keeps its token in the system credential store (Copilot does, and a folder cannot separate that store); that Copilot applies the requested entry agent; that `CLAUDE_CODE_DISABLE_AUTO_MEMORY` and `DISABLE_AUTOUPDATER` have an effect. `APPDATA` and `LOCALAPPDATA` are not redirected (the tool's disposable cache stays shared). Run a pilot of one pair first (`--reps 1 --max-sessions 2`) and read `isolationEvidence` in the result.
- **Bring your own folders** (escape hatch): `--profile baseline=<folder> --profile cairn=<folder> --profile-env COPILOT_HOME` points the tool at folders you prepared (hashed, not checked, marked `isolation: unverified`).

### The result

`~/.cairn/evals/results/experiment-<date>-<id>.json`, schema `cairn.experiment/1`, rewritten after every session (a crash leaves a valid file with status `running`): the tool and its version, the model, the seed, the arms with their profile manifest hashes, the caps, one record per session (arm, task, repetition, order, session id and log in `~/.cairn/evals/runs/<id>/workspace/sessions/`, wall time, turns, how it ended, tokens, cost in the tool's unit, approvals, script steps, MCP servers the tool reported, the oracle's verdict with the scope violations and the test tail), one record per **pair** (`both-pass`, `both-fail`, `<arm>-only`, `incomplete`) and a summary per arm. No significance test is computed: the discordant pairs are the evidence, and a few pairs cannot show a real difference. Exit code 0 when finished, 2 when aborted (cap, interruption or a changed profile), 1 on an error.

Experiment sessions are kept in their own folder (`evals/runs/<id>`), not in the Workspace history of the hub, so a pilot cannot push your own sessions out of it.

### What this does not do

- It does not read the usage ledger after the run: a cost that the tool did not report stays `unreported`.
- It does not call a model to judge anything: the oracle is tests and file rules.
- It does not compute significance or recommend a change.
