// What a person can create with `cairn new` and the hub's Team › Create, and the words that explain
// each choice. One table for the CLI wizard, the hub form and the docs, so they never disagree.
// The limits come from the checks themselves (core/lint/definitions.mjs, core/check/budget.mjs,
// core/agents/modes.mjs): this file only explains them.
import { CAPABILITIES, ALL_TOOLS } from '../../adapters/capabilities.mjs';
import { BUDGETS } from '../check/budget.mjs';
import { TIERS } from '../config/models.mjs';
import { MAX_DESCRIPTION_CHARS, MAX_ROSTER_WORDS, MAX_SKILL_DESCRIPTION_CHARS } from '../lint/definitions.mjs';
import { MAX_MODES_PER_PACK, MAX_RULES_PER_MODE } from '../agents/modes.mjs';
import { DATA_INFO, NEED_WORDS } from './pack-card.mjs';
import { DATA_LEVELS } from '../pack-source/card.mjs';
import { shippedTemplateIds } from '../brain/templates/registry.mjs';

export const AUTHOR_SCHEMA = 'cairn.author/1';
export const CREATE_KINDS = Object.freeze(['skill', 'agent', 'mode', 'rule', 'brain-template', 'pack']);
// A rule is one line of the always-loaded instructions: Cairn convention, at most this many words.
export const MAX_RULE_WORDS = 40;
// A mode's route and each of its rules are one line in the coordinator, loaded on every turn.
export const MAX_MODE_LINE_WORDS = 30;

/** What each kind is, when it costs context, and where it can live. */
export const KIND_INFO = Object.freeze({
  skill: Object.freeze({
    label: 'Skill',
    what: 'A procedure an agent loads only when a task needs it: steps, checks, what "done" means.',
    pick: 'You repeat the same steps often (a release checklist, a review routine, a report format).',
    cost: 'Its name and description are listed every turn; the body loads only when it is used.',
    targets: Object.freeze(['personal', 'pack']),
  }),
  agent: Object.freeze({
    label: 'Agent',
    what: 'A specialist with its own context, tools and tier. The coordinator hands it work from its roster line.',
    pick: 'A kind of work needs its own focus, tools or model (a security reviewer, a data analyst).',
    cost: 'Its roster line is loaded every turn in the coordinator; its contract loads only when it is dispatched.',
    targets: Object.freeze(['pack']),
  }),
  mode: Object.freeze({
    label: 'Mode',
    what: 'A kind of request and the route the coordinator takes for it (who works, in which order).',
    pick: 'Requests of one kind should always go the same way (triage, then fix, then review).',
    cost: 'Its route and rules are loaded every turn in the coordinator.',
    targets: Object.freeze(['pack']),
  }),
  rule: Object.freeze({
    label: 'Rule',
    what: 'One line every session follows, in every tool.',
    pick: 'Something must always hold (a language, a naming rule, a thing never to do).',
    cost: 'Loaded on every turn: keep it to one short line.',
    targets: Object.freeze(['personal', 'pack']),
  }),
  'brain-template': Object.freeze({
    label: 'Brain template',
    what: 'The shape of a new brain: its zones (top folders), what each one holds, and the words that send questions there.',
    pick: 'People in your team or field start brains of the same shape (a client, a product, household finances).',
    cost: 'Nothing per turn: it is used only when someone creates a brain from it.',
    targets: Object.freeze(['pack']),
  }),
  pack: Object.freeze({
    label: 'Pack',
    what: 'A bundle of agents, skills, modes, rules and brain templates you can share, version and add to another Cairn.',
    pick: 'You want to keep your creations together, share them with a team, or put them in a repository.',
    cost: 'Nothing by itself: only what it contributes.',
    targets: Object.freeze(['workshop', 'folder']),
  }),
});

/** Where a creation goes. */
export const TARGET_INFO = Object.freeze({
  personal: 'Just for me: your personal pack in your Cairn home. Skills and rules only; nothing to share.',
  pack: 'In one of my packs: a pack in your Cairn workshop, checked and added to Cairn when you save. Agents and modes live in a pack.',
  workshop: 'In your Cairn workshop (<Cairn home>/workshop/<id>), ready to fill with `cairn new` and to push to a repository.',
  folder: 'In a folder you choose (a repository checkout, for example).',
});

/** What each capability in an agent's `tools` lets it do, in plain words (adapters/capabilities.mjs). */
export const CAPABILITY_INFO = Object.freeze({
  read: 'Read files.',
  search: 'Search files and the code base.',
  edit: 'Change files.',
  run: 'Run shell commands (tests, builds). It can also change files through them.',
  execute: 'Same as run.',
  cairn: 'Run the cairn command and use the brain tools, nothing else in the shell.',
  dispatch: 'Start other agents. Only the coordinator does this; a specialist never gets it.',
  'edit-brain': 'Write notes in the brain.',
  'edit-docs': 'Change documentation files.',
  web: 'Fetch web pages.',
  todo: 'Keep a task list.',
  [ALL_TOOLS]: 'Every tool and every MCP server, unrestricted. Use only on purpose.',
});
// The capabilities offered in forms, in the order a person thinks about them. `execute` (an alias of
// run) and `dispatch` (coordinator only) are not offered; a definition that has them still checks.
export const OFFERED_CAPABILITIES = Object.freeze(['read', 'search', 'edit', 'run', 'web', 'todo', 'edit-docs', 'edit-brain', 'cairn']);
if (OFFERED_CAPABILITIES.some((tool) => !CAPABILITIES.includes(tool))) throw new Error('author/model: an offered capability is unknown to the adapters');

export const TIER_INFO = Object.freeze({
  light: 'Quick, mechanical work (formatting, commits, lookups). Cheapest.',
  standard: 'Most work: write code, review, research.',
  deep: 'Hard reasoning (planning, architecture, tricky bugs). Costs the most.',
});
if (TIERS.some((tier) => !TIER_INFO[tier])) throw new Error('author/model: a tier has no explanation');

/**
 * The fields of each kind, in the order they are asked. `type`: text (one line), long (several lines),
 * list (one item per line), choice, choices (several), boolean. `advanced` fields replace the guided
 * ones when filled (a full contract or body, for people who already have one).
 */
export const FIELDS = Object.freeze({
  skill: Object.freeze([
    { id: 'name', type: 'text', required: true, label: 'Name', help: 'kebab-case (lowercase words joined by "-"). It is also how you call the skill.', example: 'release-notes' },
    { id: 'description', type: 'long', required: true, label: 'What it does and when to use it', help: `A model picks a skill from this text alone. Say what it does, then "Use when ...". At most ${MAX_SKILL_DESCRIPTION_CHARS} characters; two or three sentences are best.`, example: 'Write release notes from the merged pull requests since the last tag. Use when the user prepares a release or asks what changed.' },
    { id: 'userOnly', type: 'boolean', label: 'Only when I call it', help: 'The model never loads it by itself: you call it by name (for example /release-notes). It then costs nothing per turn.' },
    { id: 'steps', type: 'list', required: true, label: 'Steps', help: 'The procedure, one step per line, in the order the work happens. Name the commands and files to use.', example: 'List the pull requests merged since the last tag.\nGroup them by Added, Changed and Fixed.\nWrite one line per change, in the user\'s words, not the commit title.' },
    { id: 'done', type: 'list', label: 'Done when', help: 'How someone who did not do the work can check it is finished, one check per line.', example: 'Every merged pull request is listed once.' },
    { id: 'body', type: 'long', advanced: true, label: 'Full body (Markdown)', help: 'Replaces Steps and Done when: the whole SKILL.md body as you want it.' },
  ]),
  agent: Object.freeze([
    { id: 'name', type: 'text', required: true, label: 'Name', help: 'kebab-case role name (lowercase words joined by "-").', example: 'security-reviewer' },
    { id: 'description', type: 'long', required: true, label: 'What it does and when to use it', help: `Your tools show this when they list agents. Say what it does, then "Use when ...". At most ${MAX_DESCRIPTION_CHARS} characters.`, example: 'Review a change for security problems (injection, secrets, unsafe paths) without editing it. Use when a change touches input handling, authentication or files.' },
    { id: 'roster', type: 'text', required: true, label: 'Roster line', help: `The one line the coordinator reads on every turn to decide to hand it work. What it does, then "Use when ...". At most ${MAX_ROSTER_WORDS} words.`, example: 'security review, no edits. Use when a change touches input, authentication or files.' },
    { id: 'tier', type: 'choice', required: true, label: 'Tier', options: TIERS, help: 'How much reasoning the role needs. Your tool picks the actual model for each tier.', explain: TIER_INFO },
    { id: 'tools', type: 'choices', required: true, label: 'May use', options: OFFERED_CAPABILITIES, help: 'Give the fewest tools the work needs. A reviewer reads and searches; only a role that changes files gets edit.', explain: CAPABILITY_INFO },
    { id: 'purpose', type: 'long', required: true, label: 'Its job, in one or two sentences', help: 'The first lines of its contract: who it is and what it never does.', example: 'You review changes for security problems. You never edit files.' },
    { id: 'workflow', type: 'list', required: true, label: 'Workflow', help: 'What it does, one step per line, in order.', example: 'Read the change and the files it touches.\nCheck input handling, secrets, paths and permissions.\nRank each finding by severity with file and line.' },
    { id: 'rules', type: 'list', label: 'Rules', help: 'What it must always or never do, one per line.', example: 'Never edit files.\nNo finding without a file and line.' },
    { id: 'output', type: 'list', required: true, label: 'What it returns', help: 'What the coordinator gets back, one item per line.', example: 'Findings ranked by severity, each with file, line and fix.\nVERDICT: SAFE or VERDICT: CHANGES NEEDED.' },
    { id: 'contract', type: 'long', advanced: true, label: 'Full contract (Markdown)', help: 'Replaces Its job, Workflow, Rules and What it returns: the whole contract as you want it.' },
  ]),
  mode: Object.freeze([
    { id: 'name', type: 'text', required: true, label: 'Name', help: 'UPPER_SNAKE, 3 to 24 characters, starting with a letter.', example: 'SECURITY_REVIEW' },
    { id: 'route', type: 'text', required: true, label: 'Route', help: `Who handles this kind of request, in which order. One line, at most ${MAX_MODE_LINE_WORDS} words.`, example: 'security-reviewer first, then developer for the fixes, then qa.' },
    { id: 'rules', type: 'list', label: 'Rules', help: `Up to ${MAX_RULES_PER_MODE} short lines the coordinator follows in this mode.`, example: 'Never merge with an open high-severity finding.' },
  ]),
  rule: Object.freeze([
    { id: 'text', type: 'text', required: true, label: 'Rule', help: `One line that must hold in every session. At most ${MAX_RULE_WORDS} words; it is loaded on every turn.`, example: 'Write commit messages in English, in the imperative.' },
  ]),
  'brain-template': Object.freeze([
    { id: 'id', type: 'text', required: true, label: 'Template id', help: 'Lowercase words joined by "-", starting with a letter. People type it: cairn init --template <id>.', example: 'finance' },
    { id: 'title', type: 'text', required: true, label: 'Title', help: 'What people see when they pick a template.', example: 'Finance brain' },
    { id: 'description', type: 'long', required: true, label: 'What the brain holds', help: 'One line, shown next to the title.', example: 'Household accounts, taxes and investments, with their documents and deadlines.' },
    { id: 'scope', type: 'long', required: true, label: 'Questions it answers', help: 'One sentence for the brain card: Cairn reads it to decide when to open this brain.', example: 'Questions about bank accounts, tax returns, investments and their deadlines.' },
    { id: 'extends', type: 'choice', required: false, label: 'Start from', options: shippedTemplateIds(), help: 'Its zones come first; yours are added. Left empty: base, which has only what every brain needs.', explain: { base: 'Only what every brain needs: Inbox, Journal, Maps, Sources. Best to start a new shape.', work: 'The work brain: projects, systems, decisions, procedures.', life: 'The life brain: admin, health, finances, housing, family and more.', product: 'The product brain: vision, roadmap, architecture, releases.' } },
    { id: 'zones', type: 'list', required: true, label: 'Zones', help: 'One top folder per line: "Folder: what belongs here (words people use for it)". The words send questions to this brain: give them in every language people ask in. After the folder, [sensitive] keeps its notes to you (red), [team] lets them be shared (internal, green); without a word, notes stay private (restricted, orange). {decision, gotcha} after that says which note types it usually holds.', example: 'Accounts [sensitive]: bank accounts, cards and statements (bank, account, statement)\nTaxes: returns, notices and deadlines (tax, return, deadline)\nInvestments: savings, funds and their performance (savings, fund, portfolio)' },
  ]),
  pack: Object.freeze([
    { id: 'id', type: 'text', required: true, label: 'Pack id', help: 'kebab-case, unique: how people add and enable it.', example: 'security-kit' },
    { id: 'title', type: 'text', label: 'Title', help: 'What people see in lists. At most 60 characters.', example: 'Security kit' },
    { id: 'description', type: 'long', label: 'Description', help: 'What the pack is for, in one sentence. At most 200 characters.', example: 'A security reviewer and the checks it runs.' },
    { id: 'audience', type: 'text', label: 'Who it is for', help: 'Shown on the pack\'s card. At most 200 characters.', example: 'Teams that review their own pull requests before merging.' },
    { id: 'data', type: 'choice', label: 'How private is its data', options: DATA_LEVELS, help: 'The most private thing it works with, shown on its card.', explain: DATA_INFO },
    { id: 'network', type: 'list', label: 'Hosts it contacts', help: 'Host names, or "none". Cairn compares it with the MCP servers of the pack.', example: 'api.github.com' },
    { id: 'technologies', type: 'list', label: 'What it needs', help: `"Name [app]: why the pack needs it (https address)". In brackets: ${NEED_WORDS.join(', ')}; add ", optional" when the pack works without it. Cairn lists these before anyone turns the pack on; it never installs them.`, example: 'Node.js [program]: runs the checks (https://nodejs.org)\nGitHub [account]: reads the pull requests to review' },
  ]),
});

export const LIMITS = Object.freeze({
  modesPerPack: MAX_MODES_PER_PACK,
  rulesPerMode: MAX_RULES_PER_MODE,
  agentWords: BUDGETS.agent,
  coordinatorWords: BUDGETS.coordinator,
  instructionsWords: BUDGETS.instructions,
  skillWords: BUDGETS.skill,
  skillListWords: BUDGETS.skillList,
  rosterWords: MAX_ROSTER_WORDS,
  ruleWords: MAX_RULE_WORDS,
  modeLineWords: MAX_MODE_LINE_WORDS,
});

/** The whole table, as `cairn new --json` and GET /api/author print it. */
export function authorCatalog() {
  return { schema: AUTHOR_SCHEMA, kinds: CREATE_KINDS.map((id) => ({ id, ...KIND_INFO[id], fields: FIELDS[id] })), targets: TARGET_INFO, limits: LIMITS };
}
