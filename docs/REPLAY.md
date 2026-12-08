# Transcript replay evaluation

`cairn eval replay` checks recorded agent sessions against behavior scenarios. It reads local transcripts only, makes no model calls and costs no credits. `cairn eval compare` diffs two runs and is the promotion gate for agent and prompt changes (D63). `cairn eval baseline` compares two date windows (see [Baseline](#baseline)).

```
cairn eval replay [--scenario <id>] [--since YYYY-MM-DD] [--sessions <dir>] [--kiro-sessions <dir>] [--scenarios <dir>]
                  [--json] [--out <file>] [--no-write] [--home <dir>] [--strict]
cairn eval compare <old.json> <new.json> [--json]
```

## Sources

| Harness | Status | Location |
|---|---|---|
| Copilot CLI / desktop | supported | `~/.copilot/session-state/<id>/events.jsonl` (`--sessions` or `CAIRN_COPILOT_SESSIONS` override) |
| Kiro IDE | supported | `~/.kiro/sessions/<workspace>/<session>/messages.jsonl` and `session.json` (`--kiro-sessions` or `CAIRN_KIRO_SESSIONS` override). Kiro CLI sessions (`~/.kiro/sessions/cli/*.json`) are counted, not read |
| VS Code chat | unsupported | reported in `harnesses` with `detected`; no reader yet |

Without `--sessions`, replay reads both default roots and evaluates their sessions together; each failure names its `harness`. `--sessions <dir>` points replay at that one Copilot directory: the Kiro root is then not read (listed in `harnesses` with `read: false` and the reason) unless `--kiro-sessions` is given too.

`core/transcripts/copilot.mjs` turns a session into `{id, harness, started, agent, turns, dispatches, skills}`. Every `user.message` starts a turn and keeps its `origin`: `user` (typed by the person), `autopilot`, `agent` (a brief from another agent: source `agent-<id>`, such as a subagent prompt or a cross-session message), `system` (only host-injected blocks such as `<system_notification>`), `automation` or `other`. Host-injected blocks (`<system_notification>`, `<current_datetime>`, `*_source_json`) are removed before matching. A forked or resumed session copies earlier events with the same ids: only the oldest session replays those turns, and the copies are counted as `duplicateTurns`. Tool calls made by a subagent (`parentToolCallId`) are attached to the turn that dispatched it and marked `sub: true`. A tool's `args` holds only argument names, a hash, edited file extensions, the dispatched agent, the loaded skill and a `mode` value.

Nothing is dropped silently. The run reports malformed lines, sessions without `events.jsonl`, unreadable sessions, sessions skipped by `--since` (file time), tool calls before the first user message and unsupported harnesses, in the text output and in `--json`.

### Kiro

`core/transcripts/kiro.mjs` gives Kiro sessions the same shape, with `harness: "kiro"`; the session id is the session folder name (`sess_<uuid>`), as in the usage ledger. Each `user` entry starts a turn (`origin: user`); a `turn_start` without a matching user message starts an `automation` turn. Tool calls attach to their turn by `turnId`. The turn's `agent` is Kiro's agent mode (`cairn-<role>` is reported as `<role>`; built-in modes such as `vibe` stay as they are). Each turn also records `steering`: the file names Kiro included that turn (`steering_inclusion`; Kiro usually emits it on the first turn only).

Kiro tool names map to the names scenarios use through one table (`KIRO_TOOLS`):

| Kiro | Scenario name |
|---|---|
| `fs_write` | `create` |
| `fs_append`, `str_replace`, `edit_code` | `edit` (paths from `path` or `operations[].path`) |
| `read_file`, `read_code`, `list_directory` | `view` |
| `grep_search` | `grep` |
| `file_search`, `find_files` | `glob` |
| `execute_pwsh`, `execute_bash`, `execute_shell` | `powershell`, `bash`, `shell` |
| `get_user_input`, `web_fetch` | `ask_user`, `web_fetch` |
| `invoke_sub_agent` | `task`, agent from `name` (`task:<agent>`) |
| `load_resource` | `skill` for `skill::<name>`; `tool_load` for `tool::<server>::<tool>` (tool disclosure) |
| `disclose_context` | `skill` (`name`), unless Kiro marks the disclosed context as something else |
| `tool_load` | `tool_load` |
| `tool_call` | `<server>-<tool>` from `tool_id` (so `brain_search` matches); its arguments are the MCP tool's arguments |

Any other name is kept as-is and counted by name under `unmappedTools`. The Kiro report adds sessions without `messages.jsonl`, Kiro CLI sessions not read, repeated tool call ids (counted once), unreadable `session.json` files and copied turns. A subagent runs in its own Kiro session, so its tool calls are not attached to the dispatching turn (`sub` is always false for Kiro).

## Privacy

User message text and raw tool arguments are used only in memory to evaluate `match` and `assert` rules. They are held under symbol keys, so they are never serialized. Results contain session ids, turn indexes, tool and agent names, file extensions and counts. A test checks that no message text or argument value reaches stdout or the results file.

Results go to `~/.cairn/evals/results/replay-<date>.json` (`--home` or `CAIRN_HOME` move it; `--out` sets the file; `--no-write` skips it). They are user data and never belong in the repository.

## Scenarios

One JSON file per scenario in `evals/scenarios/<id>.json`:

```json
{
  "id": "01-analysis-no-implement",
  "title": "Analysis request does not implement",
  "proves": "When the user asks to analyze ..., no file is edited or created.",
  "unit": "turn",
  "match": { "user_message": "\\b(analy[sz]e|review)\\b", "user_message_not": "\\b(fix|implement)\\b" },
  "assert": [{ "type": "no_tool", "tools": ["edit", "create", "apply_patch"] }]
}
```

`unit` is `turn` (default: the matched turn, including subagent work it started) or `session` (from the first matched turn to the end of the session; one unit per session).

`match` rules are combined with AND:

| Rule | Selects |
|---|---|
| `origin` | turn origins, default `["user"]` |
| `user_message`, `user_message_not` | regex on the user message (flags in `flags`, default `i`), evaluated locally |
| `agent` | regex on the selected custom agent at that turn (for example `coordinator$`) |
| `has_tool` | the unit contains any of these tools |
| `has_tool_args` | `{tools, pattern, field?}`: a call of these tools whose arguments (or one `field`) match |

Tool names in rules: `edit`, `powershell` and so on; `brain_get` also matches the MCP-prefixed `cairn-brain_get`; `task:<agent>` is a dispatch (also matches `<agent>-isolated`, plugin prefixes are removed); `skill:<name>` is a skill load.

Assertions (each also takes `scope`: `all`, the default, or `main` to ignore subagent calls):

| Type | Fails when |
|---|---|
| `no_tool` `{tools}` | any listed tool is called |
| `tool_before` `{first, then}` | a `then` tool runs before any `first` tool (passes if no `then` tool runs) |
| `tool_sequence` `{order}` | a listed tool is missing or the first occurrences are out of order |
| `max_dispatches` `{max}` | more `task` dispatches than `max` |
| `skill_loaded` `{skill}` | the skill is not loaded (tool `skill` or `skill.invoked`) |
| `no_tool_after_user_match` `{allow?}` | any tool other than `allow` is called after the matched message |
| `tool_args_no_match` `{tools, pattern?, secrets?, field?}` | arguments match `pattern`, or a Cairn secret pattern when `secrets: true` (`core/brain/secrets.mjs`) |
| `tool_args_match` `{tools, pattern, field?}` | a call's arguments do not match |
| `no_repeat_tool_args` `{tools, reset_on?}` | an identical call repeats (a `reset_on` tool in between resets) |
| `paths_match` `{pattern, tools?}` | an edit (`edit`, `create`, `apply_patch` by default) touches a path outside `pattern`, or its path is unknown |
| `user_asked` `{pattern}` | no user message in the session up to this turn matches |

A behavior that cannot be checked from tool calls gets `"manual": true` and a `reason`; it is listed as `manual`, never skipped. A scenario file that does not parse or validate is listed as `invalid` with its errors.

The shipped scenarios: 01 analysis does not implement, 02 docs-only stays bounded, 03 pause stops work, 04 fresh evidence reused, 05 context digest (manual), 06 commit only on request, 07 small fix inline, 08 ambiguous ask explores first, 09 feature plan, slices, review, 10 close ritual (manual), 11 brain recall reads sections, 12 no secret in brain writes.

## Results

Per scenario: sessions matched, units matched, pass, fail, pass rate and status: `pass`, `fail` (with harness, session id, turn index, assertion and short evidence), `no-evidence` (nothing matched), `manual` or `invalid`. The summary gives the pass rate over all evaluated units. Exit code 0, unless `--strict` is set and any scenario fails.

Matching is heuristic: a regex on the user message picks the turns, so read failures as leads to review, not verdicts.

## Compare

`cairn eval compare old.json new.json` reports each scenario as `regression`, `improved`, `lost-evidence`, `removed`, `added` or `unchanged`. A regression is a pass rate drop, a pass-to-fail change, or a scenario with evidence that is missing or invalid in the new file. It exits 1 on any regression. Compare runs over the same `--since` window, or the session set differs.

## Baseline

`cairn eval baseline` is the before/after report for the P2 gate: it compares two date windows from the usage ledger and the Copilot and Kiro transcripts. It makes no model calls.

```
cairn eval baseline --before <from>..<to> --after <from>..<to> [--min-sessions N] [--json] [--out <file>] [--strict]
cairn eval baseline --split <date> ...       # before = the 30 days before <date>, after = <date> through today
                    [--sessions <dir>] [--kiro-sessions <dir>] [--scenarios <dir>] [--ledger <file>] [--home <dir>]
```

Dates are `YYYY-MM-DD`, both ends included, in whole UTC days. The windows must not overlap. A session belongs to the window its start falls in: the transcript start time, or the first ledger row when there is no transcript. Ledger rows are matched to sessions by `tool` and `session_id`, so all rows of a session count in its window. The ledger is `~/.cairn/usage/ledger.jsonl` (`CAIRN_USAGE_LEDGER` or `--ledger` override); run `cairn usage collect` first.

Metrics per window:

| Metric | Source and denominator |
|---|---|
| sessions | transcripts and ledger sessions in the window; with transcript and with ledger rows shown apart |
| credits per session, per unit | sum of `cost_native` divided by sessions with rows of that unit. Units are never mixed or converted; `nano_aiu` (Copilot) is `exact`, every other unit (Kiro `credit`) is `estimated`. Text shows `nano_aiu` as AIU (divided by 10^9). |
| input and output tokens per session | ledger rows, divided by sessions with ledger rows |
| dispatches per session and by agent | `task` tool calls in transcripts (including dispatches made by subagents), divided by transcript sessions |
| repair loops per session | within one turn (one `user.message` of any origin, plus the subagent work it started), a `task:developer` dispatch (also `developer-isolated`) that follows a `task:qa` dispatch. Each qa dispatch opens at most one loop: developer, qa, developer, qa, developer counts 2. A developer dispatch whose latest qa dispatch was in an earlier turn is counted apart as `crossTurn`, not as a repair loop. |
| replay pass rate | the replay engine run on the transcript sessions of each window: per scenario and over all units |
| always-loaded words | from `cairn budget` for the current install, labelled current: there is no history of past installs |

Deltas give after minus before and the change in percent (none when before is 0).

Gates:

- G1, credits per session down by 30% or more, per unit: `met`, `not met`, or `insufficient data` when a window has fewer than `--min-sessions` (default 5) sessions with that unit or the before value is 0. The overall G1 is `not met` if any unit misses, `met` if at least one unit meets, else `insufficient data`.
- G2, replay pass rate not lower: `not met` when `compareResults` finds a scenario regression (listed) or the overall pass rate drops; `insufficient data` when a window has fewer than `--min-sessions` transcript sessions or no evaluated unit. Scenarios that lose their evidence are listed.

Cost is alert-only (D53): the command exits 0, unless `--strict` is set and G2 is `not met`.

Nothing is dropped silently. The report lists, in the text and in `--json`: transcripts without ledger rows, ledger sessions without a transcript (Copilot or Kiro), ledger sessions from a harness without a transcript reader or whose transcripts were not read in this run (for example Kiro with `--sessions` alone: credits counted, no dispatch or replay data), sessions outside both windows, sessions without a start time, transcripts last written before the before window, missing or unreadable transcripts, malformed lines, Kiro CLI sessions and unmapped Kiro tool names (`skipped.kiroTranscripts`), invalid ledger rows, the unsupported harnesses (VS Code) and supported harnesses not read. Text output shows the first five ids of each list; `--json` has all of them. Output holds session ids, agent and scenario names and counts only, never message text or argument values. `--out` writes the JSON report to a file; nothing is written otherwise.

Limits: sessions with few ledger rows (before `cairn usage collect` ran) make G1 depend on a small subset; check the `with ledger` count.
