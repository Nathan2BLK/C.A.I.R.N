---
id: 01900000-0000-7000-8000-000000000002
type: topic
summary: Home dashboard for the vault with open work, items needing attention, recent knowledge and the maps.
owner: "{{owner}}"
origin: cairn-vault-template
visibility: personal
classification: internal
privacy: orange
cssclasses:
  - brain-home
---

# Home

> [!brain] Start here
> [[Maps/Inbox.base|Inbox]] | [[Maps/Work.base|Work]] | [[Maps/Knowledge.base|Knowledge]] | [[Maps/Systems.base|Systems]] | [[Maps/Teams.base|Teams]] | [[Maps/Topics.base|Topics]] | [[Maps/Needs attention.base|Needs attention]] | [[Maps/Orphans.base|Orphans]] | [[AGENTS|Vault contract]]

Capture in the Inbox, then promote durable notes into the typed folders. Use `classification` and `visibility` to separate private and work material in this single vault.

## Do now

### Open tickets
Most recently touched first.

![[Maps/Work.base#Open tickets]]

### Open workstreams

![[Maps/Work.base#Open workstreams]]

## Attention

> [!warning] Low confidence or stale
> Empty means nothing to review. Fix it, verify it, or mark it `status: superseded`.

![[Maps/Needs attention.base#Needs attention]]

> [!info] Orphans
> Notes with no links in and no links out. Link each one to a topic, a system or a team, or delete it. Empty means every note is connected. Links in the properties (`topics`, `related`) count.

![[Maps/Orphans.base#Orphans]]

> [!question] To verify
> Medium confidence: written from documents, not yet confirmed on the system.

![[Maps/Knowledge.base#To verify]]

## Recently learned

> [!brain] Latest distilled knowledge
> The last notes written or updated in Knowledge and Procedures. In a terminal: `cairn brain search`.

![[Maps/Knowledge.base#Recent]]

## Maps

> [!info] One view per layer
> [[Maps/Knowledge.base|Knowledge]] | [[Maps/Procedures.base|Procedures]] | [[Maps/Systems.base|Systems]] | [[Maps/Teams.base|Teams]] | [[Maps/People.base|People]] | [[Maps/Sources.base|Sources]] | [[Maps/Work.base|Work]] | [[Maps/Topics.base|Topics]]

| Folder | Holds |
|---|---|
| `Inbox/` | Raw captures, sorted later |
| `Work/` | Tickets (`work-item`) and workstreams |
| `Knowledge/` | Decisions, gotchas, concepts, references |
| `Procedures/` | Repeatable runbooks |
| `Systems/`, `Teams/`, `People/` | What exists and who is responsible |
| `Maps/` | Topic hubs and the Bases views |
| `Sources/` | Provenance of what was distilled |
| `Journal/` | Daily log, written by the CLI |

Run `cairn brain lint` before considering the vault ready.
