// What Cairn promises, as data. One entry per promise:
//
//   id        a stable word id (kept for the whole major: scripts and the hub read it)
//   title     three or four plain words
//   promise   the promise, in one sentence a person can hold Cairn to
//   why       why the promise exists: the real problem it answers
//   basis     how it is held:
//               'checked-here'  a check runs on this computer each time (`cairn guarantees`)
//               'tests'         nothing to look at on a computer: tests that run before every release hold it
//               'declared'      words only. No mechanism holds it yet, and Cairn says so
//   adjust    what the person may loosen or tighten, and how; null when there is nothing to adjust
//   limits    what the promise does not cover (never promise more than is checked)
//   said      where the documentation makes the promise: { file, text }, text being words found there
//   proof     the tests that hold it: { file, test }, test being words of the test's name
//   check     the id of the live check in probes.mjs, or null
//
// test/guarantees.test.mjs keeps this list honest: every `said` text is still in its file, every `proof`
// test still exists, every 'checked-here' entry has a check and every check has an entry, a 'declared'
// entry names no proof, and docs/GUARANTEES.md is this list, rendered. A promise cannot be added to the
// front page without an entry here, and an entry cannot claim a mechanism it does not have.

export const GUARANTEES_SCHEMA = 'cairn.guarantees/1';
export const BASES = Object.freeze(['checked-here', 'tests', 'declared']);
export const STATUSES = Object.freeze(['held', 'attention', 'broken', 'proven', 'declared', 'unchecked']);

export const GUARANTEES = Object.freeze([
  {
    id: 'local-only',
    title: 'Runs on your computer',
    promise: 'Cairn runs on your computer. Its server answers this computer only, never the network.',
    why: 'An assistant that holds your notes and steers your tools must not be reachable by another machine or another web page.',
    basis: 'checked-here',
    adjust: null,
    limits: 'Another program running under your own account on this computer is outside what Cairn can stop.',
    said: [{ file: 'README.md', text: 'Everything runs on your computer' }, { file: 'SECURITY.md', text: 'is an HTTP server bound to `127.0.0.1` only' }],
    proof: [{ file: 'test/hub.test.mjs', test: 'hub binds 127.0.0.1 only and refuses any other host' }, { file: 'test/security-standards.test.mjs', test: 'SEC-13 loopback only' }],
    check: 'local-only',
  },
  {
    id: 'online-on-your-action',
    title: 'Online only when you say',
    promise: 'Cairn sends no telemetry. It goes online only for what you start or turn on, and it keeps a list of every time it did.',
    why: 'Most AI tools report home by default and you find out from a blog post. Here the list of outbound calls is closed, and you can read what left.',
    basis: 'checked-here',
    adjust: 'Each background job that goes online is off until you turn it on (Scheduled). The list itself can be turned off or emptied: cairn guarantees journal off, cairn guarantees journal clear.',
    limits: 'The list covers Cairn itself. The AI tools (Claude Code, Copilot, Kiro, Codex) go online as they always do, and the desktop app asks GitHub whether a new version exists.',
    said: [{ file: 'SECURITY.md', text: 'It runs on your computer and sends no telemetry.' }, { file: 'SECURITY.md', text: 'Nothing else goes online.' }, { file: 'README.md', text: 'It goes online only for what you start or turn on' }],
    proof: [{ file: 'test/guarantees-egress.test.mjs', test: 'egress map: every file that can reach the network is on the closed list' }, { file: 'test/guarantees-egress.test.mjs', test: 'egress journal: the git runner writes one line per network command' }, { file: 'test/hub.test.mjs', test: 'no outbound network' }],
    check: 'online-on-your-action',
  },
  {
    id: 'no-model-without-you',
    title: 'No model call behind your back',
    promise: 'Cairn itself never calls a model. An AI tool starts only when you start a session, run a live check, or schedule a task yourself.',
    why: 'Credits are money. Measuring, checking and opening the app must cost nothing, and nothing may spend for you unseen.',
    basis: 'checked-here',
    adjust: 'Scheduled AI tasks are yours to add, pause or remove (Scheduled); the number of runs a day has a ceiling you set.',
    limits: 'What an AI tool spends once you started it is that tool\'s own accounting; Usage shows it afterwards.',
    said: [{ file: 'README.md', text: 'without calling a model' }, { file: 'PRODUCT.md', text: 'Opening the hub costs no credits and sends nothing anywhere.' }],
    proof: [{ file: 'test/guarantees-egress.test.mjs', test: 'AI tools are started from a closed list of files' }],
    check: 'no-model-without-you',
  },
  {
    id: 'preview-and-undo',
    title: 'Preview first, undo after',
    promise: 'Every change to your files shows a preview first. Every file an install touches is backed up, and cairn rollback puts back the exact bytes.',
    why: 'A tool that edits your setup in place, with no way back, makes every update a risk.',
    basis: 'checked-here',
    adjust: null,
    limits: 'Backups cover what Cairn installs into your tools. Your brain is your own git repository: its history is its undo.',
    said: [{ file: 'README.md', text: 'every change can be undone' }, { file: 'README.md', text: 'Every change to your files shows a preview first.' }, { file: 'SECURITY.md', text: 'backs up before every apply, and `cairn rollback` restores it' }],
    proof: [{ file: 'test/install.test.mjs', test: 'install apply is idempotent and rollback restores exact bytes' }, { file: 'test/hub.test.mjs', test: 'pack toggle and install: preview leaves config and files alone' }],
    check: 'preview-and-undo',
  },
  {
    id: 'team-as-approved',
    title: 'Your team, as you approved it',
    promise: 'What your tools read is what Cairn wrote when you last said yes. A file changed since then, by anyone or anything, is named.',
    why: 'Agent files are instructions. In 2026 several attacks worked by rewriting them after the person had approved them.',
    basis: 'checked-here',
    adjust: 'Your own edits are welcome: keep them in your personal pack and they survive every install, instead of being flagged here.',
    limits: 'Cairn sees a change the next time it looks; it does not stand guard between two looks.',
    said: [{ file: 'README.md', text: 'nothing changes until you accept' }],
    proof: [{ file: 'test/guarantees.test.mjs', test: 'team-as-approved: a file rewritten after the install is named' }, { file: 'test/agent-adapters.test.mjs', test: 'install preserves user content outside marked instructions' }],
    check: 'team-as-approved',
  },
  {
    id: 'work-repos-clean',
    title: 'No trace in your work folders',
    promise: 'Cairn installs at user level. The folders you work in receive no Cairn file.',
    why: 'A work repository belongs to a team or an employer. Your personal AI setup must not show up in their history.',
    basis: 'checked-here',
    adjust: 'A session on a separate copy adds no branch to that repository. Once its work is brought back, git keeps a hidden reference there (refs/cairn/...) until you remove the copy: a push of all branches does not send it, only a full mirror would. Copies made by an older Cairn keep a branch, cairn/<id>, until you remove them.',
    limits: 'The check looks in the folders Cairn knows (your sessions and projects), at the places tools read. What an agent writes there during a session is that session\'s work, shown in Creations.',
    said: [{ file: 'README.md', text: 'Your work repositories stay free of Cairn files.' }],
    proof: [{ file: 'test/agent-adapters.test.mjs', test: 'install writes only under the selected user home' }, { file: 'test/guarantees.test.mjs', test: 'work-repos-clean: a Cairn file left in a work folder is found' }],
    check: 'work-repos-clean',
  },
  {
    id: 'red-stays-home',
    title: 'Private notes stay private',
    promise: 'A note marked privacy: red never reaches an agent, an export or a share. A label Cairn cannot read counts as red.',
    why: 'One wrong label must not be enough to hand a private note to a model. Doubt closes the door.',
    basis: 'checked-here',
    adjust: 'You choose each note\'s label, and each brain\'s ceiling. Loosening is always your own edit of the note, never Cairn\'s guess.',
    limits: 'An agent that you allowed to read the brain folder directly, outside Cairn, reads files as any program does.',
    said: [{ file: 'SECURITY.md', text: 'notes marked `privacy: red` never leave the vault through MCP, export or share' }, { file: 'README.md', text: 'with privacy that fails closed' }],
    proof: [{ file: 'test/brain-labels.test.mjs', test: 'labels: every spelling of red reads red, unknown values fail closed' }, { file: 'test/brain-labels.test.mjs', test: 'export and share gate: red in any spelling stays out' }],
    check: 'red-stays-home',
  },
  {
    id: 'secrets-masked',
    title: 'Secrets are masked',
    promise: 'A key or a token found in a note is masked before any agent reads it, and stops a write, an export or a push.',
    why: 'Keys pasted into notes are the first thing a leaked transcript gives away.',
    basis: 'checked-here',
    adjust: null,
    limits: 'The rules know the common key formats. A secret with no recognisable shape (a plain password in a sentence) is not found.',
    said: [{ file: 'SECURITY.md', text: 'finds secrets everywhere Cairn looks' }],
    proof: [{ file: 'test/brain-write-safety.test.mjs', test: 'MCP answers never carry a secret' }, { file: 'test/secret-rules.test.mjs', test: '' }],
    check: 'secrets-masked',
  },
  {
    id: 'no-keys-in-agent-files',
    title: 'Nothing to steal in agent files',
    promise: 'Cairn writes no key and no token into the files it installs for your tools, and tells you when another program left one in a tool\'s settings.',
    why: 'Since late 2026, malware copies the whole settings folder of AI tools because keys sit there in plain text. A folder with no key in it is not worth stealing.',
    basis: 'checked-here',
    adjust: 'A key found in a tool\'s own settings is that tool\'s file: move it to an environment variable or the system keychain, then change the key. Cairn reads the file to tell you, it never edits it.',
    limits: 'Each tool keeps its own sign-in file; Cairn says where it is and does not open it.',
    said: [{ file: 'SECURITY.md', text: 'Cairn holds no GitHub account, OAuth app or token.' }],
    proof: [{ file: 'test/guarantees.test.mjs', test: 'no-keys-in-agent-files: a token in a tool' }, { file: 'test/security-standards.test.mjs', test: 'SEC-06 child environments' }],
    check: 'no-keys-in-agent-files',
  },
  {
    id: 'notes-are-files',
    title: 'Your notes are your files',
    promise: 'Your brain is plain Markdown in a folder you own. Cairn keeps no copy you would need to get your notes back; its indexes can be deleted.',
    why: 'Memory locked inside one vendor\'s product is lost the day you change tools.',
    basis: 'checked-here',
    adjust: null,
    limits: null,
    said: [{ file: 'README.md', text: 'a plain Markdown brain in a folder you own' }],
    proof: [{ file: 'test/brain-index-freshness.test.mjs', test: '' }],
    check: 'notes-are-files',
  },
  {
    id: 'leave-without-loss',
    title: 'You can leave',
    promise: 'cairn uninstall removes exactly what Cairn wrote and leaves your tools as they were. Your notes and packs stay yours.',
    why: 'A tool you cannot leave is a tool you do not control.',
    basis: 'checked-here',
    adjust: null,
    limits: null,
    said: [{ file: 'SECURITY.md', text: 'Cairn never overwrites a file it does not own without `--force`' }],
    proof: [{ file: 'test/uninstall.test.mjs', test: 'uninstall after install leaves the fake home as it was before install' }],
    check: 'leave-without-loss',
  },
  {
    id: 'learning-asks-first',
    title: 'Nothing learned without your yes',
    promise: 'What Cairn finds in your sessions waits for your answer on this computer. It becomes a note only when you say yes, and no AI tool can answer in your place.',
    why: 'A memory that fills itself can be filled by anything a session read. Whatever enters a brain is read again by every tool, so a person decides.',
    basis: 'checked-here',
    adjust: 'Learning is off until you turn on Learn from my sessions (Control, Learning). Turn it off and no session is read any more; what waits stays until you answer or empty it.',
    limits: 'A tool you start outside Cairn with a free shell can write any file of yours, this list included. Cairn asks you before a session it started changes the list; it does not promise that no tool can read it.',
    said: [{ file: 'docs/USER-GUIDE.md', text: 'No Cairn command and no MCP tool can read this list or answer in your place' }, { file: 'SECURITY.md', text: 'no command and no MCP tool can read or answer them' }],
    proof: [
      { file: 'test/learn.test.mjs', test: 'learn: off by default, and nothing is read while it is off' },
      { file: 'test/learn.test.mjs', test: 'an agent cannot reach the queue: no MCP tool or command, and writing there is always asked' },
      { file: 'test/guarantees-features.test.mjs', test: 'learning-asks-first: off reads nothing; on says what waits and what was kept' },
    ],
    check: 'learning-asks-first',
  },
  {
    id: 'reminders-as-agreed',
    title: 'Reminders, as you agreed',
    promise: 'A note comes back at the start of your sessions only from your own brain, not shared, and only with the text you agreed to on this computer. A note changed since waits for your yes.',
    why: 'What a tool reads before your first word steers the whole session. A note rewritten by an agent, a sync or another person must not get there by itself.',
    basis: 'checked-here',
    adjust: 'Control, Learning, Comes back in every session: one switch per note stops it or agrees to it again. At most 12 come back.',
    limits: 'Cairn compares the title, the summary and the project of the note with what you agreed to. The rest of the note is not sent at the start of a session.',
    said: [{ file: 'docs/USER-GUIDE.md', text: 'only with the text you agreed to on this computer' }, { file: 'SECURITY.md', text: 'only from your own unshared brain and with the text you agreed to on this computer' }],
    proof: [
      { file: 'test/learn.test.mjs', test: 'reminders: agreed here, unchanged, not private, not shared, in the right folder; nothing else comes back' },
      { file: 'test/guarantees-features.test.mjs', test: 'reminders-as-agreed: what comes back is what you agreed to here' },
    ],
    check: 'reminders-as-agreed',
  },
  {
    id: 'done-is-checked',
    title: 'Done is checked, not believed',
    promise: 'When an agent says the tests pass, the Workspace answers Proved only if the session shows the check ran, ended well and nothing changed after it. Fixed rules decide, never a model, and every doubt is said Not verified.',
    why: 'An agent ends a turn with "done, all tests pass" whether or not it is true. A false Proved would be worse than no answer.',
    basis: 'checked-here',
    adjust: null,
    limits: 'Cairn reads what the tool reported about each command and runs nothing itself. Proved means the check ran and ended well after the last change, not that the work is what you asked for. A session in your own terminal, outside the Workspace, is not seen.',
    said: [{ file: 'docs/USER-GUIDE.md', text: 'Cairn runs nothing for it, and answers *not verified* whenever it cannot tell' }],
    proof: [
      { file: 'test/workspace-proof.test.mjs', test: 'proof: no verdict is ever "proved" without a passed check that nothing followed' },
      { file: 'test/workspace-proof.test.mjs', test: 'proof: the last run failed and nothing came after: contradicted' },
      { file: 'test/guarantees-features.test.mjs', test: 'done-is-checked: the rules of this installation give the expected verdict for each made-up session' },
    ],
    check: 'done-is-checked',
  },
  {
    id: 'tools-told-apart',
    title: 'What each tool really applies',
    promise: 'For each AI tool, Cairn tells apart what the tool applies by itself, what is only asked of the model, and what is missing. A check with the real tool replaces the documentation, and is said out of date when the tool changes.',
    why: 'The same team in every tool is only true where the tool applies a rule itself. A rule that is only asked of a model can be ignored, and an update can break one without a word.',
    basis: 'checked-here',
    adjust: 'cairn portability check starts your real tools once, on a stand-in model, free: run it after a tool update. Nothing starts unless you type it.',
    limits: 'Kiro and VS Code cannot be checked with the real tool: their lines come from their documentation, and Cairn says so. The check sees one run of each tool, not every setting you may have.',
    said: [{ file: 'docs/USER-GUIDE.md', text: 'The same team in every tool is only true when the tool applies a rule itself.' }, { file: 'docs/USER-GUIDE.md', text: 'Each answer comes from the tool\'s documentation until you check it.' }],
    proof: [
      { file: 'test/portability.test.mjs', test: 'every promise says something about every tool Cairn installs in' },
      { file: 'test/portability.test.mjs', test: 'report: a check replaces a claim, an update makes it old, and less than documented is named' },
      { file: 'test/guarantees-features.test.mjs', test: 'tools-told-apart: each tool found is counted from its documentation until it is checked' },
    ],
    check: 'tools-told-apart',
  },
  {
    id: 'no-dependencies',
    title: 'No third-party code at run time',
    promise: 'Cairn runs on Node.js alone: no package is downloaded to run it.',
    why: 'Each dependency is someone else\'s code running with your rights. The 2026 package worms spread through exactly that.',
    basis: 'checked-here',
    adjust: null,
    limits: 'Building the desktop app and the documentation site uses pinned build tools; they are not part of what runs on your computer.',
    said: [{ file: 'SECURITY.md', text: 'Cairn has no runtime npm dependencies.' }],
    proof: [{ file: 'test/security-standards.test.mjs', test: 'SEC-38 zero runtime dependencies' }],
    check: 'no-dependencies',
  },
  {
    id: 'units-never-mixed',
    title: 'Honest numbers',
    promise: 'Each tool\'s usage stays in its own unit. A number says whether it is exact or estimated, and units are never added together.',
    why: 'A single "cost" that mixes credits, tokens and guesses looks precise and means nothing.',
    basis: 'tests',
    adjust: null,
    limits: null,
    said: [{ file: 'README.md', text: 'never added together' }, { file: 'PRODUCT.md', text: 'Units are never mixed or converted.' }],
    proof: [{ file: 'test/usage.test.mjs', test: 'report aggregation keeps native cost units separate' }],
    check: null,
  },
  {
    id: 'updates-your-choice',
    title: 'Updates are your choice',
    promise: 'A new version is proposed with its notes, never imposed. You can stay on the version you have.',
    why: 'A forced update changes your tools on someone else\'s schedule.',
    basis: 'tests',
    adjust: null,
    limits: 'Security fixes go into the newest version only.',
    said: [{ file: 'README.md', text: 'you choose whether and when to install it' }],
    proof: [{ file: 'test/desktop-app.test.mjs', test: 'updates are proposed, never imposed' }],
    check: null,
  },
  {
    id: 'formats-stay-readable',
    title: 'What you made keeps working',
    promise: 'Within one major version, your packs, brains and settings keep loading. A format Cairn does not know is left untouched, never rewritten.',
    why: 'An update that silently converts your files makes going back impossible.',
    basis: 'tests',
    adjust: null,
    limits: 'The page "What Cairn 1.0 keeps stable" lists exactly what is covered, and the known gaps.',
    said: [{ file: 'docs/STABILITY.md', text: 'never removes or renames anything listed here' }],
    proof: [{ file: 'test/json-schema-ids.test.mjs', test: 'json schema ids: each --json output in a fresh home is a JSON object with a schema string' }, { file: 'test/compat-contract.test.mjs', test: 'config: a config written by a newer Cairn is read, kept on save' }],
    check: null,
  },
  {
    id: 'rules-for-models',
    title: 'Rules written for a model',
    promise: 'The team\'s rules ask agents to leave work repositories unchanged and to keep project knowledge in the brain.',
    why: 'These are instructions to a model. A model can ignore an instruction, so Cairn does not call this a guarantee.',
    basis: 'declared',
    adjust: 'The rules are text in packs: read them, change them in your personal pack.',
    limits: 'What holds instead: the approval level of each session decides what an agent may do without you, and the work-repos-clean check looks at the result.',
    said: [{ file: 'packs/core/instructions.md', text: 'never create Cairn sidecars in a work repository' }],
    proof: [],
    check: null,
  },
]);

export const guaranteeById = (id) => GUARANTEES.find((entry) => entry.id === id) ?? null;

// ---- the closed lists the tests hold ----

/**
 * Every source file that may reach another computer, and why. test/guarantees-egress.test.mjs fails when
 * a file that imports a network module, calls fetch, or runs a git network verb or `gh` is not here: a new
 * way out is a decision, written down, not an accident (SEC-17).
 * `journal` says how the call reaches the egress journal: 'git' (through the one git runner), 'direct'
 * (the file calls noteEgress itself), 'loopback' (talks to this computer only, nothing to write).
 */
export const EGRESS_MAP = Object.freeze({
  'core/security/git.mjs': { journal: 'git', why: 'The one git runner: every clone, fetch, pull, push and ls-remote Cairn makes goes through here.' },
  'core/usage/github-quota.mjs': { journal: 'direct', why: 'Reads your Copilot quota from api.github.com, once you allowed it.' },
  'core/github/gh.mjs': { journal: 'direct', why: 'Asks the GitHub CLI already signed in here to make a private repository for a brain backup, after a preview.' },
  'core/hub/server.mjs': { journal: 'loopback', why: 'The hub itself: listens on 127.0.0.1.' },
  'core/service/client.mjs': { journal: 'loopback', why: 'Talks to the hub on 127.0.0.1.' },
  'cli/commands/demo.mjs': { journal: 'loopback', why: 'Looks for a free port on 127.0.0.1 for the demo.' },
  'core/workspace/pages.mjs': { journal: 'loopback', why: 'Checks an address a person typed is not a private network address; opens no connection.' },
  'core/portability/fake-model.mjs': { journal: 'loopback', why: 'Plays the model on 127.0.0.1 during `cairn portability check`, which a person types.' },
});

/** The background jobs: which go online (each is off until the person turns it on). A new job must be classified. */
export const JOBS_ONLINE = Object.freeze({
  'brains-pull': true, 'brains-share': true, 'packs-update': true, 'packs-apply': true, 'update-check': true, 'update-apply': true,
  'backup-watch': true, 'backup-run': true,
  'brains-index': false, 'usage-collect': false, 'architecture-check': false, 'brain-digest-weekly': false, audit: false,
  // Reads the session files the AI tools keep on this computer and writes ~/.cairn/learn/lessons.json.
  'learn-sessions': false,
});

/**
 * Every source file that may start another program, and what it starts. Only the files marked 'ai-tool'
 * can start an AI tool in a way that calls a model; each does so on a person's action (a session, a
 * scheduled task they made, a live check they asked for with --live or --yes). The test fails when a file
 * that imports node:child_process is not here.
 *   ai-tool   starts an AI tool that may call a model
 *   probe     asks a program for its version, its sign-in state or its path; calls no model
 *   git, gh   the one git runner; the GitHub CLI
 *   cairn     Cairn's own commands, the hub or Node's test runner
 *   system    the system's own programs (browser, file opener, sign-in start-up entries, the list of processes)
 */
export const PROGRAM_MAP = Object.freeze({
  'core/workspace/launch.mjs': 'ai-tool',
  'core/verify/live.mjs': 'ai-tool',
  'core/eval/check.mjs': 'ai-tool',
  'cli/commands/workspace.mjs': 'probe',
  'core/workspace/tools.mjs': 'probe',
  'core/tools/presence.mjs': 'probe',
  'core/engines/detect.mjs': 'probe',
  'core/security/git.mjs': 'git',
  'core/github/gh.mjs': 'gh',
  'core/usage/github-quota.mjs': 'gh',
  'core/doctor-fix.mjs': 'cairn',
  'core/install/update.mjs': 'cairn',
  'core/service/client.mjs': 'cairn',
  'core/service/supervisor.mjs': 'cairn',
  'core/eval/gen/judge.mjs': 'cairn',
  'core/eval/oracle.mjs': 'cairn',
  'cli/commands/hub.mjs': 'system',
  'core/service/app-window.mjs': 'system',
  'core/service/autostart.mjs': 'system',
  'core/support/open.mjs': 'system',
  'core/workspace/machine.mjs': 'system',
});
