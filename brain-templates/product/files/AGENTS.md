---
id: 01900000-0000-7000-8000-000000000401
type: reference
summary: Operating contract for a product brain that records how one product is built, decided, shipped and maintained.
owner: "{{owner}}"
origin: cairn-product-template
visibility: personal
classification: internal
privacy: orange
---

# Agent contract

Treat this vault as the brain of one product: why it exists, how it is built,
what was decided and why, what shipped, what was researched, what bit us and
how to work on it. It complements the product's repository and its public
documentation; it does not copy them. Write here what a new maintainer would
otherwise have to ask a person.
Follow note templates, keep one idea per note, cite sources, and preserve labels.
Fail closed when provenance or sharing permission is unclear. Never publish or
widen visibility without explicit approval.

Zones: every durable note lives in one zone folder (`Product/`, `Architecture/`, `Components/`, `Decisions/`, `Roadmap/`, `Releases/`, `Research/`, `Gotchas/`, `Procedures/`, `Glossary/`, `Governance/`).
Each zone has an index note that says what goes there and what does not; read it
before filing. Create a note in a zone with `cairn brain new --zone <Zone>`;
without a zone, a note goes to the default folder of its type.

Recording rules:
- Search before writing: update or link an existing note instead of adding a
  near duplicate.
- A decision is one note in `Decisions/`: context, options considered, the
  choice, consequences, sources, `decided` date and `status` (proposed,
  active, rejected, superseded). Never rewrite an active decision: write a new
  one with `supersedes` and set `superseded_by` on the old one.
- A release is one note in `Releases/` per version (`kind: release`,
  `version`, `released`): what shipped, breaking changes, migrations, known
  issues, with a link to the changelog entry.
- A gotcha is symptom, cause and verified fix. Mark `confidence: low` until
  the fix is verified.
- Research records the question, method, evidence with links, and the verdict;
  the decision it fed links back to it.
- Every note links to at least one component, zone index or topic, and names
  its sources: a commit, a pull request, an issue, a page or a person.
- The daily log (`Journal/`) is written with `cairn brain log`: one line per
  meaningful step, with links to the notes it changed.
- Prefer facts with dates and versions over adjectives. When a fact may have
  changed, say when it was last verified (`verified`).

Never store here: secrets, tokens or credentials (write where they are kept),
personal data about users, or content that a third party gave under
confidentiality (an employer, a client, a private pack's owner). Private packs
and their content stay in their own repositories and their own brains; this
brain may name a pack and describe the public contract it uses.

Access: agents read and write through the Cairn brain tools (MCP `brain_context`,
`brain_search`, `brain_get`, `brain_new`, `brain_append`, `brain_link`,
`brain_log`); from a shell, `cairn brain <command>`.

When a tool, sign-in or MCP server fails, search the brain for the symptom first.
