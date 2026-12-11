---
id: 01900000-0000-7000-8000-000000000002
type: topic
summary: Home dashboard for the life brain with upcoming deadlines, open projects, items needing attention and the zones.
owner: "{{owner}}"
origin: cairn-life-template
visibility: personal
classification: internal
privacy: orange
cssclasses:
  - brain-home
---

# Home

> [!brain] Start here
> [[Maps/Inbox.base|Inbox]] | [[Maps/Deadlines.base|Deadlines]] | [[Maps/Projects.base|Projects]] | [[Maps/Zones.base|Zones]] | [[Maps/Needs attention.base|Needs attention]] | [[Maps/Orphans.base|Orphans]] | [[AGENTS|Vault contract]]

Capture in the Inbox, then file each note in its zone. Give a note a `due` date when something expires or must be done by a day: it then shows under Deadlines.

## Do now

### Overdue
Empty means nothing is late.

![[Maps/Deadlines.base#Overdue]]

### Upcoming deadlines
Renewals, inspections, appointments and declarations, soonest first.

![[Maps/Deadlines.base#Upcoming]]

### Open projects

![[Maps/Projects.base#Open projects]]

## Attention

> [!warning] Low confidence or stale
> Empty means nothing to review. Fix it, verify it, or mark it `status: superseded`.

![[Maps/Needs attention.base#Needs attention]]

> [!info] Orphans
> Notes with no links in and no links out. Link each one to its zone index or a topic, or delete it. Empty means every note is connected.

![[Maps/Orphans.base#Orphans]]

## Recently added

> [!brain] Latest notes across the zones
> In a terminal: `cairn brain search`.

![[Maps/Zones.base#Recent]]

## Zones

> [!info] One index per zone
> [[Admin/Admin|Administration]] | [[Health/Health|Health]] | [[Finances/Finances|Finances]] | [[Housing/Housing|Housing]] | [[Vehicles/Vehicles|Vehicles]] | [[Family/Family|Family]] | [[Projects/Projects|Personal projects]] | [[Career/Career|Work and training]] | [[Leisure/Leisure|Leisure]]

| Zone | Holds |
|---|---|
| [[Admin/Admin\|Administration]] | Paperwork: identity documents, contracts, insurance policies, subscriptions and dealings with public offices. |
| [[Health/Health\|Health]] (restricted) | Medical history, practitioners, treatments, vaccinations and appointments. |
| [[Finances/Finances\|Finances]] (restricted) | Budget, accounts, savings, loans, investments and taxes. |
| [[Housing/Housing\|Housing]] | The home: lease or ownership, utilities, appliances, maintenance and works. |
| [[Vehicles/Vehicles\|Vehicles]] | Cars, bikes and other vehicles: papers, inspections, servicing, repairs and known weak points. |
| [[Family/Family\|Family]] (restricted) | The people close to you: household, relatives, their important dates and what you handle for them. |
| [[Projects/Projects\|Personal projects]] | Things you are building or changing on your own time, each with an objective, a state and next steps. |
| [[Career/Career\|Work and training]] | Your own side of working life: employment contracts, career steps, courses, certifications and skills. |
| [[Leisure/Leisure\|Leisure]] | Travel, hobbies, sport, culture and places worth remembering. |
| `Inbox/` | Raw captures, sorted later |
| `Maps/` | Topic hubs and the views: [[Maps/Deadlines.base\|Deadlines]], [[Maps/Projects.base\|Projects]], [[Maps/Procedures.base\|Procedures]], [[Maps/Assets.base\|Assets]], [[Maps/People.base\|People]], [[Maps/Topics.base\|Topics]] |
| `Sources/` | Provenance of what was distilled |
| `Journal/` | Daily log, written by the CLI |

> [!warning] Restricted zones
> Health, Finances, Family: their notes never leave this brain. See the [[AGENTS|vault contract]].

Notes tagged `example` are placeholders: make them yours or delete them. Run `cairn brain lint` before considering the vault ready.
