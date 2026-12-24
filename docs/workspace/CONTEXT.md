# What fills a session's context: what each tool tells

Checked on 2026-12-23. Cairn reads only what the tool gives on the channel it already drives; it never opens another
one and never asks a model. The code is `hub/ui/lib/context-model.mjs` (rules, no input or output) and the two drivers
in `core/workspace/drivers/`.

| Tool | Channel | What it gives |
|---|---|---|
| Claude Code | control request `get_context_usage` with `detail: "summary"`, after each turn | total, window, the point where it summarises by itself, every category, and the largest entries (skills, agents, memory files, MCP servers, tools called). Tried with 2.1.357: it answers in about two seconds without a model call |
| Claude Code | `usage` of each `assistant` message | the total between two answers of the request above; `cache_creation` tells whether the cache lasts five minutes or one hour |
| Claude Code | `system/compact_boundary` | a summary was made, with the size before and after |
| Copilot CLI, Codex | ACP `usage_update` | `used` and `size`; no parts. Copilot CLI documents that it summarises near 80 % |
| Kiro CLI 2 | `_kiro.dev/metadata` | `contextUsagePercentage` |
| Kiro CLI 3 | `session_info_update` with `_meta.kiro.kind: "context_usage"` | `usagePercentage` |

Rules that follow from it:

- **Always `detail: "summary"`.** The other value counts tokens through the API, which some providers bill.
- **A number says where it comes from.** Counted by the tool, estimated by the tool, or worked out by Cairn from text
  length (about four characters a token). What is missing is said, not guessed: no window size, no percentage.
- **A version that refuses the request is not asked again** in that session, and nothing is shown as an error.
- **A fall of more than 40 % between two readings is a summary** the tool made (Copilot CLI and Codex do not announce it).
- **MCP tools are not switched off from here.** Claude Code's `mcp_toggle` would write into the person's own
  configuration, and its MCP tools are out of the context until they are needed.

## The advice

Fixed rules, in `contextAdvice`. Each has a test in `test/workspace-context.test.mjs`.

| Advice | When | What is offered |
|---|---|---|
| Nearly full | 80 % of the room, or three messages left and 60 % | start fresh, or the tool's own summary |
| Low-price copy expired | nothing sent for longer than the cache lasts, and at least 50,000 tokens | start fresh |
| Repairs do not work | the same check failed again after two rounds of changes, no better than before (below) | a stronger model or another tool, with fresh eyes; *Stop it* while the agent works |
| Steps keep failing | the last four steps or more of the turn failed, and a stronger model of a known family is offered | that model with fresh eyes, or here |
| Lighter model is enough | three short questions in a row with nothing edited or run, on Opus or Fable | a lighter model at a fresh start |
| Heavy before a word | agents, skills, services and instruction files take 30,000 tokens or more | the packs, and the largest entries by name |

Reading a cached conversation costs a tenth of the input price or less; writing it again costs 1.25 times (five
minutes) or twice (one hour) the input price. Hence "at least 12 times". A change of model loses the cache too, so
a lighter model is only offered at a fresh start.

## When repairs do not work

`repairRounds` (`hub/ui/lib/rounds.mjs`) looks at the checks of the current turn that `proof.mjs` recognises (tests,
build, lint, types). It speaks when the same command failed at least three times, with a file changed between the
runs, and the last run is no better than the one two rounds before: not fewer failures, not more tests passing. A run
whose end is hidden does not count, a pass starts again from zero. Tests: `test/workspace-rounds.test.mjs`.

Why these rules, from work published in 2026 (other models and benchmarks than yours; read, not measured by Cairn):

- Two repair rounds bring 76 to 95 % of what repairing can bring ([2604.10508](https://arxiv.org/abs/2604.10508)).
- In 1,184 failed runs, repairing the wrong problem and repeating the same approach made up 39 % and 29 % of the steps
  wasted once the run could no longer succeed ([2607.09510](https://arxiv.org/abs/2607.09510)).
- A weaker model handing over to a stronger one on SWE-bench Verified ([2608.24358](https://arxiv.org/abs/2608.24358)):
  given the whole trajectory, the stronger model won back 47 % (Claude) and 36 % (GPT) of the gap between the two; given
  only the request and the files as they were left, 64 % and 84 %. From a stronger model to a lighter one it is the
  other way round, so *Start fresh* with a lighter model keeps passing the whole conversation.
- What does **not** work: guessing early that a run will fail, or starting the same model again from nothing
  ([2610.35971](https://arxiv.org/abs/2610.35971)). So Cairn waits for a check that really failed, proposes no restart
  of the same model, and stops nothing by itself.

What it does not see: a change made by a command instead of an edit, the same count of failures in different tests
(it may be progress), a failure the agent never checks, and runs more than 400 entries of the conversation apart.

## Which model before the first message

Rules in `modelAdvice`, tests in `test/model-advice.test.mjs`. One session is one task, judged on the proof of its last
answer. The kind of task is guessed from the words. In this order:

| Advice | When |
|---|---|
| The one you keep | the person's own comparisons on the same task are clear (sign test, 5 %) |
| A stronger model | three contradicted answers or more, and at least 40 % of those a check could judge |
| A lighter model | five judged tasks or more, and the lower end of a 90 % Wilson interval of the proved share is 60 % or more (5 of 5, 6 of 7, not 5 of 6) |

Two models are never ranked by how their tasks ended: hard tasks tend to go to stronger models, so the shares do not
compare. Prices are shown only when both models have three tasks with a cost (Claude Code gives one). Limits: a session
led by the Cairn coordinator counts for the coordinator's model, although other models did parts of the work; only the
Claude families are known by name, so a GPT or Gemini model is only advised from the person's comparisons.

## What Cairn itself adds

`node scripts/context-cost.mjs` asks Claude Code for its own count in throwaway homes, before any message. No model
is called. Claude Code 2.1.357 with a Sonnet model, 2026-12-23, in tokens (the tool's own estimate):

| Setup | Before a word | Agents | Skills | Against Claude Code alone |
|---|---|---|---|---|
| Claude Code alone | 16,508 | 0 | 2,147 | |
| With Cairn | 17,482 | 479 | 2,567 | 972 more |
| With Cairn, in the coordinator | 11,042 | 479 | 2,567 | 5,468 fewer |
| Every shipped pack | 18,811 | 642 | 3,733 | 2,301 more |
| Every shipped pack, in the coordinator | 12,612 | 642 | 3,733 | 3,898 fewer |

The coordinator starts lighter because it carries only the tools it needs. Nothing was cut from its text: what
could still be won is small next to that, and no measure shows that the answers would stay as good.
Not measured: the other tools (they give no detail before a message), and a brain's own session text.
