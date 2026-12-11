---
name: infer-check
description: "Low-cost inference/eval check — dispatch qa in Evaluation mode to run val/test metrics and artifact validation with concise output."
argument-hint: "Describe what to evaluate and constraints."
disable-model-invocation: true
---
# Infer-Check Prompt

**Input (free text from the user):** $ARGUMENTS

Map the input onto these fields: `target`, `constraints`. Anything not provided is unspecified: use a safe default, and ask one short question only if it is essential.

Run a standardized runtime evaluation check via `qa` in Evaluation mode.

**Target**: {target}
**Constraints**: {constraints}

Execution rules:

1. Dispatch to `qa` in Evaluation mode first.
2. Verify prerequisites before running commands (saved model, expected artifact paths).
3. Run minimum command set required to answer the request.
4. Default to eval-only flow (no training).
5. Avoid duplicate reruns unless output is missing or corrupted.
6. For network-related failures, do at most one smaller fallback run, then stop.

Required output:

- Commands run
- Requested metrics only, using the project's native evaluation names
- Artifact paths produced/verified
- What was intentionally skipped to control cost
- Recommendation for next dispatch (`qa`, `developer`, `docs-keeper`, or `committer`)
