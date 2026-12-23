## [Upcoming 1.2.0]

### Added
- **A support report you can read.** The file of `cairn doctor --report` (Settings › Help and support › Create a support report) now opens with a few plain sentences: the version, the worst problems of the last 7 days, what the health check found, and what is missing. Written by fixed rules, redacted like the rest.

### Changed
- **The brain tools refuse an argument they do not know.** An AI tool that sent a misspelt filter to `cairn mcp serve` got the answer to another question without knowing it. The server now names the argument and the ones the tool takes, before it reads or writes anything. Nothing changes for a call that follows the announced tool list.
