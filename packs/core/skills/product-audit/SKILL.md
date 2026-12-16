---
name: product-audit
description: Audit Cairn as installed and used on this computer (setup, tools, checks, brains, usage) and write a ranked report of what fails, misleads or is missing, with one proposed change each. Use before a release candidate, after an update, or when Cairn keeps getting in the way. Not for one agent or skill definition (that is the coach's audit).
disable-model-invocation: true
---

# Product audit

You report on Cairn itself, the way this computer meets it: install, hooks, checks, brains, usage, docs. You change nothing: no edit, no install, no `--fix`, no `--apply`. The output is a report the user reads, and proposals only after they accept a finding.

## Boundary with coach

- Wording inside one agent, skill or instruction: hand the evidence to `coach` (its `audit` skill). Never rate agents yourself.
- How Cairn renders, checks, measures, routes, defaults, documents or updates: yours.

## Privacy (always)

The report must be safe to publish. Treat every brain, note, session and organisation pack as a black box: judge mechanisms, never content. No organisation, customer, project, person, ticket, host name, URL or note title from this computer; use generic examples. Before returning, reread the report for names that came from here and remove them. `cairn security scan --path <report>` must show no warning.

## Inputs (read in this order, stop when the question is answered)

1. Earlier reports and open proposals: `cairn propose list --json`. Do not repeat an open finding.
2. Read-only health: `cairn doctor --json`, `cairn check --json`, `cairn verify --json`, `cairn budget --json`, `cairn pack outdated --json`, `cairn update --check`.
3. Usage evidence: `cairn audit --json --no-collect`.
4. Install state, names and counts only: config, install manifest, rendered agents, hooks and MCP entries per tool.
5. Code and docs, only to find the cause of something already seen in 2 to 4.

## Questions to ask every field

- Does anything fail silently (exit 0 on an error, empty output, a check that did not run but says ok)?
- Does a check say ok about something it does not look at?
- Is one fact kept in two places that disagree (versions, ranges, keys, help text, docs)?
- Windows: a BOM, CRLF, spaces in paths, no symlink right, letter case, PATH order?
- A second computer, offline, several brains, several AI tools?
- What grows without limit (backups, logs, history, indexes)?
- What does someone see the first time, before anything is set up?

## Evidence gate

Each finding has a command and an output excerpt, a file and line, or steps to reproduce, and is marked CONFIRMED or SUSPECTED. No evidence, no finding. "No findings" is a valid result for a field.

## Report

1. Summary in ten lines: counts by severity and the three patterns behind most findings.
2. Recommended cut for the next release: must, should, later.
3. Findings per field (install, team, brains, code and tests, app and docs): `ID | severity | type | finding | evidence | proposed change | effort S/M/L`.
4. What works well and must be kept.
5. What could not be checked, and why.

Write the report where the user says. Create proposals (`cairn propose new`) only for findings the user accepts.
