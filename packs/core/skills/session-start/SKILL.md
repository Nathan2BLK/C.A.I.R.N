---
name: session-start
description: Resume work from the shortest current context. Use at the start of a session; expand context and validation only when the requested task needs them.
---

# Session start

1. Use the session digest when one is present; otherwise call `brain_context` (Cairn MCP) or run `cairn context`.
2. Read the project's current-status or handoff document first, when it exists. Show the latest open brain handoff (the digest's `handoff`, or `brain_handoff_latest`; from a shell `cairn brain handoff --latest`), which may come from the other machine.
3. Expand only to the specific context, decision, risk or roadmap item needed to resolve an ambiguity in the current task.
4. For repository work, read the project's agent instructions and note constraints and quality gates.
5. Recall prior knowledge with `brain_search` only when the task could benefit from it.
6. Check git status only when tree state affects the request; confirm tool versions only when execution or compatibility matters.
7. For code work only, run a baseline test when there is no fresh evidence for the same tree and scope.
   - If the baseline is blocked (permissions, sandbox, missing tools, external services), record the exact command and blocker and run the smallest useful fallback.
   - Never report blocked tests as passing; distinguish a prior known-good baseline from the latest run.

Do not create files, sidecars or project state during session start.

## Report

- Project state: what works and what is in progress.
- Relevant risks and blockers only.
- Prior knowledge, when recall was applicable.
- Branch, when git state was applicable.
- Test baseline or blocked validation, for code work.
- Recommended next step.
