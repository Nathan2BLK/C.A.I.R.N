---
name: session-close
description: Close substantial work with one exact resume point, updating only the documentation dimensions that changed. Use at the end of a session that produced state worth preserving.
---

# Session close

Input: a short summary of what happened and any constraints (for example whether to commit).

## Workflow

1. Confirm the session produced substantial state worth preserving. If not, report that no closeout is needed and stop.
2. Inspect repository state only when the work happened in a git repository.
3. Capture validation evidence: commands run, pass or fail, commands intentionally not run and why, artifact paths worth keeping.
4. Update the project's canonical current-status document (through docs-keeper when the dev pack is enabled), and other files only when their dimension changed.
5. Dispatch brain-keeper to curate only evidence-backed knowledge that is reusable beyond this project.
6. When work continues later or on another machine, write a handoff with `brain_handoff_write` (from a shell `cairn brain handoff`): what was done, open next steps, files and branches. It closes the previous open handoff.
7. With the dev pack enabled: dispatch qa only when validation is required for completion and still incomplete, or risk demands an independent review; dispatch committer only when a commit was explicitly requested.

## Rules

- In a git repository, never claim a clean tree unless `git status` confirms it.
- Never hide skipped validation; say why it was skipped.
- Keep logs concise; implementation detail belongs in commits.
- Do not create new documentation structure during closeout unless asked.

## Report

- Files changed this session.
- Validation status.
- Current-status document updated, or why no update was needed; other docs with a per-file reason.
- Knowledge curated, or not applicable.
- Risks or blockers.
- One exact resume action and a short "Do not repeat" list of settled investigations or checks.
- Commit hash, when a commit was made.
