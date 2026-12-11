---
id: 01900000-0000-7000-8000-000000000402
type: topic
summary: Home dashboard for the product brain with open roadmap items, recent decisions and releases, items needing attention and the zones.
owner: "{{owner}}"
origin: cairn-product-template
visibility: personal
classification: internal
privacy: orange
cssclasses:
  - brain-home
---

# Home

> [!brain] Start here
> [[Maps/Inbox.base|Inbox]] | [[Maps/Roadmap.base|Roadmap]] | [[Maps/Decisions.base|Decisions]] | [[Maps/Releases.base|Releases]] | [[Maps/Components.base|Components]] | [[Maps/Zones.base|Zones]] | [[Maps/Needs attention.base|Needs attention]] | [[AGENTS|Vault contract]]

Capture in the Inbox, then file each note in its zone. Record a choice as a decision, a version as a release, a trap as a gotcha. Search before writing.

## Now

### Open on the roadmap
Milestones and epics still running.

![[Maps/Roadmap.base#Open milestones]]

### Latest decisions

![[Maps/Decisions.base#Recent]]

### Latest releases

![[Maps/Releases.base#Releases]]

## Attention

> [!warning] Low confidence or stale
> Empty means nothing to review. Fix it, verify it, or mark it `status: superseded`.

![[Maps/Needs attention.base#Needs attention]]

> [!info] Orphans
> Notes with no links in and no links out. Link each one to a component, a zone index or a topic, or delete it. Empty means every note is connected.

![[Maps/Orphans.base#Orphans]]

## Recently changed

> [!brain] Latest notes across the zones
> In a terminal: `cairn brain search`.

![[Maps/Zones.base#Recent]]

## Zones

> [!info] One index per zone
> [[Product/Product|Product]] | [[Architecture/Architecture|Architecture]] | [[Components/Components|Components]] | [[Decisions/Decisions|Decisions]] | [[Roadmap/Roadmap|Roadmap]] | [[Releases/Releases|Releases]] | [[Research/Research|Research]] | [[Gotchas/Gotchas|Gotchas]] | [[Procedures/Procedures|Procedures]] | [[Glossary/Glossary|Glossary]] | [[Governance/Governance|Governance]]

| Zone | Holds |
|---|---|
| [[Product/Product\|Product]] | Why the product exists: vision, goals and measures, users, positioning, principles and non-goals. |
| [[Architecture/Architecture\|Architecture]] | How the product is built as a whole: layers, data flows, contracts and schemas, security and threat model. |
| [[Components/Components\|Components]] | One note per module, package, service, adapter or external dependency. |
| [[Decisions/Decisions\|Decisions]] | Decision records, one per note, superseded and never rewritten. |
| [[Roadmap/Roadmap\|Roadmap]] | Milestones and epics with their state, open work items and open questions. |
| [[Releases/Releases\|Releases]] | One note per released version: what shipped, breaking changes, migrations, known issues. |
| [[Research/Research\|Research]] | Studies, benchmarks, landscape surveys, spikes and experiments, with their verdict. |
| [[Gotchas/Gotchas\|Gotchas]] | Traps, bugs and incidents: symptom, cause and verified fix. |
| [[Procedures/Procedures\|Procedures]] | Runbooks: setup, tests, CI, release, review and support. |
| [[Glossary/Glossary\|Glossary]] | One note per term of the product's vocabulary. |
| [[Governance/Governance\|Governance]] | Maintainers and roles, access to this brain, licence, contribution and security policy. |
| `Inbox/` | Raw captures, sorted later |
| `Maps/` | Topic hubs and the views: [[Maps/Roadmap.base\|Roadmap]], [[Maps/Decisions.base\|Decisions]], [[Maps/Releases.base\|Releases]], [[Maps/Components.base\|Components]], [[Maps/Procedures.base\|Procedures]], [[Maps/People.base\|People]], [[Maps/Topics.base\|Topics]] |
| `Sources/` | Provenance of what was distilled |
| `Journal/` | Development log, written by the CLI |

Notes tagged `example` are placeholders: make them yours or delete them. Run `cairn brain lint` before considering the vault ready.
