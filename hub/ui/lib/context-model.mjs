// What fills an AI session's context, what the next message costs, and when to say something about it.
// Pure (no DOM, no Node), shared by the hub server (the workspace's drivers and list) and the screens.
//
// Tools differ in what they tell (docs/workspace/CONTEXT.md):
//   Claude Code   the total after each model call, and its own estimate of every part (`get_context_usage`)
//   Copilot CLI,
//   Codex         the total and the size of the window (ACP `usage_update`); no parts
//   Kiro CLI      a percentage only
// A number the tool counted is `exact`; one worked out from text length is not, and a missing one says so.
import { countsWords, repairRounds } from './rounds.mjs';

/** Rough size of a text in tokens: about four characters each. An estimate, always shown as one. */
export const tokensOf = (chars) => Math.ceil((Number(chars) || 0) / 4);

/** The parts, in the order the bar draws them. `fixed`: sent with every message, whatever was said. */
export const CONTEXT_PARTS = Object.freeze([
  { id: 'tool', label: 'The tool itself', fixed: true, hint: 'Its own instructions and built-in tools.' },
  { id: 'startup', label: 'Loaded at the start', fixed: true, hint: 'The tool’s instructions, your instruction files, the team, skills and tools. This tool does not say how they share it.' },
  { id: 'memory', label: 'Instruction files', fixed: true, hint: 'CLAUDE.md and other files loaded in every session of this folder.' },
  { id: 'agents', label: 'Team', fixed: true, hint: 'The names and descriptions of the agents it can hand work to.' },
  { id: 'skills', label: 'Skills', fixed: true, hint: 'One line for each skill, so the model knows when to use it.' },
  { id: 'mcp', label: 'Connected services', fixed: true, hint: 'The tools and instructions of MCP servers.' },
  { id: 'messages', label: 'Conversation', fixed: false, hint: 'Your messages, the answers, and what files and commands gave back.' },
  { id: 'yours', label: 'Your messages', fixed: false, hint: null },
  { id: 'answers', label: 'Answers', fixed: false, hint: null },
  { id: 'outputs', label: 'Files and command output', fixed: false, hint: 'What the agent read and what commands printed.' },
  { id: 'other', label: 'Reasoning and the rest', fixed: false, hint: 'What the tool counts and Cairn does not see: reasoning, shortened text, a summary.' },
]);
const PART = new Map(CONTEXT_PARTS.map((part, order) => [part.id, { ...part, order }]));

const CLAUDE_PART = {
  system_prompt: 'tool', system_tools: 'tool', mcp_tools: 'mcp', mcp_instructions: 'mcp', custom_agents: 'agents',
  memory_files: 'memory', skills: 'skills', messages: 'messages',
};
const MAX_ITEMS = 8;
const count = (value) => (Number.isFinite(value) && value > 0 ? Math.round(value) : 0);
const positive = (value) => (Number.isFinite(value) && value > 0 ? Math.round(value) : null);
const word = (value, max = 80) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

/** The biggest entries of a part, and how much the rest weighs together. */
function biggest(items) {
  const sorted = items.filter((item) => item.name && item.tokens > 0).sort((a, b) => b.tokens - a.tokens);
  const rest = sorted.slice(MAX_ITEMS);
  return { items: sorted.slice(0, MAX_ITEMS), ...(rest.length ? { more: { count: rest.length, tokens: rest.reduce((sum, item) => sum + item.tokens, 0) } } : {}) };
}

/** Sum entries that belong together (every tool of a server, every skill of a plugin). */
function grouped(list, keyOf) {
  const sums = new Map();
  for (const entry of Array.isArray(list) ? list : []) {
    const name = word(keyOf(entry));
    if (name) sums.set(name, (sums.get(name) ?? 0) + count(entry.tokens));
  }
  return [...sums].map(([name, tokens]) => ({ name, tokens }));
}

/**
 * Claude Code's answer to `get_context_usage` as a `context` event (without seq and time), or null when it holds
 * no numbers. Tool definitions it keeps out of the window until they are needed (`deferred`) are not counted.
 */
export function contextFromClaude(answer) {
  if (!answer || !Array.isArray(answer.categories)) return null;
  const sums = new Map();
  for (const row of answer.categories) {
    // An older version has no `kind`: its free and reserve rows are told apart by name.
    const used = row?.kind ? row.kind === 'used' : !row?.isDeferred && !/free|buffer/i.test(String(row?.name));
    if (!used || !count(row.tokens)) continue;
    const id = CLAUDE_PART[row.id] ?? (row.id ? 'other' : /message/i.test(row.name) ? 'messages' : /skill/i.test(row.name) ? 'skills' : /agent/i.test(row.name) ? 'agents' : /memory/i.test(row.name) ? 'memory' : /mcp/i.test(row.name) ? 'mcp' : /system/i.test(row.name) ? 'tool' : 'other');
    sums.set(id, (sums.get(id) ?? 0) + count(row.tokens));
  }
  if (!sums.size) return null;
  const talk = answer.messageBreakdown ?? {};
  const details = {
    memory: (answer.memoryFiles ?? []).map((file) => ({ name: word(file.path, 200), tokens: count(file.tokens) })),
    agents: grouped(answer.agents, (agent) => (String(agent.agentType).includes(':') ? String(agent.agentType).split(':')[0] : agent.agentType)),
    skills: grouped(answer.skills?.skillFrontmatter, (skill) => skill.pluginName || (String(skill.name).includes(':') ? String(skill.name).split(':')[0] : skill.name)),
    mcp: [...grouped((answer.mcpTools ?? []).filter((tool) => tool.isLoaded !== false), (tool) => tool.serverName), ...grouped(answer.mcpInstructions, (server) => server.serverName)],
    messages: [
      { name: 'Your messages', tokens: count(talk.userMessageTokens) },
      { name: 'Answers', tokens: count(talk.assistantMessageTokens) },
      ...(talk.toolCallsByType ?? []).map((tool) => ({ name: `${word(tool.name)} (tool)`, tokens: count(tool.callTokens) + count(tool.resultTokens) })),
    ],
  };
  const parts = [...sums].map(([id, tokens]) => ({ id, tokens, ...biggest(grouped(details[id] ?? [], (item) => item.name)) })).sort((a, b) => PART.get(a.id).order - PART.get(b.id).order);
  const size = positive(answer.rawMaxTokens) ?? positive(answer.maxTokens);
  const limit = answer.isAutoCompactEnabled === false ? null : positive(answer.autoCompactThreshold);
  return {
    type: 'context', used: positive(answer.totalTokens) ?? parts.reduce((sum, part) => sum + part.tokens, 0), size, limit: limit && (!size || limit <= size) ? limit : null,
    // Before the first answer the total is an estimate too.
    exact: Boolean(answer.apiUsage), model: typeof answer.model === 'string' ? word(answer.model) : null, parts,
  };
}

/** Kiro's own notices about the context: a percentage, in its version 2 and version 3 shapes. Null when it is not one. */
export function kiroContextPercent(message) {
  const v2 = /^_?kiro\.dev\/metadata$/.test(message?.method ?? '') ? message.params?.contextUsagePercentage : undefined;
  const meta = message?.params?.update?._meta?.kiro ?? message?.update?._meta?.kiro;
  const v3 = meta?.kind === 'context_usage' ? meta.usagePercentage ?? meta.payload?.usagePercentage ?? meta.data?.usagePercentage : undefined;
  const value = v2 ?? v3;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.min(100, value) : null;
}

// ---- folding (called by workspace-events.mjs) ----

export function emptyContext() {
  return { used: null, size: null, limit: null, percent: null, exact: false, model: null, parts: [], partsAt: null, turns: [], calledAt: null, cacheTtl: null, summaries: 0, since: 0, base: null, spent: null };
}

const MAX_TURNS = 60;
/** A fall this large between two readings is a summary: nothing else takes messages out of a conversation. */
const FELL = (before, after) => before >= 20_000 && after < before * 0.6;

/** Fold a reading of the total. Returns { before, after } when it shows that the tool summarised by itself. */
export function foldTotal(context, { used, size, limit, percent, exact = true, model } = {}) {
  let fell = null;
  if (Number.isFinite(used) && used >= 0) {
    if (Number.isFinite(context.used) && FELL(context.used, used)) fell = { before: context.used, after: used };
    context.used = used;
    context.exact = exact;
  }
  if (positive(size)) context.size = size;
  if (limit !== undefined) context.limit = positive(limit);
  if (Number.isFinite(percent)) context.percent = percent;
  if (model) context.model = model;
  return fell;
}

export function foldSummary(context, { after, items = 0 } = {}) {
  context.summaries += 1;
  context.since = items;
  context.parts = [];
  context.partsAt = null;
  if (Number.isFinite(after)) { context.used = after; context.exact = true; }
}

/** At the end of a turn: how full it is and what the turn cost, so growth can be seen and carried forward. */
export function foldTurn(context, { turn, costUsd = null, items = [] }) {
  // The tool gives a running total; one that went down is a session reopened, counting from zero again.
  const before = context.spent ?? 0;
  const cost = !Number.isFinite(costUsd) ? null : costUsd >= before ? costUsd - before : costUsd;
  if (cost !== null) context.spent = costUsd;
  // What the first answer already held besides the words said: the tool's own load, the same in every turn.
  if (context.base === null && !context.summaries && context.exact && context.used) context.base = Math.max(0, context.used - said(items).total);
  context.turns.push({ turn, used: context.used, percent: context.percent, costUsd: cost, summaries: context.summaries });
  if (context.turns.length > MAX_TURNS) {
    // The oldest two become one, so that what was spent still adds up.
    const [first, second] = context.turns;
    context.turns.splice(0, 2, { ...second, costUsd: (first.costUsd ?? 0) + (second.costUsd ?? 0) || null });
  }
}

// ---- reading ----

/** Where a tool starts to summarise when it does not say it in the session: from its documentation. */
const DOCUMENTED_LIMIT = { copilot: 0.8 };
const REASON = {
  'claude-code': 'Claude Code says it once the session has answered. A version from before 2.1.86 does not.',
  copilot: 'Copilot CLI says it after the first answer. An older version does not.',
  kiro: 'Kiro has not sent its percentage yet.',
  codex: 'Codex says it after the first answer.',
};

/** The words Cairn saw in the main conversation, as rough tokens per part. */
function said(items) {
  const chars = { yours: 0, answers: 0, outputs: 0 };
  for (const item of items ?? []) {
    // A helper works in a context of its own: only what it hands back comes here.
    if (item.agent) continue;
    if (item.kind === 'user') chars.yours += String(item.text ?? '').length;
    else if (item.kind === 'assistant') chars.answers += String(item.text ?? '').length;
    else if (item.kind === 'tool') chars.outputs += item.outputChars ?? String(item.output ?? '').length;
  }
  const parts = Object.entries(chars).map(([id, n]) => ({ id, tokens: tokensOf(n) })).filter((part) => part.tokens);
  return { parts, total: parts.reduce((sum, part) => sum + part.tokens, 0) };
}

/** Parts worked out from the conversation Cairn saw, for a tool that gives only the total. */
function estimatedParts(state, context) {
  if (!context.used || !state.items) return [];
  const seen = said(state.items.slice(context.since));
  const rest = context.used - seen.total;
  // More text than the tool counted: it dropped or shortened some. Then no split can be told.
  if (rest <= 0) return [];
  const startup = Math.min(rest, context.base ?? rest);
  return [{ id: 'startup', tokens: startup }, ...seen.parts, ...(rest > startup ? [{ id: 'other', tokens: rest - startup }] : [])];
}

/** Average growth of the last turns since the last summary, or null with fewer than two steps to compare. */
function growth(context, key) {
  const rows = context.turns.filter((row) => row.summaries === context.summaries && Number.isFinite(row[key])).slice(-6);
  if (rows.length < 3) return null;
  const gained = rows.at(-1)[key] - rows[0][key];
  return gained > 0 ? gained / (rows.length - 1) : null;
}

/**
 * Everything the screens draw about a session's context.
 * @param {object} state a folded session, or a row of the list that carries `context`
 * @returns {{ known, why, percent, used, size, room, exact, parts, fixed, left, cost, cache, summaries, fresh }}
 *   percent: how full, against the point where the tool summarises by itself (`room`), else the window
 *   left: about how many more messages fit (null: not enough to tell, or plenty)
 */
export function contextView(state, { now = Date.now() } = {}) {
  const context = state?.context ?? emptyContext();
  const size = context.size;
  const documented = !context.limit && size && DOCUMENTED_LIMIT[state.tool] ? Math.round(size * DOCUMENTED_LIMIT[state.tool]) : null;
  const room = context.limit ?? documented ?? size ?? null;
  const has = Number.isFinite(context.used) && context.used > 0;
  const percent = has && room ? Math.min(100, (100 * context.used) / room) : Number.isFinite(context.percent) ? context.percent : null;
  const told = context.parts.length > 0 && context.partsFrom !== 'cairn';
  let parts = context.parts.length ? context.parts : estimatedParts(state, context);
  if (told && has) {
    // Between two breakdowns only the conversation grows.
    const sum = parts.reduce((total, part) => total + part.tokens, 0);
    if (context.used > sum) parts = parts.some((part) => part.id === 'messages') ? parts.map((part) => (part.id === 'messages' ? { ...part, tokens: part.tokens + context.used - sum } : part)) : [...parts, { id: 'messages', tokens: context.used - sum, items: [] }];
  }
  const total = parts.reduce((sum, part) => sum + part.tokens, 0);
  const drawn = parts.map((part) => ({ items: [], ...part, ...PART.get(part.id), share: total ? part.tokens / total : 0 }));
  const step = room && has ? growth(context, 'used') : growth(context, 'percent');
  const free = room && has ? room - context.used : percent === null ? null : 100 - percent;
  const left = step && free !== null ? Math.max(0, Math.floor(free / step)) : null;
  const spent = context.turns.filter((row) => Number.isFinite(row.costUsd));
  const coldAt = context.calledAt && context.cacheTtl ? Date.parse(context.calledAt) + context.cacheTtl * 1000 : null;
  const fixed = drawn.filter((part) => part.fixed).reduce((sum, part) => sum + part.tokens, 0);
  return {
    known: percent !== null || has, why: percent !== null || has ? null : REASON[state?.tool] ?? 'This tool does not say how full its context is.',
    percent, used: has ? context.used : null, size, room, exact: Boolean(context.exact), documented: Boolean(documented),
    parts: drawn, partsFrom: told ? 'tool' : drawn.length ? 'cairn' : null, fixed,
    left: left !== null && left <= 20 ? left : null,
    cost: spent.length ? { last: spent.at(-1).costUsd, turns: spent.map((row) => ({ turn: row.turn, costUsd: row.costUsd, used: row.used })) } : null,
    cache: coldAt ? { coldAt, cold: now > coldAt, ttl: context.cacheTtl } : null,
    summaries: context.summaries,
    // What a new conversation would start with: what is always sent, and the summary Cairn writes (at most 14,000 characters).
    fresh: has && fixed ? fixed + 3500 : null,
  };
}

/** What a row of the session list keeps of it: numbers only, no names of files, skills or servers. A row has no conversation to look at, so the parts worked out from it are kept too. */
export function contextSummary(state) {
  const { used, size, limit, percent, exact, model, turns, calledAt, cacheTtl, summaries, base, spent } = state.context ?? emptyContext();
  const view = contextView(state);
  return { used, size, limit, percent, exact, model, turns: turns.slice(-6), calledAt, cacheTtl, summaries, since: 0, base, spent, parts: view.parts.map(({ id, tokens }) => ({ id, tokens })), partsFrom: view.partsFrom };
}

// ---- models ----

/** Claude's families from light to strong. Copilot CLI and Kiro offer them too, under their own ids. */
export const LADDER = ['haiku', 'sonnet', 'opus', 'fable'];
export const FAMILY_NAME = { haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus', fable: 'Fable' };
export const familyOf = (value) => LADDER.find((family) => new RegExp(`(^|[^a-z])${family}([^a-z]|$)`, 'i').test(String(value ?? ''))) ?? null;

/** The next model up or down that this session really offers: { value, name, option }. Null when there is none. */
export function neighbourModel(state, step) {
  const option = (state.options ?? []).find((o) => o.category === 'model');
  const family = familyOf(state.context?.model ?? state.model ?? option?.value);
  if (!option || !family) return null;
  for (let at = LADDER.indexOf(family) + step; at >= 0 && at < LADDER.length; at += step) {
    const choice = option.choices.find((c) => familyOf(c.value) === LADDER[at] && !/plan/i.test(c.value));
    if (choice) return { option: option.id, value: choice.value, name: choice.name || FAMILY_NAME[LADDER[at]], live: option.live, from: FAMILY_NAME[family] };
  }
  return null;
}

// ---- advice ----

const FULL_PERCENT = 80;
const COLD_TOKENS = 50_000;
const HEAVY_FIXED = 30_000;
const FAILED_IN_A_ROW = 4;

const clipped = (text, max = 60) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const short = (n) => (n < 1000 ? String(Math.round(n)) : n < 1_000_000 ? `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, '')}k` : `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`);
const ago = (ms) => { const min = Math.round(ms / 60_000); return min < 90 ? `${min} min` : min < 60 * 36 ? `${Math.round(min / 60)} h` : `${Math.round(min / 1440)} days`; };

/** The tool's own steps of the last turn, newest first. */
function lastSteps(state) {
  const steps = [];
  for (let i = (state.items ?? []).length - 1; i >= 0; i -= 1) {
    const item = state.items[i];
    if (item.kind === 'user') break;
    if (item.kind === 'tool' && (item.status === 'completed' || item.status === 'failed')) steps.push(item);
  }
  return steps;
}

/** The last turns were only questions or small looks: nothing edited, few steps. */
function smallWork(state) {
  const turns = new Map();
  for (const item of state.items ?? []) {
    if (!item.turn) continue;
    const row = turns.get(item.turn) ?? { steps: 0, heavy: false, text: 0 };
    if (item.kind === 'tool') { row.steps += 1; if (!['read', 'search'].includes(item.toolKind)) row.heavy = true; }
    if (item.kind === 'user') row.text = String(item.text ?? '').length;
    turns.set(item.turn, row);
  }
  const last = [...turns.values()].slice(-3);
  return last.length === 3 && last.every((row) => !row.heavy && row.steps <= 2 && row.text < 600);
}

/**
 * What is worth telling the person now, most urgent first. Fixed rules on numbers the tool or Cairn has: no model
 * is asked, nothing changes by itself. `where: 'message'` shows above the message box; `panel` only in the panel.
 * Actions: fresh (a new conversation with a summary), compact (the tool's own summary), model, packs, switch
 * (another tool), interrupt (stop this turn). `pass: 'requests'` on fresh and switch: hand over what the person
 * asked and the files, not what was concluded (handover.mjs). `others`: the tools the conversation can go on in.
 */
export function contextAdvice(state, { now = Date.now(), toolName = 'The tool', others = [] } = {}) {
  const view = contextView(state, { now });
  const working = state.turnOpen || state.status === 'needs-you' || state.status === 'working';
  const over = Boolean(state.to);
  const out = [];
  const fresh = { id: 'fresh', label: 'Start fresh with a summary' };
  const compact = ['claude-code', 'copilot'].includes(state.tool) && !['ended', 'failed', 'stopped'].includes(state.status) ? [{ id: 'compact', label: `Let ${toolName} summarise now` }] : [];
  const lighter = view.fresh && view.used && view.fresh < view.used * 0.7 ? ` A new conversation starts at about ${short(view.fresh)} tokens instead of ${short(view.used)}.` : '';
  if (over) return out;

  const up = neighbourModel(state, 1);
  const rounds = repairRounds(state);
  if (rounds) {
    const counts = countsWords(rounds);
    const hands = [
      ...(up ? [{ ...fresh, label: `Hand it to ${up.name}`, option: up.option, value: up.value, pass: 'requests' }] : []),
      ...others.slice(0, up ? 1 : 2).map((other) => ({ id: 'switch', label: `Hand it to ${other.label ?? other.name}`, tool: other.id, pass: 'requests' })),
    ];
    out.push({ id: 'rounds', key: `rounds:${rounds.callId}`, where: 'message', tone: 'attention', title: `"${clipped(rounds.command)}" failed ${rounds.runs} times, with changes in between`,
      body: `${counts ? `Last run: ${counts}, no better than before. ` : ''}The repairs may be aimed at the wrong cause. ${working ? 'You can stop it and say what you know, or hand the work over.'
        : hands.length ? 'Fresh eyes get your requests, the changed files and the failing check, not the reasoning that did not work. Or say what you know in your next message.' : 'Say what you know in your next message, or start with a smaller step.'}`,
      actions: working ? [{ id: 'interrupt', label: 'Stop it' }] : hands });
  }

  const full = view.percent !== null && (view.percent >= FULL_PERCENT || (view.left !== null && view.left <= 3 && view.percent >= 60));
  if (full) {
    const when = view.left === null ? '' : view.left === 0 ? ': the next message may not fit' : `: about ${view.left} more ${view.left === 1 ? 'message' : 'messages'} like the last ones`;
    out.push({ id: 'full', where: 'message', tone: view.percent >= 92 ? 'warn' : 'attention', title: `This conversation is ${Math.round(view.percent)}% full${when}`,
      body: `${toolName} will then summarise it by itself, maybe in the middle of a task, and details get lost. Now is a better moment.${lighter}`, actions: [fresh, ...compact] });
  }
  if (view.cache?.cold && view.used >= COLD_TOKENS && !working) {
    out.push({ id: 'cold', where: 'message', tone: 'attention', title: `Your next message pays for ${short(view.used)} tokens again`,
      body: `Nothing was sent for ${ago(now - Date.parse(state.context.calledAt))}, so the copy the provider keeps at a low price has expired (it lasts ${view.cache.ttl >= 3600 ? 'one hour' : 'five minutes'}). Reading it all again costs at least 12 times that price.${lighter}`, actions: [fresh] });
  }
  const steps = lastSteps(state);
  const failed = steps.findIndex((step) => step.status !== 'failed');
  const inARow = failed === -1 ? steps.length : failed;
  if (!rounds && inARow >= FAILED_IN_A_ROW && !working && up) {
    out.push({ id: 'stronger', where: 'message', tone: 'attention', title: `The last ${inARow} steps failed`,
      body: `${up.name} is stronger than ${up.from} on hard work. It usually does better with your requests and the files than with this whole conversation, which it would read once at full price.`,
      actions: [{ ...fresh, label: `Hand it to ${up.name}`, option: up.option, value: up.value, pass: 'requests' }, ...(up.live ? [{ id: 'model', label: `Go on here with ${up.name}`, option: up.option, value: up.value }] : [])] });
  }
  const down = neighbourModel(state, -1);
  if (!out.length && down && familyOf(state.context?.model ?? state.model) !== 'sonnet' && smallWork(state) && !working) {
    out.push({ id: 'lighter', where: 'panel', tone: 'info', title: `${down.name} is enough for this kind of work`,
      body: `The last three messages were short questions. ${down.from} earns its price on hard reasoning and large changes. Change at a fresh start: in the middle, the new model reads the whole conversation again at full price.`,
      actions: [{ ...fresh, label: `Start fresh with ${down.name}`, option: down.option, value: down.value }] });
  }
  const added = view.partsFrom === 'tool' ? view.parts.filter((part) => ['memory', 'agents', 'skills', 'mcp'].includes(part.id)) : [];
  const addedTokens = added.reduce((sum, part) => sum + part.tokens, 0);
  if (addedTokens >= HEAVY_FIXED) {
    const top = added.flatMap((part) => part.items.map((item) => ({ ...item, part: part.label.toLowerCase() }))).sort((a, b) => b.tokens - a.tokens).slice(0, 3);
    out.push({ id: 'heavy', where: 'panel', tone: 'info', title: `${short(addedTokens)} tokens go with every message before you write a word`,
      body: `Team, skills, services and instruction files. The largest: ${top.map((item) => `${item.name} (${item.part}, ${short(item.tokens)})`).join(', ')}. Turn off what this work does not use: Cairn's own under Packs, the others in ${toolName} with /plugin or /mcp.`,
      actions: [{ id: 'packs', label: 'See your packs' }] });
  }
  return out;
}
