### Why update
- **Two people can write in the same brain, and nobody has to merge anything in a terminal.** When both sides changed, a pull or a push brings the notes together one by one, and nothing anyone wrote is lost. See Added.

### Compatibility
- Nothing to do: brains, packs and settings are unchanged. A brain merged by this version is an ordinary git history that earlier versions read. A push of a brain that is behind its remote, refused until now, first brings in the remote's commits.

### Added
- **Shared brains merge note by note.** `cairn brain sync --push`, `--pull` and the brain's Backup tab no longer stop at "diverged: merge them in a terminal". Changes in different notes or different places of one note are both kept, the journal and `log.md` keep every line of both, the strictest privacy label wins and a retired note stays retired. When two people rewrote the same passage, the shared version stays in place and the other is kept in a `## Conflict` section with its author's name. No git conflict marker is ever written, nothing is force-pushed, a file being edited is never overwritten, and the version before the merge stays in the history.
- **`cairn brain doctor` lists the notes with two versions to settle**: Conflict sections, git markers left by a merge done by hand, and the second copies OneDrive, Dropbox or Syncthing leave.
