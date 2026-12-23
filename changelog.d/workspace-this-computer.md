## [Upcoming 1.2.0]

### Why update
- **See what your sessions cost this computer, and let the idle ones sleep.** Open sessions keep their memory even while they wait for you: one panel shows it, one button frees it, and your next message wakes the session. See Added.

### Compatibility
- Workspace: nothing sleeps by itself until you choose a delay, and 8 sessions stay the most open at once. An older Cairn shows a session left asleep as ended; you can continue it there.

### Added
- **This computer, in the Workspace.** Under the list of sessions, see the memory that is free and what each open session uses, tool and programs together. **Sleep** closes a session that waits for you and frees its memory; your next message opens it again where it was. You can let sessions sleep by themselves after 15, 30 or 60 minutes, and choose how many may be open at once (4 to 16). New routes `/api/workspace/machine` and `/api/workspace/sessions/<id>/sleep`.
