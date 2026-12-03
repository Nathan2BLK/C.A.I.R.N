---
type: reference
summary: Vitest test isolation resets module state between files and helps expose hidden coupling.
classification: public
topics: ["testing", "javascript"]
tags: [vitest, tests, isolation]
updated: 2026-11-29
---
# Vitest isolation

## Module state

Workers isolate each test file. Explicit reset hooks are still useful when a single file shares mutable state.
