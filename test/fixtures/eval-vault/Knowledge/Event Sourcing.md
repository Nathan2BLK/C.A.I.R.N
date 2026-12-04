---
id: note-events
type: reference
summary: Append-only event design and snapshot guidance.
aliases: [ES, event log]
topics: [architecture, data]
---
# Event Sourcing

Commands append immutable events; projections rebuild state from the stream.
