---
name: feature
description: Deliver a code or configuration feature end to end through the coordinator's IMPLEMENT mode. Use when implementation, validation and affected docs are requested; not for analysis, docs-only, validation-only or review work.
---

# Feature

Input: the feature, its scope and any constraints (for example whether to commit).

If the request is analysis, docs-only, validation-only, review or release work, stop and route it through the matching coordinator mode instead.

## Sequence

1. Clarify scope only when ambiguous (one question at most).
2. Dispatch planner when the change is multi-file, risky or unclear.
3. Dispatch developer for the implementation and its tests; use isolated mode for independent parallel slices.
4. Dispatch qa in evaluation mode when runtime or evaluation evidence is needed.
5. Dispatch qa for review when risk or the acceptance criteria require independent validation.
6. If qa returns only narrow same-slice fixes, run one bounded developer and qa repair loop without replanning unless scope changes.
7. Dispatch docs-keeper only for documentation dimensions the stable slice actually changed.
8. Dispatch committer only when a commit was explicitly requested.

## Cost defaults

- Start with the smallest sufficient command and tool scope.
- Reuse fresh evidence; avoid duplicate reruns.
- Escalate to broader or more expensive runs only when the acceptance criteria require it.
- Keep one logical slice active at a time unless slices are independent.

## Validation target

The project's documented lint, type-check, test and runtime gates pass where applicable.

## Report

Outcome, roles used, quality-gate results, docs updated, and the commit hash when a commit was made.
