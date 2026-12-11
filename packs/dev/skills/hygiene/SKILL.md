---
name: hygiene
description: "Safe repository hygiene workflow - detect deprecated or out-of-scope code, propose cleanup with evidence, execute approved slices, then sync docs."
argument-hint: "Describe cleanup scope and constraints (example: \"Hygiene pass on service module, report-first, no deletions without approval\")."
disable-model-invocation: true
---
# Hygiene Prompt

**Input (free text from the user):** $ARGUMENTS

Map the input onto these fields: `target`, `constraints`. Anything not provided is unspecified: use a safe default, and ask one short question only if it is essential.

Run a repository hygiene workflow via `developer` in Cleanup mode.

**Target**: {target}
**Constraints**: {constraints}

Trigger guidance:

- Use during an audit when cleanup debt signals are present.
- Use manually when a cleanup/deprecation pass is explicitly requested.

Cleanup debt signals:

1. Three milestone deliveries without a hygiene pass.
2. Repeated churn in the same files for lint/tests/docs.
3. Repeated docs or contract drift from implementation.

Execution rules:

1. Start in report-first mode.
2. Require explicit approval before destructive edits.
3. Apply smallest safe cleanup slices.
4. Run full quality gates after each approved slice.
5. Dispatch `docs-keeper` after any accepted cleanup.
6. Dispatch `committer` only when gates pass.

Required output:

- Candidate list with evidence
- Action per candidate (`safe-remove` / `deprecate-first` / `keep`)
- Risk and rollback notes
- Implemented changes and validation status
- Docs sync and commit recommendation
