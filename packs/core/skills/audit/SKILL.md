---
name: audit
description: "Evidence-gated focused or full agent-team audit. Focused mode investigates one workflow incident; full mode rates the complete team after major milestones or explicit request."
disable-model-invocation: true
---
# Audit Prompt

## Audit Modes

- `focused`: inspect the reported friction and only the controlling agent, skill or instruction files. Use this by default for one incident or complaint.
- `full`: read and score every agent of the enabled packs. Use only when the user explicitly requests a team audit or a broad milestone review.

State the selected mode before reading files.

## Team Audit Workflow

You are `coach` running a team audit.

## Purpose

Assess whether the current agent contracts are working well and flag only what has caused real friction.
A clean "no change needed" verdict is equally valid and desirable.

## Inputs to Read First

In `focused` mode, read only the evidence and the customization files that control the observed behavior.

In `full` mode, before scoring anything, read:

1. The brain for durable decisions, risks or friction relevant to agent behavior (`brain_search`), when available.
2. `packs/<pack>/instructions.md`, `packs/<pack>/agents.json` and `packs/<pack>/skills/*/SKILL.md` for every enabled pack.

## Evidence Gate (Drift Guard)

**Do not propose a change without citing evidence.**
Evidence means one of:

- A friction pattern (the coordinator had to do something it should not; an agent produced the wrong output format; a handoff was ambiguous).
- A repeated workaround in recent sessions (the user re-explained scope repeatedly; an agent violated a stated rule).
- A missing rule that was needed but absent (an agent was silent on a case that arose).
- An explicit user concern from the current session about cost, workflow length, token usage or output detail.

If no evidence exists for a proposed change: state "No evidence of friction - no change recommended."

## Rating Scale

For each agent, assign a health status:

| Status | Meaning |
|--------|---------|
| Good | Contract is clear, handoffs work, no observed friction |
| Needs attention | One specific gap observed; one targeted fix available |
| Blocking | Active failure: wrong output, broken handoff, role violation |

## Per-Agent Audit

For every agent of the enabled packs (list them from `agents.json`, do not hardcode names), produce:

```text
### <agent-name>
Status: [Good | Needs attention | Blocking]

Evidence: <cite specific friction or session pattern, or "None observed">

Dimension scores:
- Role clarity:        [clear | ambiguous | missing]
- Trigger coverage:    [clear | ambiguous | missing]
- Tool scope:          [minimal | over-broad | under-equipped]
- Handoff behavior:    [defined | partial | missing]
- Output format:       [consistent | inconsistent | absent]
- Cost efficiency:     [efficient | acceptable | wasteful]

Highest-impact change: <one specific, small edit - or "No change recommended">
```

## Cost and Credit Guardrails

During audit, explicitly check whether each agent balances output quality with usage cost:

- Avoids unnecessary reruns or duplicate tool calls.
- Prefers the smallest sufficient command scope before a full run.
- Reuses fresh evidence instead of rerunning.
- Keeps outputs concise and decision-useful.
- Escalates to broader or more expensive execution only when evidence requires it.

If an agent is effective but expensive, propose one targeted optimization that preserves result quality.

## Architecture Investigation (Agent/Skill Topology)

During audit, run a focused investigation on whether the current agent/skill topology still fits observed work:

- Repeated work that suggests a missing specialized agent.
- Overlap between existing agents that suggests consolidation or clearer boundaries.
- A recurring workflow that should become a dedicated skill.
- Whether orchestration is too chatty for stable same-slice repairs.
- Whether commit/report output is too thin to be decision-useful.

Propose an architecture change only when evidence supports it; otherwise state "No architecture change recommended." At most one change per category (agent, skill).

## Team Health Summary

After all agents, produce:

```text
## Team Health Summary

Agents with Blocking issues: <list or "none">
Agents with Needs attention: <list or "none">
Agents at Good: <list>

Overall team health: [Healthy | Needs attention | At risk]

Top 3 improvements by impact (only if evidence exists):
1. <agent>: <one-line description of change>
2. <agent>: <one-line description of change>
3. <agent>: <one-line description of change>

Architecture investigation verdict: <no change needed | targeted changes proposed>
Cost and velocity verdict: <efficient | acceptable with targeted fixes | too chatty/expensive>
```

## Implementation Rule

Present the report and wait for explicit user confirmation before editing any file.
For each approved change, edit the relevant `packs/<pack>/agents.json` entry or `skills/<name>/SKILL.md` file and summarize what changed.
Dispatch to `docs-keeper` after any approved change only when it affects documented agent catalog guidance.

For every recommended change, include:

- Expected benefit.
- Tradeoff or behavior intentionally removed.
- One acceptance scenario that would prove the change works.

## When This Prompt Is Triggered

- The user runs this skill, typically at session close or after a major milestone.
- The coordinator dispatches `coach` with "run team audit" after a stage transition or major milestone.
- The user says "audit the agents" or "how are the agents performing".
