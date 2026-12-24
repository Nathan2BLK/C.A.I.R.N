# What Cairn guarantees

<!-- Generated from core/guarantees/registry.mjs. Change the registry, then run: UPDATE_SNAPSHOTS=1 node --test test/guarantees.test.mjs -->

A promise in a document protects nobody unless something holds it. This page lists every promise Cairn makes, how it is held, and what it does not cover. `cairn guarantees` (and **Control**, **Guarantees** in the app) checks them on your own computer: it only reads, stays offline and calls no model.

Each promise is held in one of three ways:

- **Checked on your computer**: a check looks at your installation each time you ask.
- **Held by tests**: there is nothing to look at on a computer; the tests named here run before every release and fail if the promise stops being true.
- **Words only**: no mechanism holds it yet. Cairn says so instead of calling it a guarantee.

A promise cannot join this page without an entry in the registry, and an entry cannot name a test that does not exist: `test/guarantees.test.mjs` checks both.

## Runs on your computer

`local-only` · checked on this computer

Cairn runs on your computer. Its server answers this computer only, never the network.

**Why.** An assistant that holds your notes and steers your tools must not be reachable by another machine or another web page.

**Not covered.** Another program running under your own account on this computer is outside what Cairn can stop.

**Held by.** `test/hub.test.mjs` (“hub binds 127.0.0.1 only and refuses any other host”); `test/security-standards.test.mjs` (“SEC-13 loopback only”); and the live check of `cairn guarantees`.

## Online only when you say

`online-on-your-action` · checked on this computer

Cairn sends no telemetry. It goes online only for what you start or turn on, and it keeps a list of every time it did.

**Why.** Most AI tools report home by default and you find out from a blog post. Here the list of outbound calls is closed, and you can read what left.

**Not covered.** The list covers Cairn itself. The AI tools (Claude Code, Copilot, Kiro, Codex) go online as they always do, and the desktop app asks GitHub whether a new version exists.

**Yours to adjust.** Each background job that goes online is off until you turn it on (Scheduled). The list itself can be turned off or emptied: cairn guarantees journal off, cairn guarantees journal clear.

**Held by.** `test/guarantees-egress.test.mjs` (“egress map: every file that can reach the network is on the closed list”); `test/guarantees-egress.test.mjs` (“egress journal: the git runner writes one line per network command”); `test/hub.test.mjs` (“no outbound network”); and the live check of `cairn guarantees`.

## No model call behind your back

`no-model-without-you` · checked on this computer

Cairn itself never calls a model. An AI tool starts only when you start a session, run a live check, or schedule a task yourself.

**Why.** Credits are money. Measuring, checking and opening the app must cost nothing, and nothing may spend for you unseen.

**Not covered.** What an AI tool spends once you started it is that tool's own accounting; Usage shows it afterwards.

**Yours to adjust.** Scheduled AI tasks are yours to add, pause or remove (Scheduled); the number of runs a day has a ceiling you set.

**Held by.** `test/guarantees-egress.test.mjs` (“AI tools are started from a closed list of files”); and the live check of `cairn guarantees`.

## Preview first, undo after

`preview-and-undo` · checked on this computer

Every change to your files shows a preview first. Every file an install touches is backed up, and cairn rollback puts back the exact bytes.

**Why.** A tool that edits your setup in place, with no way back, makes every update a risk.

**Not covered.** Backups cover what Cairn installs into your tools. Your brain is your own git repository: its history is its undo.

**Held by.** `test/install.test.mjs` (“install apply is idempotent and rollback restores exact bytes”); `test/hub.test.mjs` (“pack toggle and install: preview leaves config and files alone”); and the live check of `cairn guarantees`.

## Your team, as you approved it

`team-as-approved` · checked on this computer

What your tools read is what Cairn wrote when you last said yes. A file changed since then, by anyone or anything, is named.

**Why.** Agent files are instructions. In 2026 several attacks worked by rewriting them after the person had approved them.

**Not covered.** Cairn sees a change the next time it looks; it does not stand guard between two looks.

**Yours to adjust.** Your own edits are welcome: keep them in your personal pack and they survive every install, instead of being flagged here.

**Held by.** `test/guarantees.test.mjs` (“team-as-approved: a file rewritten after the install is named”); `test/agent-adapters.test.mjs` (“install preserves user content outside marked instructions”); and the live check of `cairn guarantees`.

## No trace in your work folders

`work-repos-clean` · checked on this computer

Cairn installs at user level. The folders you work in receive no Cairn file.

**Why.** A work repository belongs to a team or an employer. Your personal AI setup must not show up in their history.

**Not covered.** The check looks in the folders Cairn knows (your sessions and projects), at the places tools read. What an agent writes there during a session is that session's work, shown in Creations.

**Yours to adjust.** A session on a separate copy adds no branch to that repository. Once its work is brought back, git keeps a hidden reference there (refs/cairn/...) until you remove the copy: a push of all branches does not send it, only a full mirror would. Copies made by an older Cairn keep a branch, cairn/<id>, until you remove them.

**Held by.** `test/agent-adapters.test.mjs` (“install writes only under the selected user home”); `test/guarantees.test.mjs` (“work-repos-clean: a Cairn file left in a work folder is found”); and the live check of `cairn guarantees`.

## Private notes stay private

`red-stays-home` · checked on this computer

A note marked privacy: red never reaches an agent, an export or a share. A label Cairn cannot read counts as red.

**Why.** One wrong label must not be enough to hand a private note to a model. Doubt closes the door.

**Not covered.** An agent that you allowed to read the brain folder directly, outside Cairn, reads files as any program does.

**Yours to adjust.** You choose each note's label, and each brain's ceiling. Loosening is always your own edit of the note, never Cairn's guess.

**Held by.** `test/brain-labels.test.mjs` (“labels: every spelling of red reads red, unknown values fail closed”); `test/brain-labels.test.mjs` (“export and share gate: red in any spelling stays out”); and the live check of `cairn guarantees`.

## Secrets are masked

`secrets-masked` · checked on this computer

A key or a token found in a note is masked before any agent reads it, and stops a write, an export or a push.

**Why.** Keys pasted into notes are the first thing a leaked transcript gives away.

**Not covered.** The rules know the common key formats. A secret with no recognisable shape (a plain password in a sentence) is not found.

**Held by.** `test/brain-write-safety.test.mjs` (“MCP answers never carry a secret”); `test/secret-rules.test.mjs`; and the live check of `cairn guarantees`.

## Nothing to steal in agent files

`no-keys-in-agent-files` · checked on this computer

Cairn writes no key and no token into the files it installs for your tools, and tells you when another program left one in a tool's settings.

**Why.** Since late 2026, malware copies the whole settings folder of AI tools because keys sit there in plain text. A folder with no key in it is not worth stealing.

**Not covered.** Each tool keeps its own sign-in file; Cairn says where it is and does not open it.

**Yours to adjust.** A key found in a tool's own settings is that tool's file: move it to an environment variable or the system keychain, then change the key. Cairn reads the file to tell you, it never edits it.

**Held by.** `test/guarantees.test.mjs` (“no-keys-in-agent-files: a token in a tool”); `test/security-standards.test.mjs` (“SEC-06 child environments”); and the live check of `cairn guarantees`.

## Your notes are your files

`notes-are-files` · checked on this computer

Your brain is plain Markdown in a folder you own. Cairn keeps no copy you would need to get your notes back; its indexes can be deleted.

**Why.** Memory locked inside one vendor's product is lost the day you change tools.

**Held by.** `test/brain-index-freshness.test.mjs`; and the live check of `cairn guarantees`.

## You can leave

`leave-without-loss` · checked on this computer

cairn uninstall removes exactly what Cairn wrote and leaves your tools as they were. Your notes and packs stay yours.

**Why.** A tool you cannot leave is a tool you do not control.

**Held by.** `test/uninstall.test.mjs` (“uninstall after install leaves the fake home as it was before install”); and the live check of `cairn guarantees`.

## No third-party code at run time

`no-dependencies` · checked on this computer

Cairn runs on Node.js alone: no package is downloaded to run it.

**Why.** Each dependency is someone else's code running with your rights. The 2026 package worms spread through exactly that.

**Not covered.** Building the desktop app and the documentation site uses pinned build tools; they are not part of what runs on your computer.

**Held by.** `test/security-standards.test.mjs` (“SEC-38 zero runtime dependencies”); and the live check of `cairn guarantees`.

## Honest numbers

`units-never-mixed` · held by tests before every release

Each tool's usage stays in its own unit. A number says whether it is exact or estimated, and units are never added together.

**Why.** A single "cost" that mixes credits, tokens and guesses looks precise and means nothing.

**Held by.** `test/usage.test.mjs` (“report aggregation keeps native cost units separate”).

## Updates are your choice

`updates-your-choice` · held by tests before every release

A new version is proposed with its notes, never imposed. You can stay on the version you have.

**Why.** A forced update changes your tools on someone else's schedule.

**Not covered.** Security fixes go into the newest version only.

**Held by.** `test/desktop-app.test.mjs` (“updates are proposed, never imposed”).

## What you made keeps working

`formats-stay-readable` · held by tests before every release

Within one major version, your packs, brains and settings keep loading. A format Cairn does not know is left untouched, never rewritten.

**Why.** An update that silently converts your files makes going back impossible.

**Not covered.** The page "What Cairn 1.0 keeps stable" lists exactly what is covered, and the known gaps.

**Held by.** `test/json-schema-ids.test.mjs` (“json schema ids: each --json output in a fresh home is a JSON object with a schema string”); `test/compat-contract.test.mjs` (“config: a config written by a newer Cairn is read, kept on save”).

## Rules written for a model

`rules-for-models` · words only, no mechanism yet

The team's rules ask agents to leave work repositories unchanged and to keep project knowledge in the brain.

**Why.** These are instructions to a model. A model can ignore an instruction, so Cairn does not call this a guarantee.

**Not covered.** What holds instead: the approval level of each session decides what an agent may do without you, and the work-repos-clean check looks at the result.

**Yours to adjust.** The rules are text in packs: read them, change them in your personal pack.

## The list of outbound calls

Each time Cairn itself reaches another computer it adds one line to `~/.cairn/state/egress.jsonl`: the time, the way out (git, a direct request, the GitHub CLI), the verb and the host. Never a path, a whole address, a login or a branch. The file stays on your computer, only your user can read it, it keeps a recent window (about 512 kB) and it is not part of the support bundle. `cairn guarantees journal` shows it; `cairn guarantees journal off` stops it and `cairn guarantees journal clear` empties it.

What it does not see: the AI tools themselves (Claude Code, Copilot, Kiro, Codex) and what they start, the desktop app asking GitHub whether a new version exists, and a link you open in your browser.
