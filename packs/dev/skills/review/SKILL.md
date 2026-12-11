---
name: review
description: Review a module, feature or commit range for regressions, missing tests and quality gaps, with severity-ordered findings and a commit verdict. Use before committing or when confidence in a change is low.
---

# Review

Input: the target to review (module, files or commit range). Ask one short question only if the target is missing.

Review the target for regressions, missing tests and quality gaps. Do not edit product files.

## Return

1. Findings ordered by severity:
   - Blocking: behavioral regressions, missing tests for changed logic, failing gates.
   - Minor: edge-case gaps, weak assertions.
   - Doc-only: stale docs or project context gaps.
1. File references for each finding.
1. Validation gaps: claims not backed by executable checks.
1. Verdict: ready for commit, yes or no, with rationale.
