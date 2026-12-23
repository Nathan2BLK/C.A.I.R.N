## [Upcoming 1.2.0]

### Why update
- **A note that stopped being true says so.** When your AI tool reads a passage such as "not merged yet" and a newer note covers the subject, Cairn tells it to check the newer note first.

### Added
- **Notes that may be out of date.** `cairn brain garden` lists the sentences that announce something unfinished, nobody checked for a week, and that a newer note seems to settle, with the two notes side by side. Answers given to your tools carry the same warning (`doubt`), inside their token budget. Fixed rules: no model, nothing written, nothing hidden.
- **Notes replaced but still served.** The garden also names a note that another one says it replaces while it still reads as current, and, after 60 days and 100 questions, the notes no tool was ever given.
- **What your tools read most comes first.** The count of use keeps an opaque key per note in the local retrieval ledger, never a name or a question.

### Fixed
- `cairn brain garden` no longer reports a link in a table (`[[Note\|label]]`) as broken, nor two folder index notes as similar.
