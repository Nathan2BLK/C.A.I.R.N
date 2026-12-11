import { join, relative, resolve, sep } from 'node:path';
import { withPacksHome } from '../packs.mjs';

// Word budgets from design PH-10 §2. Advisory limits report as info and never block.
export const BUDGETS = Object.freeze({
  alwaysLoaded: 1850,
  instructions: 600,
  coordinator: 1000,
  agent: 700,
  skill: 1500,
  packAddition: 200,
});
// The base pack owns the instructions and coordinator; other packs get the per-pack addition budget.
export const BASE_PACK = 'core';
export const BUDGET_HARNESSES = ['copilot', 'kiro'];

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
    const value = JSON.parse(content);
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
  if (layout.instructions.test(file)) return { kind: 'instructions', words, limit: BUDGETS.instructions };
  if (layout.coordinator.test(file)) return { kind: 'coordinator', words, limit: BUDGETS.coordinator };
  const agent = layout.agent.exec(file);
  if (agent) return { kind: 'agent', words, limit: agent[1] === 'coordinator' ? BUDGETS.coordinator : BUDGETS.agent };
  if (layout.skill.test(file)) return { kind: 'skill', words: countWords(body(content)), limit: BUDGETS.skill, advisory: true };
  return { kind: 'other', words, limit: null };
}

const status = (words, limit) => (limit === null ? 'unbudgeted' : words > limit ? 'over' : 'ok');

function measureRendered(harness, rendered) {
  return rendered.map(({ file, content }) => {
    const item = { file, ...classify(harness, file, content) };
    return { ...item, status: status(item.words, item.limit) };
  });
}

function alwaysLoadedWords(artifacts) {
  return artifacts
    .filter(({ kind }) => kind === 'instructions' || kind === 'coordinator')
    .reduce((sum, { words }) => sum + words, 0);
}

export async function measureBudget(options) {
  return withPacksHome(resolve(options.home), () => measureBudgetIn(options));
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
    const total = instructions.words + coordinator.words;

    // A pack's addition is how many always-loaded words disappear when it is left out.
    const packAdditions = [];
    for (const pack of selection.filter((name) => name !== BASE_PACK)) {
      try {
        const without = await renderHarness(adapter, root, selection.filter((name) => name !== pack));
        const words = total - alwaysLoadedWords(measureRendered(id, without));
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

    if (total > BUDGETS.alwaysLoaded) {
      finding('warn', 'budget-always-loaded', id, `Always-loaded total is ${total} words; budget ${BUDGETS.alwaysLoaded}.`);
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
      alwaysLoaded: { words: total, limit: BUDGETS.alwaysLoaded, status: status(total, BUDGETS.alwaysLoaded) },
      instructions,
      coordinator,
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
