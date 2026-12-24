## [Upcoming 1.2.0]

### Changed
- Learning proposes better sentences: it reads hurried typing (missing accents, "dont", "u"), understands more ways to state a habit, and passes over more one-off remarks. On 320 invented messages the rules had never met, 68% of the proposals are right (54% before) and 48% of the lasting sentences are found (33% before). `npm test` now measures it.

### Fixed
- Learning passes over anything in the session folders that is not a regular file.
