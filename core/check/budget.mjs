import { join, relative, resolve, sep } from 'node:path';
import { agentFileParts } from '../../adapters/claude-code/index.mjs';
import { withPackReads, withPacksHome } from '../packs.mjs';
import { parseJson } from '../fs/json.mjs';

// Word budgets from design PH-10 §2. Advisory limits report as info and never block.
export const BUDGETS = Object.freeze({
  alwaysLoaded: 1850,
  instructions: 600,
  coordinator: 1000,
  agent: 700,
  skill: 1500,
  packAddition: 200,
  // Claude Code lists every plugin agent (name and description) and every model-invocable skill (name,
  // description, when_to_use) in the main thread's context on every turn: Cairn budgets those lists.
  // About 12 agents and 20 skills of 33 and 40 words.
  agentList: 400,
  skillList: 800,
});

/** The always-loaded limit of a harness: the shared one, plus the list limits where lists are loaded. */
export function alwaysLoadedLimit(harness) {
  return harness === 'claude-code' ? BUDGETS.alwaysLoaded + BUDGETS.agentList + BUDGETS.skillList : BUDGETS.alwaysLoaded;
}
// The base pack owns the instructions and coordinator; other packs get the per-pack addition budget.
export const BASE_PACK = 'core';
export const BUDGET_HARNESSES = ['copilot', 'kiro', 'claude-code'];
// The parts every turn of the main thread loads. Copilot and Kiro: the instructions and the coordinator.
// Claude Code adds the agent and skill lists it builds from the plugin (see measureClaudeCode).
const ALWAYS_KINDS = ['instructions', 'coordinator', 'agentList', 'skillList'];
// A pack addition is measured on the parts every harness has, so the same pack gets the same kind
// of figure everywhere; what a pack adds to the Claude Code lists is held by their own limits.
const PACK_KINDS = ['instructions', 'coordinator'];

// Which rendered file plays which role, per harness. Paths are relative to rendered/<harness>/.
const LAYOUT = {
  copilot: {
    instructions: /^copilot-instructions\.md$/,
    coordinator: /^agents\/coordinator\.agent\.md$/,
    agent: /^agents\/(.+)\.agent\.md$/,
    skill: /^skills\/(.+)\/SKILL\.md$/,
  },
  kiro: {
    instructions: /^steering\/cairn\.md$/,
    coordinator: /^agents\/cairn-coordinator\.json$/,
    agent: /^agents\/cairn-(.+)\.json$/,
    skill: /^skills\/(.+)\/SKILL\.md$/,
  },
  // Claude Code has no instructions file: the operating rules are appended to every agent prompt
  // (adapters/claude-code). measureClaudeCode splits them out of the coordinator file.
  'claude-code': {
    coordinator: /^agents\/coordinator\.md$/,
    agent: /^agents\/(.+)\.md$/,
    skill: /^skills\/(.+)\/SKILL\.md$/,
  },
};

export function countWords(text) {
  return String(text).split(/\s+/).filter(Boolean).length;
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const body = (text) => text.replace(FRONTMATTER, '');

// Kiro loads a steering file on every turn unless its frontmatter says otherwise.
function kiroAlwaysIncluded(text) {
  const header = FRONTMATTER.exec(text);
  if (!header) return true;
  const inclusion = /^inclusion:\s*(\S+)/m.exec(header[1]);
  return !inclusion || inclusion[1] === 'always';
}

// What the tool puts in context: description and prompt for Kiro agent JSON, the file text otherwise.
function loadedText(file, content) {
  if (!file.endsWith('.json')) return content;
  try {
    const value = parseJson(content);
    return [value.description, value.prompt].filter((part) => typeof part === 'string').join('\n');
  } catch {
    return content;
  }
}

async function renderHarness(adapter, root, packs) {
  const base = join(root, 'rendered', adapter.id);
  const entries = await adapter.render({ home: root, packs: new Set(packs) });
  return (entries ?? [])
    .filter((entry) => typeof entry?.path === 'string' && typeof entry.content === 'string')
    .map((entry) => ({ file: relative(base, resolve(entry.path)).split(sep).join('/'), content: entry.content }))
    .filter(({ file }) => file && !file.startsWith('..'))
    .sort((left, right) => left.file.localeCompare(right.file));
}

function classify(harness, file, content) {
  const layout = LAYOUT[harness];
  const words = countWords(loadedText(file, content));
  if (layout.instructions?.test(file)) return { kind: 'instructions', words, limit: BUDGETS.instructions };
  if (layout.coordinator.test(file)) return { kind: 'coordinator', words, limit: BUDGETS.coordinator };
  const agent = layout.agent.exec(file);
  if (agent) return { kind: 'agent', words, limit: agent[1] === 'coordinator' ? BUDGETS.coordinator : BUDGETS.agent };
  if (layout.skill.test(file)) return { kind: 'skill', words: countWords(body(content)), limit: BUDGETS.skill, advisory: true };
  return { kind: 'other', words, limit: null };
}

const status = (words, limit) => (limit === null ? 'unbudgeted' : words > limit ? 'over' : 'ok');

// Flat YAML frontmatter (key: value per line); quoted values are unquoted. Enough for skill headers.
function frontmatterFields(text) {
  const header = FRONTMATTER.exec(text);
  const fields = {};
  for (const line of header ? header[1].split(/\r?\n/) : []) {
    const pair = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!pair) continue;
    let value = pair[2].trim();
    if (/^".*"$/.test(value)) {
      try { value = parseJson(value); } catch { value = value.slice(1, -1); }
    } else if (/^'.*'$/.test(value)) value = value.slice(1, -1);
    fields[pair[1]] = value;
  }
  return fields;
}

/**
 * Claude Code, main thread led by cairn:coordinator. Every turn loads:
 * - instructions: the operating rules at the end of the coordinator prompt (the same rules end every
 *   agent prompt; they are counted here once, and taken out of each agent's own figure);
 * - coordinator: the coordinator prompt without the rules;
 * - agentList: "cairn:<name>: <description>" of every plugin agent (the Agent tool's list);
 * - skillList: "cairn:<name>: <description> <when_to_use>" of every skill the model may invoke
 *   (a skill with disable-model-invocation: true is not listed; it is reported in `notListed`).
 * Each agent file is also measured on its own (prompt without the rules, frontmatter included).
 */
function measureClaudeCode(rendered) {
  const artifacts = [];
  const agents = [];
  const skills = [];
  const notListed = [];
  const mismatched = [];
  let rules = null;
  const layout = LAYOUT['claude-code'];
  const coordinatorFile = rendered.find(({ file }) => layout.coordinator.test(file));
  if (coordinatorFile) rules = agentFileParts(coordinatorFile.content).rules;
  for (const { file, content } of rendered) {
    const agent = layout.agent.exec(file);
    if (agent) {
      const parts = agentFileParts(content);
      if ((parts.rules ?? null) !== (rules ?? null)) mismatched.push(file);
      // The tools line is Cairn's mapping of the role's tool kinds to Claude Code tool names (longer than
      // other harnesses' kinds): it is not prompt text the pack author controls, so it is not counted.
      const frontmatter = parts.frontmatter.split('\n').filter((line) => !/^tools:/.test(line)).join('\n');
      const own = countWords(`${frontmatter}${parts.prompt}`);
      const kind = layout.coordinator.test(file) ? 'coordinator' : 'agent';
      artifacts.push({ file, kind, words: own, limit: kind === 'coordinator' || agent[1] === 'coordinator' ? BUDGETS.coordinator : BUDGETS.agent });
      agents.push({ file, words: countWords(`cairn:${parts.name ?? agent[1]}: ${parts.description ?? ''}`) });
      continue;
    }
    if (layout.skill.test(file)) {
      const fields = frontmatterFields(content);
      artifacts.push({ file, kind: 'skill', words: countWords(body(content)), limit: BUDGETS.skill, advisory: true });
      if (String(fields['disable-model-invocation']) === 'true') notListed.push(file);
      else skills.push({ file, words: countWords(`cairn:${fields.name ?? layout.skill.exec(file)[1]}: ${fields.description ?? ''} ${fields.when_to_use ?? ''}`) });
      continue;
    }
    artifacts.push({ file, kind: 'other', words: countWords(content), limit: null });
  }
  const list = (items) => items.reduce((sum, item) => sum + item.words, 0);
  if (coordinatorFile && rules) artifacts.push({ file: `${coordinatorFile.file}#operating-rules`, kind: 'instructions', words: countWords(rules), limit: BUDGETS.instructions });
  if (agents.length > 0) artifacts.push({ file: 'agents/*.md (name and description)', kind: 'agentList', words: list(agents), limit: BUDGETS.agentList });
  if (skills.length > 0) artifacts.push({ file: 'skills/*/SKILL.md (name and description)', kind: 'skillList', words: list(skills), limit: BUDGETS.skillList });
  return {
    artifacts: artifacts.map((item) => ({ ...item, status: status(item.words, item.limit) })),
    lists: { agents, skills, notListed },
    mismatched,
  };
}

function measureRendered(harness, rendered) {
  if (harness === 'claude-code') return measureClaudeCode(rendered).artifacts;
  return rendered.map(({ file, content }) => {
    const item = { file, ...classify(harness, file, content) };
    return { ...item, status: status(item.words, item.limit) };
  });
}

function wordsOf(artifacts, kinds) {
  return artifacts
    .filter(({ kind }) => kinds.includes(kind))
    .reduce((sum, { words }) => sum + words, 0);
}

export async function measureBudget(options) {
  return withPacksHome(resolve(options.home), () => withPackReads(() => measureBudgetIn(options)));
}

async function measureBudgetIn({ home, packs, adapters }) {
  const root = resolve(home);
  const selection = [...packs].sort();
  const findings = [];
  const finding = (severity, rule, file, message) => findings.push({ check: 'budget', rule, severity, file, message });
  const harnesses = [];
  for (const id of BUDGET_HARNESSES) {
    const adapter = adapters.find((item) => item?.id === id);
    let rendered;
    try {
      if (!adapter) throw new Error(`no ${id} adapter is available`);
      rendered = await renderHarness(adapter, root, selection);
    } catch (error) {
      finding('warn', 'render-failed', id, `Budget not measured: ${error.message}`);
      harnesses.push({ harness: id, error: error.message });
      continue;
    }
    const artifacts = measureRendered(id, rendered);
    const pick = (kind) => {
      const items = artifacts.filter((item) => item.kind === kind);
      const words = items.reduce((sum, item) => sum + item.words, 0);
      return { words, limit: BUDGETS[kind], status: status(words, BUDGETS[kind]), files: items.map(({ file }) => file) };
    };
    const instructions = pick('instructions');
    const coordinator = pick('coordinator');
    const claude = id === 'claude-code' ? measureClaudeCode(rendered) : null;
    const lists = claude ? { agentList: pick('agentList'), skillList: pick('skillList') } : {};
    const total = wordsOf(artifacts, ALWAYS_KINDS);
    const packBase = wordsOf(artifacts, PACK_KINDS);

    // A pack's addition is how many instruction and coordinator words disappear when it is left out.
    const packAdditions = [];
    for (const pack of selection.filter((name) => name !== BASE_PACK)) {
      try {
        const without = await renderHarness(adapter, root, selection.filter((name) => name !== pack));
        const words = packBase - wordsOf(measureRendered(id, without), PACK_KINDS);
        packAdditions.push({ pack, words, limit: BUDGETS.packAddition, status: status(words, BUDGETS.packAddition) });
      } catch (error) {
        finding('warn', 'render-failed', `${id}:${pack}`, `Pack addition not measured: ${error.message}`);
        packAdditions.push({ pack, error: error.message });
      }
    }

    const unbudgeted = id === 'kiro'
      ? artifacts.filter((item) => item.kind === 'agent' && item.file.startsWith('steering/')
        && kiroAlwaysIncluded(rendered.find(({ file }) => file === item.file).content))
      : [];

    if (claude && claude.mismatched.length > 0) {
      finding('warn', 'budget-claude-code-rules', id,
        `${claude.mismatched.length} agent file(s) do not end with the coordinator's operating rules (${claude.mismatched.join(', ')}); their own figure may include rules or miss them.`);
    }
    const limit = alwaysLoadedLimit(id);
    if (total > limit) {
      finding('warn', 'budget-always-loaded', id, `Always-loaded total is ${total} words; budget ${limit}.`);
    }
    for (const item of artifacts.filter((artifact) => artifact.status === 'over')) {
      finding(item.advisory ? 'info' : 'warn', `budget-${item.kind}`, `${id}:${item.file}`,
        `${item.words} words; budget ${item.limit}${item.advisory ? ' (advisory)' : ''}.`);
    }
    for (const item of packAdditions.filter((addition) => addition.status === 'over')) {
      finding('info', 'budget-pack-addition', `${id}:${item.pack}`,
        `Pack adds ${item.words} always-loaded words; budget ${item.limit} (advisory).`);
    }
    if (unbudgeted.length > 0) {
      const words = unbudgeted.reduce((sum, item) => sum + item.words, 0);
      finding('warn', 'budget-unbudgeted-always-loaded', id,
        `${unbudgeted.length} agent steering files (${words} words) have no manual inclusion header, so Kiro loads them every turn; render them with "inclusion: manual".`);
    }
    harnesses.push({
      harness: id,
      alwaysLoaded: { words: total, limit, status: status(total, limit) },
      instructions,
      coordinator,
      ...lists,
      ...(claude ? { notListed: claude.lists.notListed } : {}),
      packAdditions,
      unbudgetedAlwaysLoaded: unbudgeted.map(({ file, words }) => ({ file, words })),
      artifacts,
    });
  }
  return { packs: selection, budgets: BUDGETS, harnesses, findings };
}

export function formatBudget(result) {
  const lines = [`Packs: ${result.packs.join(', ') || '(none)'}`];
  const row = (label, item, note = '') => lines.push(
    `  ${label.padEnd(32)} ${String(item.words).padStart(5)} / ${String(item.limit).padEnd(5)} ${item.status}${note ? `  ${note}` : ''}`,
  );
  for (const harness of result.harnesses) {
    lines.push(harness.harness);
    if (harness.error) {
      lines.push(`  not measured: ${harness.error}`);
      continue;
    }
    row('always-loaded', harness.alwaysLoaded);
    row('  instructions', harness.instructions, harness.instructions.files.join(', ') || '(not rendered)');
    row('  coordinator', harness.coordinator, harness.coordinator.files.join(', ') || '(not rendered)');
    if (harness.agentList) row('  agent list', harness.agentList, 'name and description of every agent');
    if (harness.skillList) row('  skill list', harness.skillList, `name and description of every model-invocable skill${harness.notListed?.length ? `; ${harness.notListed.length} not listed (disable-model-invocation)` : ''}`);
    for (const pack of harness.packAdditions) {
      if (pack.error) lines.push(`    pack ${pack.pack}: not measured (${pack.error})`);
      else row(`  pack ${pack.pack} (advisory)`, pack);
    }
    for (const kind of ['agent', 'skill']) {
      const items = harness.artifacts.filter((item) => item.kind === kind);
      if (items.length === 0) continue;
      const largest = items.reduce((max, item) => (item.words > max.words ? item : max));
      const over = items.filter((item) => item.status === 'over').length;
      lines.push(`  ${`${kind}s${kind === 'skill' ? ' (advisory)' : ''}`.padEnd(32)} ${items.length} measured, largest ${largest.file} ${largest.words} / ${largest.limit}${over ? `, ${over} over` : ''}`);
    }
    if (harness.unbudgetedAlwaysLoaded.length > 0) {
      const words = harness.unbudgetedAlwaysLoaded.reduce((sum, item) => sum + item.words, 0);
      lines.push(`  note: ${harness.unbudgetedAlwaysLoaded.length} agent steering files (${words} words) also load every turn and are not budgeted`);
    }
  }
  return lines.join('\n');
}
