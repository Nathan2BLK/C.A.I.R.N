### Why update
- **Cairn tells you when an agent goes round in circles.** The same tests fail again after two rounds of repairs: you see it at once, and one click hands the work to a stronger model or another tool that looks at it with fresh eyes.

### Added
- **"npm test" failed 3 times, with changes in between.** When the same check (tests, build, lint, types) keeps failing and is no better than before, the conversation says so, and Control says it under *Needs you*. While the agent works you can stop it; afterwards you can hand the work over. Fixed rules: no model is asked, nothing stops by itself, and Cairn stays silent when there is progress or when it cannot tell.
- **Pass on "My requests only".** When you change tool or start fresh, choose what the next one is told: the whole conversation, or your requests, the changed files and the failing check, without the answers that did not help. You read the exact text before you send. API: `pass` on `POST /api/workspace/sessions/<id>/switch`, `rounds` on a session.

### Changed
- **After steps that keep failing, handing the work to a stronger model comes first**, with your requests and the files. Going on in the same conversation with that model is still offered, second.
