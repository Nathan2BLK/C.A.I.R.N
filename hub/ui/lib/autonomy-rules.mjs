// The person's rules for what agents may do in Workspace sessions, shared by the hub server (which applies
// them, core/workspace/autonomy.mjs) and the screen (which edits them). Pure and import-free.
//
// Shape, kept in the hub settings as `autonomy`: { all: { <action>: <answer> }, agents: { <agent>: { <action>: <answer> } } }.
// An action without an answer is left to Cairn. When several rules fit, the strictest wins.

export const ACTIONS = Object.freeze([
  { id: 'outside', label: 'Read elsewhere', hint: 'Mail, documents, connected services and other folders. Tools read the session’s own folder without asking.' },
  { id: 'edit', label: 'Change', hint: 'Write or edit files, notes, drafts, labels, events.' },
  { id: 'run', label: 'Run commands', hint: 'Tests, builds, scripts and programs on this computer.' },
  { id: 'online', label: 'Go online', hint: 'Open a web page, search the web, download.' },
  { id: 'install', label: 'Install', hint: 'Add a program, a package or an extension.' },
  { id: 'delete', label: 'Delete', hint: 'Files, mail, records; throw away changes that are not saved.' },
  { id: 'send', label: 'Send out', hint: 'Send mail or messages, share, publish, push, deploy.' },
]);
export const ACTION_IDS = Object.freeze(ACTIONS.map((action) => action.id));

export const ANSWERS = Object.freeze([
  { value: '', label: 'Cairn decides', hint: 'By the level you choose for the session.' },
  { value: 'alone', label: 'Alone', hint: 'Goes ahead at the Assisted level.' },
  { value: 'ask', label: 'Ask me', hint: 'Always asked, at every level.' },
  { value: 'never', label: 'Never', hint: 'Refused, at every level.' },
]);
const STRICT = ['alone', '', 'ask', 'never'];
const AGENT = /^[A-Za-z0-9][\w.:@/ -]{0,79}$/;
export const MAX_RULE_AGENTS = 40;

const answersOf = (value) => Object.fromEntries(ACTION_IDS.filter((id) => ['alone', 'ask', 'never'].includes(value?.[id])).map((id) => [id, value[id]]));

/** Rules with only known actions and answers; anything else is dropped. */
export function normalizeRules(value) {
  const plain = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const agents = {};
  for (const [name, answers] of Object.entries(plain.agents && typeof plain.agents === 'object' && !Array.isArray(plain.agents) ? plain.agents : {})) {
    if (!AGENT.test(name) || ['__proto__', 'constructor', 'prototype'].includes(name) || Object.keys(agents).length >= MAX_RULE_AGENTS) continue;
    agents[name] = answersOf(answers);
  }
  return { all: answersOf(plain.all), agents };
}

/** What is wrong with rules sent to be saved, in words, or null. A typo must not silently drop a "never". */
export function rulesProblem(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object' || Array.isArray(value)) return 'autonomy must be null or an object';
  for (const key of Object.keys(value)) if (key !== 'all' && key !== 'agents') return `autonomy has an unknown part "${key.slice(0, 40)}"`;
  const lists = [value.all ?? {}];
  if (value.agents !== undefined) {
    if (!value.agents || typeof value.agents !== 'object' || Array.isArray(value.agents)) return 'autonomy.agents must be an object';
    if (Object.keys(value.agents).length > MAX_RULE_AGENTS) return `autonomy has rules for more than ${MAX_RULE_AGENTS} agents`;
    for (const [name, answers] of Object.entries(value.agents)) { if (!AGENT.test(name)) return `autonomy has an agent name Cairn does not accept: "${name.slice(0, 40)}"`; lists.push(answers); }
  }
  for (const answers of lists) {
    if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return 'autonomy rules must be objects';
    for (const [action, answer] of Object.entries(answers)) {
      if (!ACTION_IDS.includes(action)) return `autonomy has an unknown action "${action.slice(0, 40)}"`;
      if (!['alone', 'ask', 'never'].includes(answer)) return `autonomy has an unknown answer for ${action}: use alone, ask or never`;
    }
  }
  return null;
}

export const strictest = (answers) => answers.reduce((worst, answer) => (STRICT.indexOf(answer ?? '') > STRICT.indexOf(worst) ? answer ?? '' : worst), 'alone');

// `cairn:coordinator` in one tool is `cairn-coordinator` or `coordinator` in another: one rule fits all three.
export const agentKey = (name) => String(name ?? '').toLowerCase().replace(/^cairn[:-]/, '');

/** The answer for one action done by one of `agents` (several when Cairn cannot tell which): '' = Cairn decides. */
export function ruleFor(rules, action, agents = []) {
  const wanted = agents.map(agentKey);
  const answers = [rules?.all?.[action], ...Object.entries(rules?.agents ?? {}).filter(([name]) => wanted.includes(agentKey(name))).map(([, list]) => list[action])].filter(Boolean);
  return answers.length ? strictest(answers) : '';
}

/**
 * The rules for a tool that does not say which agent asks (its helpers work unseen): what is "Ask me" or "Never"
 * for one agent holds for the whole session there. An "Alone" for one agent is not spread.
 */
export function rulesForAnyAgent(rules) {
  const { all, agents } = normalizeRules(rules);
  const held = Object.fromEntries(ACTION_IDS.map((id) => [id, strictest([all[id] ?? '', ...Object.values(agents).map((list) => list[id]).filter((answer) => answer === 'ask' || answer === 'never')])]).filter(([id, answer]) => answer && (answer !== 'alone' || all[id] === 'alone')));
  return { all: held, agents: {} };
}

/** Rules as strict as both: loosening waits for the next time a level is chosen, tightening does not. */
export function strictestRules(a, b) {
  const merge = (x = {}, y = {}) => Object.fromEntries(ACTION_IDS.map((id) => [id, strictest([x[id] ?? '', y[id] ?? ''])]).filter(([, answer]) => answer));
  const one = normalizeRules(a);
  const two = normalizeRules(b);
  return { all: merge(one.all, two.all), agents: Object.fromEntries([...new Set([...Object.keys(one.agents), ...Object.keys(two.agents)])].map((name) => [name, merge(one.agents[name], two.agents[name])])) };
}

export const hasStrictRule = (rules, ids = ACTION_IDS) => [rules?.all, ...Object.values(rules?.agents ?? {})].some((list) => ids.some((id) => ['ask', 'never'].includes(list?.[id])));
