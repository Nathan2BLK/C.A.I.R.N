## [Upcoming 1.2.0]

### Fixed
- **Portability sees a tool you installed but never started.** `cairn portability` and Control › Portability said "No AI tool found" until the tool had been opened once, while Setup already showed it. For Codex, they now say to start it once and run `cairn install --apply`.
- **Portability leaves alone the tools you told Cairn to leave alone.** They are named apart, and `cairn portability check` never starts them.
