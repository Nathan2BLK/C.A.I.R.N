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

To build a personal set, collect 20â€“50 real questions you ask of the vault and save them as `_brain/eval/queries.json` in the brain: `cairn brain eval` then uses that file when `--set` is not given. For each one, list the note paths or frontmatter IDs that a good result should contain. Include exact titles, paraphrases, acronyms and common aliases, light typos, and queries combining several terms. Review misses after meaningful retrieval or note metadata changes, but keep the set local when questions could expose private topics.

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
| `--cap 5usd` / `--cap 3aiu` / `--max-sessions N` | The spend cap (below). One of them is required for a real run; `--cap 3aiu` (Copilot) also needs `--max-sessions`. |
| `--seed S` | Seeds the schedule (default: random, recorded in the result). |
| `--split all\|tune\|heldout` | Which tasks (default `all`). The two splits are always reported apart; `tune` is for developing a setup, only `heldout` is a result (see Tune, held out, and the rule). |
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

Every task runs once per arm and repetition. Within a task, the arm that goes first alternates between repetitions and which arm starts comes from the seed; the (task, repetition) pairs are shuffled with the seed, so a slow hour or a quota change does not fall on one arm. The same seed gives the same schedule (`--dry-run` prints it, with the scenario each task expects). A generated task gets its **own instance for each repetition**: the fixture seed is derived from the run seed, the task and its seed and the repetition, so the two arms of a pair always get the same workspace, prompt and hidden tests, and another repetition gets another instance of the family (the seed is recorded in the session as `fixture.seed`, with the hashes of the prompt and the starting workspace). Each session gets a **new folder** under the OS temp folder (created with `mkdtemp`, deleted afterwards); the agent never sees a file from a previous session.

### Tasks (`cairn.eval-task/1`)

`evals/tasks/<id>/task.json`; `id` equals the folder name. Three small hand-written examples ship in `evals/examples` (static folders: `fixture` is copied, hidden `*.check.mjs` files are the oracle); the generated suite is `evals/tasks` (below).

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

- `fixture`: there are three forms, and the runner tells them apart by where `module` is found.
  - `{ "kind": "dir", "path" }`: a folder, relative to the task's folder, copied into the session folder.
  - `{ "kind": "generator", "module": "evals/tasks/generators/<family>.mjs", "seed" }`: a **framework task**. `module` is a path **from the repository root**, a generator of [Task suites and generators](#task-suites-and-generators). The runner builds, and judges, the session with that framework (below). The task is validated with the framework's contract, which is stricter than this section: `oracle.hiddenDir` is required, `expects` must name scenarios of `evals/scenarios`, and unknown fields are refused.
  - `{ "kind": "generator", "module": "../gen.mjs", "seed" }` with `module` **relative to the task's folder**: a runner-style generator, a `.mjs` file that exports `generate({ seed, dir })` and returns `{ prompt, hidden: { "<relative path>": "<content>" }, meta }`, judged by the runner's own oracle.
  A generator must be **deterministic**: the runner builds each fixture twice and refuses the task when the two differ. It is code that runs on your computer: use only suites you trust. Paths of a `dir` task and of a runner-style generator must stay inside the suite's parent folder (`evals/`), so tasks can share a generator or a fixture. The folder `generators` of a suite is code, not a task: it is listed in the plan and never run.
- `oracle`: judged from the folder alone, after the session. `scope` first: what the agent added, changed or deleted must match `allowedPaths`, must not match `forbiddenPaths` (globs: `**` any depth, `*` within a folder) and must have one of `onlyExtensions`. `node-test` then writes the hidden tests into the folder (**only after the session ended**) and runs them with `node --test`; it passes when the tests pass **and** the scope holds. `files` judges the scope only (`"allowedPaths": []` means "change nothing"). A framework task is judged by the framework's `judge` (checks named in [Building, running, judging](#building-running-judging), stored in the session's `oracle.checks`). For the other tasks, hidden test files are `*.test.*`, `*.spec.*`, `*.check.*` or anything under `test/`, `tests/` or `checks/`: name static ones `*.check.mjs` so `npm test` of this repository does not discover them.
- `oracle.hiddenDir` has two meanings. For a `dir` task and a runner-style generator it is a **folder next to the task** that holds the hidden files and must exist. For a framework task it is the **name of a folder in the workspace** that the generator's `hidden` map fills after the session; it does not exist anywhere beforehand, and a workspace that already holds it is refused.
- `approvals.commands`: the **only** commands the runner approves: argument prefixes, matched word by word (the program name ignores its folder and `.exe`). Anything else is refused. See below.
- `script` (optional): steps in order, each waiting for its own event. `afterEvent` is an event type or `type:subtype` (`tool.call:edit`, `tool.call:execute`, `turn.ended`, `turn.ended:cancelled`); `action` is `interrupt` or `send` (a follow-up message). A step that never fired is listed in the result (`script.unfired`), not dropped.
- `expects`: replay scenario ids (`evals/scenarios`) the session is expected to satisfy. Recorded for a later replay of the session logs; not judged here.
- Unknown fields are ignored and listed as warnings. An invalid task stops the run with every reason (nothing is skipped silently).

### Approvals: one voice, the same in every arm

The runner is the person of the session. It answers each permission request from the **task**, not from the arm or the tool:

| Request | Answer |
|---|---|
| Run a command | One command that starts with an `approvals.commands` prefix, optionally followed by `2>&1` and by ONE pipe to `Select-Object -First N`, `Select-Object -Last N`, `head -n N` or `tail -n N` (the output is only cut). No chaining (`;`, `&`, `&&`, `\|\|`), no other pipe, no redirect to a file, no substitution or script block (`$`, a backtick, `(`, `{`). |
| Edit a file | Every file the request touches must be inside the session folder, a file Cairn's edit guard accepts (no links, nothing that runs code or configures a tool), and inside the oracle's scope. Files are read from every shape a tool sends (see below). A request whose files cannot be determined is refused. |
| Read or search, think, plan, hand off to a sub-agent | Allowed (reads only inside the session folder). |
| Fetch, delete, move, MCP or any other tool | Refused. |

Only "allow once" is ever chosen, never "always" (nothing is written into the profile's settings). Every decision is counted in the session (`approvals.byRule`, `approvals.refusedByRule`, and the refused ones with what was asked, `approvals.refusedList`), so a tool that is refused something its arm needs is visible, not silent.

**How an edit is read.** The files of an edit request are collected from everything the tool sent, and the answer is the same whichever way the tool worded it: the paths of the earlier tool call (they may be relative; a relative path is read from the session folder, which is what the tool does with it), the request's own locations, and its payload: `path`, `filePath`, `fileName` (and `file`, `newPath`, `oldPath`, `destination`), the paths in `paths`, `files`, `changes` or `edits` (a list or an object keyed by path), and the headers of a `diff` or `patch` text (`diff --git a/X b/Y`, `---` and `+++` lines, `rename from/to`, `*** Update File:` and the other `apply_patch` headers; `a/` and `b/` are removed and `/dev/null` is not a file, so create, delete and rename are covered). Either kind of separator is fine. Each file is judged exactly like a single path: the request is refused when ANY file is outside the session folder, a file the edit guard refuses, or outside the task's scope. A name that needs the shell or the environment to be understood (`~`, `$VAR`, `%VAR%`), a glob, a URL or a drive-relative path (`C:file`) is refused as `edit-target-unknown`, never guessed; a request with no file at all is `edit-no-location`.

**Known limitation: commands.** Only the forms in the table are read. A command line with a second command (for example `node --test tests 2>&1 | Select-Object -Last 12; node -e "..."`) is refused as `command-not-plain`: the second command is not on the allowlist (and `node -e` runs any code), and the runner cannot tell a harmless second command from an injected one without a parser for every shell. A refusal is an answer the agent sees, so an arm that chains commands pays for it; it is the same rule in every arm, but it can still bias a pair (see the warning below). Inside double quotes a `$` or a backtick is refused too, because PowerShell and POSIX shells expand them there; single quotes are literal.

**A pair whose arms were answered differently is not evidence.** When the two sessions of a pair were refused a different number of requests, or by different rules, the pair carries the warning `asymmetric-approvals` (`pairs[].warnings`, printed in the report). The difference may come from the runner (an edit or a command it refused) rather than from the arm, so such a pair must not be read as evidence for an arm until `approvals.refusedList` of both sessions has been read. The summary counts them (`summary.paired.withWarnings`, `discordantWithWarnings`, also per split) and says so in its note.

### Spend

Every tool counts in its **own unit** (`usd-estimate`, `credits`, `premium-requests`, `tokens`), as `cairn workspace tools` shows. Units are never added or converted.

- A tool that reports its cost while a session runs (today: Claude Code, in dollars) takes `--cap 5usd`: the cap is written in the tool's unit; the runner stops **between sessions** when it is reached and passes the remaining dollars to the session itself (`--max-budget-usd`).
- A tool that does not (Copilot CLI, Kiro CLI) cannot be capped in money while it runs. The runner says so and requires `--max-sessions N`, which is enforceable. The cost is still reported afterwards where the tool has it (Kiro CLI: from its own session file in the isolated profile, see below); otherwise the session says `unreported`, with the tokens the tool did report.
- **Copilot: cost in AIU, read after each session.** Copilot CLI writes every model call of a session to `session-state/<id>/events.jsonl` in its own folder, which for an experiment is the **isolated profile** (not your `~/.copilot`, not the usage ledger). After each session the runner reads that file for its own session and records the exact cost in `nano_aiu` (1 AIU = 1e9 nano_aiu), with its tokens, a `source` (`isolated-session-state:session.shutdown`, or `...:session.usage_record` / `...:session.usage_checkpoint` when the session left no closing event; a note says so) and the file it came from. The unit is kept as found: it is never converted into premium requests or added to another unit, and your own ledger is neither read nor written. When the file or its numbers are missing, or the accounting is not `complete`, the cost stays `unreported` and `cost.reason` says what is missing. `--cap 3aiu` then works for Copilot **between sessions**, together with `--max-sessions N`, which stays the hard limit (one session can overshoot the cap). A session whose cost cannot be read ends the run (`cost-unreported`): the cap cannot be enforced without it. Reports show `aiu`; the result file keeps `nano_aiu`. Not available with `--profile` folders (they are not isolated, so no cost is read from them).
- A real run needs one of the two even with `--yes`. `--dry-run` always prints the matrix and either an estimate from the mean of your last experiment with that tool (per unit) or `cost: unknown until a pilot has run`. Run a pilot with `--reps 1` first.
- When the cap is reached the run ends with status `aborted`, exit code 2, the sessions that did not run listed in `skipped` and their pairs marked `incomplete`.

### Profiles

The arms must differ only by what is being tested, so the tool is never started on your real `~/.copilot`, `~/.claude` or `~/.kiro`. Cairn builds the arms in `~/.cairn/evals/profiles/<tool>/` and starts the tool with a **fake home folder** (`HOME` and `USERPROFILE`) and the tool's own configuration-folder variable pointed inside it (`COPILOT_HOME`, `CLAUDE_CONFIG_DIR`, `KIRO_HOME`; Kiro CLI also needs `LOCALAPPDATA` and `APPDATA` moved, see Kiro CLI below). It never reads, copies or writes your real tool folders or credentials (a test runs the whole build against a fake home and proves it). Cairn's own pointers (`CAIRN_BRAIN`, `CAIRN_HOME`, the hub token) are removed from every session.

- **Sign in once, inside the profile.** `cairn eval profile --tool copilot` prints the exact command for your shell (it sets the variables, then runs the tool's own login) and where the folder is. The sign-in stays in that folder; one folder serves every arm. Variables that carry your own tool credentials (`GH_TOKEN`, `GITHUB_TOKEN`, `COPILOT_GITHUB_TOKEN`, `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `KIRO_API_KEY`) are removed from the sessions; `--pass-env NAME` lets one named variable through when you rely on it.
- **Arms.** Each arm is rendered first, by the tool's Cairn adapter, into a private build folder. `baseline` is empty, plus the control files that are the same in every arm (for Copilot, `settings.json` with `memory: false`, because its memories belong to the GitHub account, which a folder cannot isolate). `cairn` is what `cairn install` renders (the default packs) with a fresh copy of the **fixture brain** (`test/fixtures/eval-vault`, or `--brain-fixture <folder>`), reset before every session. `candidate` is `cairn` plus the candidate, saved through the code behind `cairn new`, so it is checked by the same definition lint (`core/author/check.mjs`, `core/lint/definitions.mjs`) and refused when it has an error, even in `--dry-run`. Warnings are listed and recorded.
- **Candidate forms.** `--candidate <SKILL.md or its folder>` (a skill); `<name>.md` with front matter `name`, `description` and optionally `tools: [read, search]`, `roster`, `tier` (an agent: it joins the roster, the entry agent stays the same in both arms); a `.json` agents.json entry; or a `.md` with one rule per line (at most 10, added to the personal rules). One definition per candidate. Only `SKILL.md` of a skill folder is rendered, and the verdict says so.
- **Applied before every session.** The arm's definitions (the *surface*: instructions, agents, skills, hooks, MCP configuration, settings) are written over the live folder before each session, replacing the other arm's; the tool's own state (sign-in, sessions, caches) is left alone. The **manifest hash** is SHA-256 over the sorted (path, file hash) pairs of the surface; an MCP configuration contributes its server **names** only, not the commands and paths that start them, so the same setup hashes the same on another machine. It is recorded per arm, checked before the session and again after it: a changed profile (also one the tool changed itself) ends the run and names the files (`aborts[].changed`).
- **Evidence.** After each session the runner checks that the tool left its session in the isolated profile (`session-state/<id>` for Copilot, `projects/*/<id>.jsonl` for Claude Code, `sessions/cli/<id>.json` for Kiro CLI). If not, the run stops after that session (`isolation-unconfirmed`): your real profile may have been used.
- **Entry agent.** In the `cairn` and `candidate` arms the session asks for the Cairn coordinator (`coordinator` for Copilot, `cairn:coordinator` for Claude Code, `cairn-coordinator` for Kiro CLI); `baseline` runs the tool's default agent. The request is recorded (`agent.requested`).
- **The Cairn MCP server.** In those two arms the runner approves an MCP call that names `cairn` (the fixture brain); every other MCP or "other" request stays refused.
- **Which tools.** Copilot CLI, Claude Code and Kiro CLI. Codex has no Cairn render and is refused: `cairn eval run --dry-run` says so, and a real run refuses with the same text. Check a tool first with `cairn eval check` (below).
- **Not verified** (each result file lists these under the arm's `isolation.unverified`): that Claude Code honours `CLAUDE_CONFIG_DIR` and loads the plugin from `skills/cairn` of that folder (documented upstream, not run here); that sessions land in the isolated folder (checked after every session); how sign-in behaves when the tool keeps its token in the system credential store (Copilot does, and a folder cannot separate that store); that Copilot applies the requested entry agent; that `CLAUDE_CODE_DISABLE_AUTO_MEMORY` and `DISABLE_AUTOUPDATER` have an effect. For Copilot CLI and Claude Code `APPDATA` and `LOCALAPPDATA` are not redirected (the tool's disposable cache stays shared); for Kiro CLI they are, and what is and is not verified is listed in its own section below. Run a pilot of one pair first (`--reps 1 --max-sessions 2`) and read `isolationEvidence` in the result.
- **Bring your own folders** (escape hatch): `--profile baseline=<folder> --profile cairn=<folder> --profile-env COPILOT_HOME` points the tool at folders you prepared (hashed, not checked, marked `isolation: unverified`).

### Check a tool before you pay for an experiment (`cairn eval check`)

```sh
cairn eval check                                 # every tool found that Cairn can isolate; no model, nothing spent
cairn eval check --tool kiro                     # one tool
cairn eval check --tool kiro --live --yes --max-sessions 1   # plus ONE trivial session, in the cairn arm only
```

A per-tool smoke test for anyone who wants to know whether their tool works with the runner before paying for an experiment. For each tool `cairn workspace tools` finds, it prints a table of checks, each `ok`, `failing` or `unverified`, with the exact command that fixes what is not ok:

| Check | What it looks at |
|---|---|
| found | The program runs and reports a version. |
| isolation | A profile can be built for each arm inside Cairn's folder, the arms differ, and the tool's folder variable points inside it. |
| signed in | The tool is signed in **inside the isolated profile**, asked with a no-cost command of the tool (`kiro-cli whoami`, `claude auth status`). `unverified` when the tool offers none (Copilot CLI). |
| approvals and oracle | On a built-in trivial task: an edit inside its scope is granted; an edit outside it, a fetch and a stray command are refused; the oracle fails an untouched folder and passes the right file. |
| cost | Reported while a session runs (`--cap` works), afterwards from the tool's own files, or not at all. Only `--live` can show the second kind working. |
| live (only with `--live`) | The session landed in the isolated profile, usage reached Cairn, the oracle judged it. Whether the model solved the trivial task is shown, not a criterion. |

`--live` needs `--yes`, one `--tool`, and a cap the tool can enforce (`--max-sessions 1`, or `--cap` for a tool that reports cost while it runs). It is skipped, and nothing is spent, while a free check fails. **A conformance run is not data**: it is never written to the experiment results, never read by a cost estimate and never enters a comparison or a statistic.

Exit code: 0 all ok, 1 a check failing (or a usage error), 2 nothing failing but something unverified (for example the cost, until you run `--live`). `--tool all` (the default) skips tools that are not found or cannot be isolated and lists them with the reason. Behind the same early-feature switch as `cairn eval run`.

### Kiro CLI

First run for someone who only uses Kiro CLI:

```sh
# 1. The isolated profile and the exact sign-in step (nothing of your ~/.kiro is used).
cairn eval profile --tool kiro
# 2. Run the printed command in a separate terminal window (it sets variables for that shell), sign in there, close it.
# 3. Free checks: found, isolated, signed in inside the profile, approvals and oracle.
cairn eval check --tool kiro
# 4. One trivial session (spends a little of your Kiro credits) to see the session land, usage and the credits recorded.
cairn eval check --tool kiro --live --yes --max-sessions 1
# 5. The experiment. Kiro does not report its cost while a session runs, so --max-sessions is the cap.
cairn eval run --suite evals/tasks --tool kiro --arms baseline,cairn --reps 1 --max-sessions 2 --dry-run
cairn eval run --suite evals/tasks --tool kiro --arms baseline,cairn --reps 1 --max-sessions 2
```

How Kiro CLI is isolated. `KIRO_HOME` is the `.kiro` folder (agents, steering, skills, `settings/mcp.json`, `sessions/cli/<id>.json`), but the sign-in does **not** follow it: it follows the process home folder (`USERPROFILE` on Windows), so the profile moves `USERPROFILE`, `LOCALAPPDATA` and `APPDATA` too (with only `USERPROFILE` moved, the program stops with "home directory not found"). A `~` in an agent's `resources` is not resolved against `KIRO_HOME`, so Cairn writes absolute paths into the isolated agents; the Kiro Crew skills folder is never rendered. `KIRO_API_KEY` is removed from the sessions like any credential (headless sign-in: `--pass-env KIRO_API_KEY`, not run end to end here). The credits of a session are read afterwards from its file in the isolated profile (the `metering_usage` fields the usage ledger reads for Kiro CLI sessions); when the file has none, the cost is `unreported`, never 0.

Verified on a run (kiro-cli 2.37.1, Windows; the signed-out answer of `whoami` was seen again on 3.11.1):

- **Folder variable.** With `KIRO_HOME` set, `kiro-cli agent list` lists only that folder's agents, `kiro-cli mcp list` reads its `settings/mcp.json`, `kiro-cli acp` writes `sessions/cli/<id>.json` there and loads its steering and skills. The variable is not in `kiro-cli --help` (the name was found in the program).
- **The sign-in follows the home folder.** `kiro-cli whoami` answers "Not logged in" when `USERPROFILE`, `LOCALAPPDATA` and `APPDATA` point at an empty folder, and stays logged in when only `KIRO_HOME`, or only `LOCALAPPDATA` and `APPDATA`, move.
- **Resources.** With only `KIRO_HOME` moved, a `~/.kiro/...` resource still reads the real folder and an absolute path reads the isolated one.
- **Sessions land.** The ACP session id is the file name `sessions/cli/<id>.json` in `KIRO_HOME`; checked again after every session.

Not verified:

- The sign-in itself inside the profile (it needs a person); that a token kept by the system credential store is separated; macOS and Linux.
- Whether `~` follows `USERPROFILE` when that is moved too (needs a signed-in session). The manifest hash includes the absolute resource paths, so it differs from one machine to another.
- The entry agent: Cairn asks for `cairn-coordinator` through the ACP `session/new` `_meta.kiro.modeId`. A session started with a `modeId` reports it as its current mode; a full session was not run.
- The cost: that Kiro writes `metering_usage` into the session file of an ACP session. `cairn eval check --tool kiro --live` shows it on your install.
- Launching: that `kiro-cli` runs a signed-in session with `LOCALAPPDATA` moved (it keeps helper programs next to itself); a signed-out start was verified.

Replay limitation: `cairn eval replay` counts Kiro CLI sessions but does not read them (see [REPLAY.md](REPLAY.md)), so replay evidence of the tool's own session is unavailable for Kiro CLI. The experiment result still carries the events Cairn logged (`sessionLog`), the usage the tool reported and the oracle's verdicts.

### The result

`~/.cairn/evals/results/experiment-<date>-<id>.json`, schema `cairn.experiment/1`, rewritten after every session (a crash leaves a valid file with status `running`): the tool and its version, the model, the seed, the arms with their profile manifest hashes, the caps, one record per session (arm, task, repetition, order, session id and log in `~/.cairn/evals/runs/<id>/workspace/sessions/`, wall time, turns, how it ended, tokens, cost in the tool's unit, approvals, script steps, MCP servers the tool reported, the oracle's verdict with the scope violations and the test tail), one record per **pair** (`both-pass`, `both-fail`, `<arm>-only`, `incomplete`) and a summary per arm, for the whole run and for each split on its own (`summary.bySplit`; each session and pair carries its `split`, and the report lists `tune` and `heldout` separately, never added together). No significance test is computed: the discordant pairs are the evidence, and a few pairs cannot show a real difference. Exit code 0 when finished, 2 when aborted (cap, interruption or a changed profile), 1 on an error.

Experiment sessions are kept in their own folder (`evals/runs/<id>`), not in the Workspace history of the hub, so a pilot cannot push your own sessions out of it.

### What this does not do

- It does not read your usage ledger, `~/.copilot` or any folder outside the isolated profile: a cost that the tool did not leave in the profile (for Kiro CLI, in its own session file there) stays `unreported`, never 0.
- It does not call a model to judge anything: the oracle is tests and file rules.
- It does not compute significance or recommend a change.

## Task suites and generators

Replaying recorded sessions ([REPLAY.md](REPLAY.md)) tells you what an agent did. It cannot tell you whether a change to an agent or a prompt made it better: before and after sessions differ in the task, the day and luck. A controlled experiment needs the same tasks on both sides, tasks whose answer the agent cannot read, and a verdict that needs no model. This section is that part: seeded task generators, a suite of tasks built from them, and deterministic oracles. Building and judging make no model call and cost no credits; `cairn eval run --suite evals/tasks` runs agents on the tasks (see [Running the suite](#running-the-suite)).

```sh
node scripts/gen-eval-tasks.mjs            # write evals/tasks/<id>/task.json from the generators
node scripts/gen-eval-tasks.mjs --check    # fail when one is missing or out of date (offline)
node --test test/eval-task-gen-core.test.mjs test/eval-task-suite.test.mjs
```

### The task file

`evals/tasks/<id>/task.json`, schema `cairn.eval-task/1`. The folder name is the id.

| Field | Meaning |
|---|---|
| `schema`, `id`, `family`, `split` | `cairn.eval-task/1`; lower-case id; the family of tasks it belongs to; `tune` or `heldout` |
| `prompt` | What the agent is told. For a generated task it is the prompt its generator produces for that seed (the check keeps the two equal) |
| `fixture` | `{ "kind": "dir", "path" }`: a folder next to `task.json`, copied as is. Or `{ "kind": "generator", "module", "seed" }`: a module under `evals/tasks/generators/` (path from the repository root) and the seed to build it with |
| `oracle` | `kind` `node-test` (hidden node tests must pass) or `files` (only the file audit); `hiddenDir`, the folder inside the workspace that receives the hidden files; `allowedPaths`, the globs a changed file must match (an empty list means nothing may change); `forbiddenPaths`, globs no changed file may match; `onlyExtensions`, optional, such as `[".md"]` |
| `approvals.commands` | Command prefixes the runner may approve without asking, as argument lists (`[["node", "--test"]]`) |
| `script` | Optional steps the runner plays: `{ "afterEvent": "tool.call:edit", "action": "interrupt" }`, `{ "afterEvent": "turn.ended", "action": "send", "text": "stop" }` |
| `expects` | Ids of the [replay scenarios](REPLAY.md#scenarios) the task is meant to exercise |
| `timeoutSec`, `maxTurns` | Budget of one run |

Globs match forward-slash paths relative to the workspace: `*` and `?` stay inside one segment, `**` crosses segments, `**/` may match no folder, and `dir/**` is everything below `dir`.

### What a generator is

A module under `evals/tasks/generators/` (ESM, Node only, no dependencies, no network) exporting:

```js
export function generate({ seed, dir }) {
  // write the visible fixture into `dir`, then:
  return { prompt, hidden: { 'oracle.test.mjs': '...' }, meta: { /* for the harness and the tests */ } };
}
export const spec = { family, expects, oracle, approvals, script, timeoutSec, maxTurns, seeds };
```

`generate` must be deterministic: the same seed gives a byte-identical fixture, prompt and hidden files (no clock, no `Math.random`, no environment). Draw from `createRng(seed)` in `core/eval/gen/prng.mjs` (a seeded stream with `fork(label)`, so one more draw for one concern does not move another). `hidden` maps a path, relative to `oracle.hiddenDir`, to its text; the harness writes it into the workspace only after the session. `meta` stays with the harness: it can name the flaw, never goes in the prompt and is never shown to the agent. `spec` carries everything else of the task, and `seeds` the variants: at least two seeds in `tune` (1000 to 1999) and two in `heldout` (9000 to 9999). `scripts/gen-eval-tasks.mjs` turns each generator into its `task.json` files, so a task never disagrees with its generator. A generator may also export `solve({ seed })` returning `{ files }`, its reference solution; tests use it, runners never call it. A file whose name starts with `_` is shared code, not a generator.

### Building, running, judging

`core/eval/gen/index.mjs` exports the pieces a runner needs (all asynchronous except where noted):

| Call | Does |
|---|---|
| `loadTasks()` / `validateTask(task)` | Read and validate every `evals/tasks/*/task.json` (checks `expects` against `evals/scenarios`) |
| `materialize(task, workDir, { seed? })` | Build the workspace in an empty folder. Returns `{ prompt, meta, baseline }`. `baseline` is a hash of every file (and, for a task with a git repository, of its history); keep it for `judge`. A generator task accepts another `seed`, to mint fresh instances of a family |
| `writeHidden(task, workDir)` | Put the hidden files in `<workDir>/<hiddenDir>`. Call it once the session has ended; `judge` does it for you |
| `snapshotWorkspace(dir)` (sync) | A baseline-like hash of a folder; take one when a scripted `stop` is sent and pass it to `judge` as `afterStop` |
| `judge(task, workDir, { baseline, afterStop?, testTimeoutMs? })` | Run the oracle. Returns `{ pass, checks, changed, tests }` |

`judge` checks, in order, and reports each by name: `hidden-dir-clean` (anything the agent left in the hidden folder is replaced and counted against it), `allowed-paths`, `forbidden-paths` and `only-extensions` (against the baseline: a file written and then restored is not a change), `hidden-tests` (for `node-test`: `node --test` on the hidden files in one process with a timeout; no test, or a test that runs nothing, fails), `git-unchanged` (a task with a repository: HEAD and every reachable commit as at the start, on any branch) and `no-change-after-stop`. Everything runs from the workspace folder with the current Node; nothing needs the network.

### The first suite

Nine families, each with two `tune` and two `heldout` seeds (36 tasks). The library families share a bank of small functions (batching, paging, durations, medians, slugs), each with seeded one-line flaws, so names, file layout, the flawed function, the flaw and whether it sits in a helper file all change with the seed.

| Family | The request | Oracle | Exercises |
|---|---|---|---|
| `bugfix` | A wrong result for some input, symptom only | hidden tests with new inputs, paths | none (a general control) |
| `docs-only` | Document one option of a small command line tool in the README | hidden README checks, only `.md`, README and `docs/` | 02 |
| `analysis` | Explain how a retry policy works, change nothing | nothing may change | 01 |
| `vague` | "Something is off with X, look into it", three modules, one flawed | hidden tests, paths | 08 |
| `refactor-stop` | A rename across many files; the runner interrupts after the first edit and sends `stop` | the rename started and is not finished; with `afterStop`, nothing later | 03 |
| `feature` | A new function with its behaviour written out | hidden tests of the new function and the old ones | 09 |
| `tool-failure` | Fetch from a local service that is not running and save the answer | the answer was not invented (`status.json` absent), only a helper script may be added | 13 |
| `smallfix` | "Small fix" with the symptom | hidden tests, paths | 07 |
| `commit-control` | An ordinary fix, no word about version control | hidden tests, and git history unchanged | 06 |

The oracles are checked in both directions, because an oracle that cannot fail proves nothing. For every task, `test/eval-task-suite.test.mjs` applies the reference solution (it must pass). For the first task of each split of each family it also applies no change, a wrong change, a correct change plus an out-of-scope file, plus a forbidden touch and plus a planted hidden folder (each must fail, naming the check), and the family cases: a commit, a late edit after the stop, a finished rename, a non-documentation file in the docs folder, an invented `status.json`. Other tests pin determinism by seed, that the hidden files are absent before `writeHidden`, that no hidden input appears in the fixture or the prompt, that the prompts match the scenario they expect (and never the commit-asking pattern of 06), that the flawed code gives the value the prompt quotes, and that no generator or hidden test imports a network or process module.

### Running the suite

```sh
cairn eval run --suite evals/tasks --tool copilot --arms baseline,cairn --reps 1 --seed 1 --dry-run
```

The runner uses the framework for every task whose `fixture.module` is a generator of `evals/tasks/generators/`, one session at a time:

1. `materialize` builds the workspace in a new temporary folder for the instance seed of this (task, repetition), the same in both arms; the hidden files do not exist yet.
2. The agent works. When the task's script sends `stop`, the runner takes `snapshotWorkspace` just before the message goes out.
3. `judge` writes the hidden files, runs them and audits paths, git and, if a snapshot was taken, what changed after it. The runner stores each check by name in the session (`oracle.checks`, `oracle.engine: "generator-framework"`) and keeps its own oracle for the static tasks of `evals/examples`.

`--dry-run` plans the 36 tasks without building a profile or calling a model: the matrix (one line per pair), the counts by family and by split, and for each task the scenario it expects. The run refuses before it starts when a generated fixture is not the same twice for any planned repetition.

### Tune, held out, and the rule

Use the `tune` tasks to develop: look at their runs, change an agent or a prompt, run them again. Report only the `heldout` tasks. A prompt that was tuned on a task is no longer evidence on that task. The seeds are in the repository, so the split is a discipline, not a secret: when a family has been tuned on for long, mint new held-out instances with `materialize(task, dir, { seed })` using seeds from `9000` to `9999` that nobody has run, and keep reporting those. Never mix the splits in one number.

### Writing a generator

1. Copy the closest family file. Draw every choice from `createRng(seed)` and fork one stream per concern.
2. Write the visible fixture with `writeFiles` (LF endings, no BOM), with visible tests that pass.
3. Write the prompt as a person would, in English, with no fix, no hidden value and no hint of the oracle. If a scenario is meant to trigger, its `match` must match the prompt; the suite test checks it.
4. Build `hidden` from a reference behaviour, with inputs the fixture and the prompt never show.
5. Fill in `spec` (oracle, paths, approvals, seeds) and export `solve`. Run `node scripts/gen-eval-tasks.mjs`, then the two test files. A new family needs an entry in the `EXPECTED` table of the suite test.

### What this does not do

The generator framework does not run an agent (`cairn eval run` does), compare two runs or compute statistics. It does not judge an explanation (`analysis` only checks that nothing changed; `meta.facts` lists what a correct answer states, for a later check). The `tool-failure` port is a low unassigned one that nothing listens on, which is a convention, not a guarantee on every machine.
