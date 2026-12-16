// `cairn showcase`: a folder to drop into a presentation. The key numbers (usage per tool in its own
// unit, brain notes, questions answered, the savings estimate, the quality gates), each with its unit,
// the command it comes from and its date, plus the team graph, the brain map and the brain timeline as
// Mermaid. Every number comes from the function the named command uses; nothing is recomputed here
// beyond picking rows in the window. Brain content crosses the public/internal ceiling only (brain map
// and timeline enforce it). A number Cairn has no data for says "no data", with the reason.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { teamDiagram, teamGraph } from '../agents/graph.mjs';
import { findVault, loadVaultConfig } from '../brain/config.mjs';
import { brainDiagram, brainMap, mapOmissions } from '../brain/map.mjs';
import { retrievalLedgerPath, retrievalSavings } from '../brain/retrieval-usage.mjs';
import { buildTimeline, timelineMermaid, timelineNotices } from '../brain/timeline.mjs';
import { toMermaid } from '../diagram/render.mjs';
import { cairnHome } from '../install/state.mjs';
import { withPacksHome } from '../packs.mjs';
import { latestResultFile } from '../transcripts/run.mjs';
import { claudeTotals, summarizeClaudeSessions } from '../usage/claude-code.mjs';
import { readLedgerReport } from '../usage/ledger.mjs';
import { parseJson } from '../fs/json.mjs';

export const SHOWCASE_SCHEMA = 'cairn.showcase/1';
export const SHOWCASE_FILES = Object.freeze(['README.md', 'numbers.json', 'team.mmd', 'brain-map.mmd', 'timeline.mmd']);
export const DEFAULT_DAYS = 30;
const DAY = 86_400_000;
// Display units: Copilot's nano AIU are shown as AIU (the unit people know); the others as recorded.
const DISPLAY = { nano_aiu: { unit: 'AIU', factor: 1e-9 }, token: { unit: 'tokens', factor: 1 }, credit: { unit: 'credits', factor: 1 } };

export function localDay(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** The number as README.md shows it: whole numbers grouped by thousands, others with 2 decimals. */
export function formatNumber(value) {
  if (value === null || value === undefined) return 'no data';
  const rounded = Number.isInteger(value) ? value : Math.round(value * 100) / 100;
  return rounded.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function number(id, label, value, unit, source, date, extra = {}) {
  return { id, label, value, unit, source, date, ...extra };
}
const noData = (id, label, unit, source, date, reason) => number(id, label, null, unit, source, date, { reason });

/** Where the usage and retrieval ledgers of a Cairn home are, with the same variables as `cairn usage`. */
export function showcasePaths(root, env = process.env) {
  const usageDir = env.CAIRN_USAGE_DIR ?? join(root, 'usage');
  return {
    ledger: env.CAIRN_USAGE_LEDGER ?? join(usageDir, 'ledger.jsonl'),
    retrievalEnv: { ...env, CAIRN_USAGE_DIR: usageDir },
  };
}

// Usage per tool in the window, each tool in its own unit: Claude Code through the same session
// summary as `cairn usage report`, the others by unit. Never added across tools or units.
function usageNumbers(ledger, since, day, days) {
  const source = `cairn usage report --by tool (last ${days} days)`;
  if (!existsSync(ledger)) return { tools: [], numbers: [noData('usage', 'Usage', null, 'cairn usage collect', day, `no usage ledger at ${ledger}`)], sampleRows: 0, invalidRows: 0 };
  const { rows: all, invalid } = readLedgerReport(ledger);
  const rows = all.filter((row) => new Date(row.ts).getTime() >= since.getTime());
  const byTool = new Map();
  for (const row of rows) {
    if (!byTool.has(row.tool)) byTool.set(row.tool, []);
    byTool.get(row.tool).push(row);
  }
  const numbers = [];
  const tools = [];
  for (const [tool, list] of [...byTool.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const sessions = new Set(list.map((row) => row.parent_session_id ?? row.session_id)).size;
    const entry = { tool, sessions, units: {} };
    numbers.push(number(`usage.${tool}.sessions`, `${tool} sessions`, sessions, 'sessions', source, day));
    if (tool === 'claude-code') {
      const totals = claudeTotals(summarizeClaudeSessions(list));
      entry.units.tokens = totals.tokens.total;
      entry.claudeCode = totals;
      numbers.push(number(`usage.${tool}.tokens`, `${tool} tokens (input + cache writes + output)`, totals.tokens.total, 'tokens', source, day, { exact: true }));
      numbers.push(number(`usage.${tool}.cache_read`, `${tool} cache reads (apart)`, totals.tokens.cache_read, 'tokens', source, day, { exact: true }));
      for (const row of list) if (row.unit !== 'token') entry.otherUnits = (entry.otherUnits ?? 0) + 1;
    } else {
      const units = {};
      for (const row of list) units[row.unit] = (units[row.unit] ?? 0) + (Number(row.cost_native) || 0);
      for (const [unit, total] of Object.entries(units).sort(([a], [b]) => a.localeCompare(b))) {
        const display = DISPLAY[unit] ?? { unit, factor: 1 };
        const value = Math.round(total * display.factor * 100) / 100;
        entry.units[display.unit] = value;
        numbers.push(number(`usage.${tool}.${display.unit}`, `${tool} ${display.unit}`, value, display.unit, source, day));
      }
    }
    tools.push(entry);
  }
  if (tools.length === 0) numbers.push(noData('usage', 'Usage', null, source, day, `no usage row in the last ${days} days`));
  return { tools, numbers, sampleRows: rows.filter((row) => row.sample === true).length, invalidRows: invalid };
}

function brainNumbers(vault, day) {
  const source = 'cairn brain map --json';
  if (!vault) return { map: null, numbers: [noData('brain.notes', 'Brain notes (public and internal)', 'notes', source, day, 'no brain vault found (--vault, CAIRN_BRAIN or the vault in config.json)')] };
  const map = brainMap(vault, { id: 'own' });
  return {
    map,
    numbers: [
      number('brain.notes', 'Brain notes (public and internal)', map.total.notes, 'notes', source, day),
      number('brain.links', 'Links between those notes', map.total.edges, 'links', source, day),
      number('brain.withheld', 'Notes above internal, not shown or counted above', map.withheld.notes, 'notes', source, day),
    ],
  };
}

function savingsNumbers(savings, day, days) {
  const source = `cairn usage savings --days ${days}`;
  const base = { estimate: true, method: savings.method };
  if (!savings.exists) {
    const reason = `no retrieval ledger yet (${savings.ledger}); brain ask and search write it`;
    return [
      noData('brain.questions', 'Questions asked to the brain', 'questions', source, day, reason),
      noData('brain.answered', 'Questions answered from the brain', 'questions', source, day, reason),
      noData('savings.tokensAvoided', 'Tokens the brain avoided (estimate)', 'tokens', source, day, reason),
    ];
  }
  return [
    number('brain.questions', 'Questions asked to the brain', savings.questions, 'questions', source, day),
    number('brain.answered', 'Questions answered from the brain', savings.answered, 'questions', source, day),
    savings.measured.questions > 0
      ? number('savings.tokensAvoided', 'Tokens the brain avoided (estimate)', savings.measured.tokensAvoided, 'tokens', source, day,
        { ...base, measuredQuestions: savings.measured.questions, ratio: savings.measured.ratio })
      : noData('savings.tokensAvoided', 'Tokens the brain avoided (estimate)', 'tokens', source, day,
        savings.notMeasurable.questions > 0 ? `${savings.notMeasurable.questions} question(s) recorded before source sizes were kept` : 'no measurable question in the window'),
  ];
}

function gateNumbers(root, day) {
  const source = 'cairn eval baseline';
  const file = latestResultFile(root, 'baseline');
  if (!file) {
    return [
      noData('gates.g1', 'Quality gate G1, cost per session', 'verdict', source, day, 'no baseline report saved yet'),
      noData('gates.g2', 'Quality gate G2, behaviour', 'verdict', source, day, 'no baseline report saved yet'),
    ];
  }
  let result;
  try {
    result = parseJson(readFileSync(file, 'utf8'));
  } catch (error) {
    return [noData('gates', 'Quality gates', 'verdict', source, day, `${file} could not be read (${error.message})`)];
  }
  const at = typeof result.generated === 'string' ? result.generated.slice(0, 10) : day;
  return [
    number('gates.g1', 'Quality gate G1, cost per session', result.gates?.g1?.verdict ?? null, 'verdict', source, at, result.gates?.g1?.verdict ? {} : { reason: 'no verdict in the report' }),
    number('gates.g2', 'Quality gate G2, behaviour', result.gates?.g2?.verdict ?? null, 'verdict', source, at, result.gates?.g2?.verdict ? {} : { reason: 'no verdict in the report' }),
  ];
}

const comment = (text) => `%% ${String(text).replace(/\r?\n/g, ' ')}\n`;

function brainName(vault) {
  try {
    return loadVaultConfig(vault).vault_id ?? 'brain';
  } catch {
    return 'brain';
  }
}

/**
 * Everything the showcase writes, without writing it.
 * @returns {{schema, generated, day, days, home, vault, numbers: object[], usage, savings, notes: string[], files: Record<string,string>}}
 */
export function buildShowcase({ home, vault, days = DEFAULT_DAYS, now = new Date(), env = process.env } = {}) {
  if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error('--days must be an integer from 1 to 3650');
  const root = cairnHome(home, env);
  const day = localDay(now);
  const since = new Date(now.getTime() - days * DAY);
  const paths = showcasePaths(root, env);
  const brain = vault ? resolve(vault) : findVault(process.cwd(), { ...env, CAIRN_HOME: root });
  const notes = [];
  const guard = (label, build, fallback) => {
    try {
      return build();
    } catch (error) {
      notes.push(`${label}: ${error.message}`);
      return fallback(error);
    }
  };

  const usage = guard('usage', () => usageNumbers(paths.ledger, since, day, days),
    (error) => ({ tools: [], numbers: [noData('usage', 'Usage', null, 'cairn usage report --by tool', day, error.message)], sampleRows: 0, invalidRows: 0 }));
  if (usage.sampleRows > 0) notes.push(`${usage.sampleRows} usage row(s) are sample data from cairn demo, not real use.`);
  if (usage.invalidRows > 0) notes.push(`${usage.invalidRows} unreadable usage ledger line(s) skipped.`);
  const brainPart = guard('brain', () => brainNumbers(brain, day),
    (error) => ({ map: null, numbers: [noData('brain.notes', 'Brain notes (public and internal)', 'notes', 'cairn brain map --json', day, error.message)] }));
  const savings = retrievalSavings({ days, path: retrievalLedgerPath(paths.retrievalEnv), now });
  if (savings.invalidRows > 0) notes.push(`${savings.invalidRows} unreadable retrieval ledger line(s) skipped.`);
  const gates = guard('quality gates', () => gateNumbers(root, day), (error) => [noData('gates', 'Quality gates', 'verdict', 'cairn eval baseline', day, error.message)]);

  const files = {};
  files['team.mmd'] = guard('team graph', () => {
    const graph = withPacksHome(root, () => teamGraph({ home: root }));
    let text = toMermaid(teamDiagram(graph));
    for (const { pack, rules } of graph.packs.skipped) {
      notes.push(`team graph: pack ${pack} is enabled but not loaded (${rules.join(', ')}); its roles are not in the graph.`);
      text += comment(`pack ${pack} is enabled but not loaded; its roles are not shown`);
    }
    if (!graph.coordinator) {
      notes.push('team graph: no coordinator is loaded; the graph has no dispatch edges.');
      text += comment('no coordinator is loaded; no dispatch edges');
    }
    return text;
  }, (error) => comment(`no data: team graph failed (${error.message})`));
  // What the map leaves out is in its title already; it goes to the notes too, so it is never missed.
  if (brainPart.map && mapOmissions(brainPart.map)) notes.push(`brain map: ${mapOmissions(brainPart.map)}.`);
  files['brain-map.mmd'] = brainPart.map ? toMermaid(brainDiagram(brainPart.map)) : comment('no data: no brain vault found');
  files['timeline.mmd'] = brain ? guard('timeline', () => {
    const timeline = buildTimeline(brain, {});
    const notices = timelineNotices(timeline);
    for (const notice of notices) notes.push(`timeline: ${notice}`);
    return `${timelineMermaid(timeline, { title: `${brainName(brain)} history` })}${notices.map(comment).join('')}`;
  }, (error) => comment(`no data: timeline failed (${error.message})`)) : comment('no data: no brain vault found');

  const numbers = [...usage.numbers, ...brainPart.numbers, ...savingsNumbers(savings, day, days), ...gates];
  const result = {
    schema: SHOWCASE_SCHEMA,
    generated: now.toISOString(),
    day,
    days,
    home: root,
    vault: brain ?? null,
    classes: ['public', 'internal'],
    numbers,
    usage: { ledger: paths.ledger, tools: usage.tools, note: 'Each tool in its own unit: tokens, AIU and credits are never added together or converted to money.' },
    savings: { estimate: true, method: savings.method, ledger: savings.ledger, exists: savings.exists },
    notes,
  };
  files['numbers.json'] = `${JSON.stringify(result, null, 2)}\n`;
  files['README.md'] = showcaseReadme(result);
  return { ...result, files };
}

const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

/** README.md: one table of numbers, each with unit, source command and date; then the method lines and notes. */
export function showcaseReadme(result) {
  const lines = [
    '# Cairn showcase',
    '',
    `Made by \`cairn showcase\` on ${result.day}, over the last ${result.days} days. Every number names the command that gives it, so anyone can check it.`,
    '',
    '| What | Value | Unit | Source | Date |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const item of result.numbers) {
    const value = item.value === null ? `no data (${item.reason})` : typeof item.value === 'number' ? formatNumber(item.value) : item.value;
    lines.push(`| ${cell(item.label)}${item.estimate ? ' (estimate)' : ''} | ${cell(value)} | ${cell(item.unit ?? '')} | \`${cell(item.source)}\` | ${item.date} |`);
  }
  lines.push('', `Usage: ${result.usage.note}`);
  lines.push('', `Savings method: ${result.savings.method}`);
  lines.push('', `Brain content: only notes labelled ${result.classes.join(' or ')} are counted or drawn; the rest is withheld and counted.`);
  lines.push('', '## Diagrams', '', '- `team.mmd`: the team (`cairn team graph`)', '- `brain-map.mmd`: the brain map (`cairn brain map`)', '- `timeline.mmd`: the brain history (`cairn brain timeline`)', '- `numbers.json`: the numbers above, for scripts');
  if (result.notes.length) {
    lines.push('', '## Notes', '');
    for (const note of result.notes) lines.push(`- ${note}`);
  }
  return `${lines.join('\n')}\n`;
}

/** Writes the showcase into `out` (a new or empty folder). Refuses a folder that has files. */
export function writeShowcase(showcase, out) {
  const dir = resolve(out);
  if (existsSync(dir) && readdirSync(dir).length > 0) throw new Error(`Refused: ${dir} is not empty. Give a new or empty folder (--out).`);
  mkdirSync(dir, { recursive: true });
  const written = [];
  for (const name of SHOWCASE_FILES) {
    writeFileSync(join(dir, name), showcase.files[name], 'utf8');
    written.push(join(dir, name));
  }
  return { dir, written };
}
