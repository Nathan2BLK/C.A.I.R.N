---
id: 01900000-0000-7000-8000-000000000001
type: reference
summary: Operating contract for one personal life brain with zones and restricted zones that never leave it.
owner: "{{owner}}"
origin: cairn-life-template
visibility: personal
classification: internal
privacy: orange
---

# Agent contract

Treat this vault as one person's life brain: paperwork, health, money, home,
vehicles, family, personal projects, career and leisure. It is not a work brain:
material that belongs to an employer or a client is never stored here.
Follow note templates, keep one idea per note, cite sources, and preserve labels.
Fail closed when provenance or sharing permission is unclear. Never publish or
widen visibility without explicit approval.

Zones: every durable note lives in one zone folder (`Admin/`, `Health/`, `Finances/`, `Housing/`, `Vehicles/`, `Family/`, `Projects/`, `Career/`, `Leisure/`).
Each zone has an index note that says what goes there and what does not; read it
before filing. Create a note in a zone with `cairn brain new --zone <Zone>`;
without a zone, a note goes to the default folder of its type. A note created in
a zone takes that zone's default labels. Dated obligations (renewals,
inspections, appointments) carry a `due` date.

Restricted zones: `Health/`, `Finances/`, `Family/` never leave this brain.
Their notes are labelled `classification: restricted` and `privacy: orange`:
the owner's own agents may read them, but no read from another brain returns
them and no export or share includes them. Do not quote, summarise or paraphrase their
content in a web search, a web request, a message, a file outside this vault or
a note in another zone or another brain. Never lower these labels, and never
move such a note out of its zone, without explicit approval. Never write an
account number, a card number, a password or an access code in any note: write
where it is stored.

Access: agents read and write through the Cairn brain tools (MCP `brain_context`,
`brain_search`, `brain_get`, `brain_new`, `brain_append`, `brain_link`,
`brain_log`); from a shell, `cairn brain <command>`.

When a tool, sign-in or MCP server fails, search the brain for the symptom first.
