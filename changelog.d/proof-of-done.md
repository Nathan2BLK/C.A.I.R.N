## [Upcoming 1.2.0]

### Why update
- **You no longer have to take "done, the tests pass" on trust.** Under the agent's last words, the Workspace says whether the session backs them: Proved, Not verified or Contradicted, with the reason in plain words.

### Compatibility
- Nothing to do. Sessions recorded before this version are read too: where they did not keep a whole command or how it ended, the answer is *not verified*. `GET /api/workspace` rows gain a `proof` field, steps gain `command`, `background` and `exit`: additions only.

### Added
- **Proof of done in the Workspace.** At the end of each turn, Cairn sets what the agent said (tests pass, the build passes, lint is clean, types check, committed, pushed, done) against what the session shows: the commands that ran, how each ended, the files changed after. Fixed rules decide, never a model, and Cairn runs nothing for it. *Proved*: the command ran, ended well, and nothing changed after it. *Contradicted*: the last run failed and nothing was changed or run again. *Not verified* for everything Cairn cannot tell, with why: no such command, a file changed since, only some tests ran, `npm test || true` or `| tail` hiding the end, a command in the background, a tool that does not say how a command ended. A contradiction opens by itself and marks the session in the list. Answers are read in English and in French.
- **`cairn workspace proof <session id>`** prints the same in a terminal (`--turn`, `--json` as `cairn.proof/1`), with an exit code a script can act on: 0 proved or nothing claimed, 2 not verified, 3 contradicted. `cairn workspace run` ends with the verdict of its turn. In the hub API: `GET /api/workspace/sessions/<id>/proof`.
- **Proof of done on Control.** A tile counts the last answers of your sessions as proved, not verified or contradicted, and lists the doubtful ones, each leading to its session. A contradicted answer shows under *Needs you*. The tile only reads.

### Changed
- **A long command output keeps its end.** A session kept the first 4,000 characters of what a command printed; it now keeps the start and the last 1,500, where a test run or a build says how it went. Each command step also keeps its whole command (secrets masked) and, when the tool gives it, its exit status.
