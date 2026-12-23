// Small glossary: the Cairn words a new user meets in the hub, each with a one-line definition.
// The Term component (components/term.mjs) shows the definition on hover and on keyboard focus.

export const GLOSSARY = {
  aiu: { term: 'AIU', text: 'AI units: the credits GitHub Copilot counts for each request. Cairn reads the exact number from your session files.' },
  credits: { term: 'Credits', text: 'What your AI work costs, in each tool’s own unit: AIU for Copilot, Kiro credits for Kiro, tokens for Claude Code, all read exactly from the tools’ own records. They are never added together.' },
  checks: { term: 'Behaviour checks', text: 'Twelve rules of good teamwork (for example “stop means stop”). Cairn replays your recorded sessions against them on this laptop; no model is called and it costs nothing.' },
  replay: { term: 'Replay', text: 'Reading your recorded sessions again to test the behaviour checks. Local, free, nothing is sent anywhere.' },
  g1: { term: 'Cost goal (G1)', text: 'Sessions of the same size should cost at least 30% less than in the weeks before Cairn, tool by tool. Alert only: missing it never blocks anything.' },
  g2: { term: 'Quality goal (G2)', text: 'The behaviour checks must pass at least as often as before Cairn.' },
  cron: { term: 'Cron', text: 'A short way to write when something repeats, in five parts: minute, hour, day of month, month, day of week. “30 8 * * 1-5” is 08:30 from Monday to Friday, in the time of this computer.' },
  ledger: { term: 'Usage records', text: 'The ledger: one line per model call (tool, model, tokens, credits), collected from your session files. Never message text.' },
  lint: { term: 'Note checks', text: 'Lint: Cairn checks each brain note for a type, a summary and valid fields. Errors stop a note from being found; warnings are tidy-ups.' },
  drift: { term: 'Changed files', text: 'Drift: installed files that were edited or removed by hand since Cairn wrote them. Repair puts Cairn’s copy back and keeps yours in a backup.' },
  raw: { term: 'Working notes', text: 'The raw layer: drafts and scratch files inside tickets and workstreams. They stay in the vault but are left out of search on purpose.' },
  apply: { term: 'Apply to your tools', text: 'Render and install: Cairn writes its agents, skills and rules into the folders Copilot, VS Code and Kiro read. You see every file first and a backup is kept.' },
  dispatch: { term: 'Hand-off', text: 'A dispatch: one task the coordinator hands to a specialist (planner, developer, qa…).' },
  tier: { term: 'Tier', text: 'How much reasoning a role asks for: light, standard or deep. Your tool picks the actual model.' },
  quota: { term: 'Quota', text: 'The credits your plan allows in one monthly cycle, and when it resets. Kiro reports its own; for Copilot you enter it, or let Cairn read it from GitHub with your permission.' },
  audit: { term: 'Audit', text: 'A local scan for heavy, unused or duplicated parts of your install and for sessions missing from the usage records. Reads names and counts only.' },
  brain: { term: 'Brain', text: 'A folder of Markdown notes (an Obsidian vault) that agents read and write: decisions, gotchas, procedures. You can have several: your main vault, a life brain, a team brain.' },
  card: { term: 'Card', text: 'What a brain is about, in a few lines: its scope, topics and the words that point to it. Cairn reads cards, without a model, to pick which brain answers a question.' },
  zone: { term: 'Zone', text: 'A top folder of a brain with a purpose (Health, Finance, Projects…) and a default privacy for the notes written there.' },
  privacy: { term: 'Privacy', text: 'Each note is green (shareable), orange (personal, stays with you) or red (sensitive). A brain’s ceiling is the most private note it may hold; a red brain opens only when you name it.' },
  policy: { term: 'Opening policy', text: 'When Cairn opens a brain for an agent: automatically when a question fits its card, only after you confirm, or only when you name it.' },
  'workspace-level': { term: 'Approvals', text: 'How much the agent may do without asking you. Controlled: every action that needs approval comes to you. Accept edits: file edits inside the session folder go ahead. Assisted: low-risk work goes ahead, the rest asks you. Full trust: everything goes ahead for 1 hour. Plan only: it reads and plans, edits and commands are refused. Your own rules (ask me, never) hold at every level.' },
  workspace: { term: 'Workspace', text: 'Sessions of your AI tools started from Cairn: the tool’s own command-line agent runs on this computer, Cairn shows each step and asks you before approvals. Optional; the tools work on their own as before.' },
  backup: { term: 'Backup', text: 'A brain kept in git is safe once pushed to its remote. Cairn shows what is not saved yet and pushes on request, after checking for secrets and red notes.' },
};

export const glossary = (id) => GLOSSARY[id] || null;
