---
id: 01900000-0000-7000-8000-000000000002
type: topic
summary: Home dashboard for the vault with captures to sort, items needing attention and the maps.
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
> [[Maps/Inbox.base|Inbox]] | [[Maps/Topics.base|Topics]] | [[Maps/Sources.base|Sources]] | [[Maps/Needs attention.base|Needs attention]] | [[Maps/Orphans.base|Orphans]] | [[AGENTS|Vault contract]]

Capture in the Inbox, then promote durable notes into the zone they belong to. Use `classification` and `privacy` to say how far each note may travel.

## Do now

### To sort
Newest captures first.

![[Maps/Inbox.base#Newest]]

## Attention

> [!warning] Low confidence or stale
> Empty means nothing to review. Fix it, verify it, or mark it `status: superseded`.

![[Maps/Needs attention.base#Needs attention]]

> [!info] Orphans
> Notes with no links in and no links out. Link each one to a topic, or delete it. Empty means every note is connected. Links in the properties (`topics`, `related`) count.

![[Maps/Orphans.base#Orphans]]

## Maps

> [!info] Views
> [[Maps/Topics.base|Topics]] | [[Maps/Sources.base|Sources]] | [[Maps/Inbox.base|Inbox]]

| Folder | Holds |
|---|---|
| `Inbox/` | Raw captures, sorted later |
| `Maps/` | Topic hubs and the Bases views |
| `Sources/` | Provenance of what was distilled |
| `Journal/` | Daily log, written by the CLI |

Run `cairn brain lint` before considering the vault ready.
