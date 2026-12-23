---
title: Agent team and workflows
description: How the coordinator classifies a request, dispatches specialists with bounded briefs and verifies the result.
---

You talk to the **coordinator**. It owns the conversation, classifies the request, hands bounded briefs to specialists and verifies the result. Specialists never call one another. The roster, tiers and tools are generated from the packs: [pack and agent catalog](/docs/reference/packs/).

## Roles

| Role | Does | Edits files? |
|---|---|---|
| coordinator | Clarifies, picks the smallest workflow, dispatches, enforces gates, reports | Only tiny, low-risk work |
| researcher | Answers questions that need external or current facts, with sources | No |
| planner | Ordered plan; discovery mode maps an unfamiliar repository | No |
| developer | Code and tests in the named writable target; isolated, cleanup and diagram modes | Yes |
| qa | Independent review and tests; evaluation mode runs eval commands | No |
| committer | Stages and commits only approved files | No (git only) |
| docs-keeper | Updates only the docs a change affected | Docs |
| brain-keeper | Recalls and curates durable knowledge through the brain tools | Brain |
| coach | Improves definitions from evidence, and helps you create agents, skills, packs and brains | Only after confirmation |
| presenter, designer | Decks and visual design (opt-in `creative` pack) | Yes |

## Modes

Agents can be turned off per pack, except the coordinator, the coach and the steps of a mode (planner, developer, qa). Packs can add modes.

Every request is exactly one mode, and a mode is not a pipeline: a stage is added only when the evidence or the acceptance check needs it.

```mermaid
%% alt: The coordinator classifies a request into one mode: answer directly, analysis read-only, docs-only via docs-keeper, implement via planner if needed, then developer, then qa by risk, validate via qa, release via committer.
flowchart LR
  C{Coordinator}
  C -->|ANSWER| A[Answer]
  C -->|ANALYSIS| N[Read-only look]
  C -->|DOCS_ONLY| D[docs-keeper]
  C -->|IMPLEMENT| P[planner, developer, qa]
  C -->|VALIDATE| V[qa]
  C -->|RELEASE| K[committer]
```

## A typical feature

```mermaid
%% alt: The user asks for a feature; the coordinator bounds it and asks the planner for a plan, the developer for the change and tests, qa for an independent review, then reports; the committer commits only when asked.
sequenceDiagram
  participant U as You
  participant C as coordinator
  participant P as planner
  participant D as developer
  participant Q as qa
  U->>C: Add X, with tests
  C->>P: bounded brief
  P-->>C: ordered plan
  C->>D: brief and plan
  D-->>C: changed files, test results
  C->>Q: independent review
  Q-->>C: findings, verdict
  C-->>U: outcome, validation, risks
```

## Rules the coordinator follows

- It keeps only tiny work: one file, about 20 lines or fewer, at most 5 read, search or run calls. Behavior, tests and reading several files go to a specialist.
- Briefs stay under about 300 words: objective, scope, acceptance, constraints, evidence, required return.
- Independent slices run in parallel, at most four at a time, never on the same file.
- The developer and qa repair loop stops after two iterations and goes back to planning.
- Never claim validation that was not run; destructive actions and external writes need explicit authorization.
- When you say stop, it stops.

These rules are checked, not only written: replay scenarios (`evals/scenarios/`) test them against recorded sessions. See [Guardrails](/docs/build/guardrails/).

## Workflow skills

| Skill | Use |
|---|---|
| `session-start` | Resume work from the shortest current context |
| `session-close` | Close substantial work with one exact resume point, updating only what changed |
| `feature` | Deliver a feature end to end through IMPLEMENT |
| `review` | Severity-ordered review of a module, feature or commit range |
| `cairn` | Use the brain tools (from `brain-skill`) |

Skills load only when a task needs them, so they do not count against the always-loaded budget.
