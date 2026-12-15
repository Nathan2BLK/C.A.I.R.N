---
name: review
description: Review a module, feature or commit range for regressions, missing tests and quality gaps, with severity-ordered findings and a commit verdict. Use before committing or when confidence in a change is low.
---

# Review

Input: the target to review (module, files or commit range). Ask one short question only if the target is missing.

Review the target for regressions, missing tests and quality gaps. Do not edit product files.

Report only actionable findings: each names a file and line, why it matters and a concrete fix. Drop a finding you cannot tie to a line or a fix, and merge duplicates: in measured reviews, filtering for actionability mattered more than any other step, and extra passes added mostly noise.

Check the changed lines for risky calls (`eval`, `exec`, shell commands built from input, `shell=True`, unsafe deserialization such as `pickle.load` or `yaml.load` without a safe loader, SQL built by string concatenation) and, when the repository has a security scanner configured, run it on the changed files and report only new findings: agent-written patches introduce these classes far more often than people do.

## Return

1. Findings ordered by severity:
   - Blocking: behavioral regressions, missing tests for changed logic, failing gates, new security findings.
   - Minor: edge-case gaps, weak assertions.
   - Doc-only: stale docs or project context gaps.
1. For each finding: file and line, and the fix.
1. Validation gaps: claims not backed by executable checks.
1. Verdict: ready for commit, yes or no, with rationale.
