import { homedir } from 'node:os';
import { join } from 'node:path';
import { claudeTotals, summarizeClaudeSessions } from '../../core/usage/claude-code.mjs';
import { retrievalSavings } from '../../core/brain/retrieval-usage.mjs';
import { collectUsage } from '../../core/usage/collect.mjs';
import { aggregateUsage, readLedger, readLedgerReport } from '../../core/usage/ledger.mjs';
import { formatWhatif, usageWhatif } from '../../core/usage/whatif.mjs';
import { agentsReport, formatAgentsReport } from '../../core/usage/agents-report.mjs';
import { claudeCodeModel } from '../../adapters/claude-code/tools.mjs';
import { TIERS, availableModels, readModelsConfig, resolveModel } from '../../core/config/models.mjs';
import { withPackModels } from '../../core/config/pack-models.mjs';
import { cairnHome } from '../../core/install/state.mjs';
import { installPackNames, selectedPackModels } from '../../core/packs.mjs';
import {
  diffSnapshots, formatDiff, formatSnapshot, listSnapshots, normalizeSurfaces, readSnapshot, resolveSnapshot,
  takeSnapshot, writeSnapshot,
} from '../../core/usage/probe.mjs';

function sinceDate(value) {
  if (value === undefined) return new Date(0);
  const duration = /^(\d+)d$/i.exec(value);
  if (duration) return new Date(Date.now() - Number(duration[1]) * 86400000);
  if (/^\d+$/.test(value)) return new Date(Date.now() - Number(value) * 86400000);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error(`Invalid --since value: ${value}`);
  return date;
}

function parseOptions(options, allowed) {
  const result = { json: false };
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (option === '--json') result.json = true;
    else if (option in allowed) {
      result[allowed[option]] = options[++index];
      if (result[allowed[option]] === undefined) throw new Error(`${option} requires a value`);
    } else throw new Error(`Unknown usage option: ${option}`);
  }
  return result;
}

function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function paths(env = process.env) {
  const usageDir = env.CAIRN_USAGE_DIR ?? join(homedir(), '.cairn', 'usage');
  return {
    copilot: env.CAIRN_COPILOT_SESSIONS ?? join(homedir(), '.copilot', 'session-state'),
    kiro: env.CAIRN_KIRO_SESSIONS ?? join(homedir(), '.kiro', 'sessions'),
    claudeCode: env.CAIRN_CLAUDE_PROJECTS ?? join(homedir(), '.claude', 'projects'),
    ledger: env.CAIRN_USAGE_LEDGER ?? join(usageDir, 'ledger.jsonl'),
  };
}

function collect(options) {
  const parsed = parseOptions(options, { '--since': 'since' });
  const sourcePaths = paths();
  const since = sinceDate(parsed.since);
  const result = collectUsage({ copilotRoot: sourcePaths.copilot, kiroRoot: sourcePaths.kiro, claudeRoot: sourcePaths.claudeCode, ledgerPath: sourcePaths.ledger, since });
  const report = {
    scanned: result.scanned,
    added: result.added,
    total: result.total,
    ledger: sourcePaths.ledger,
    sources: result.sources,
    migration: result.migration,
    notes: result.notes,
  };
  if (parsed.json) printJson(report);
  else {
    process.stdout.write(`Collected ${report.scanned} usage row(s); added ${report.added}.\n`);
    process.stdout.write(`Ledger: ${report.ledger}\n`);
    for (const note of report.notes) process.stdout.write(`Note: ${note}\n`);
  }
  return 0;
}

function formatClaudeSessions({ totals, sessions }) {
  const t = totals.tokens;
  const lines = [
    `Claude Code (tokens, exact): ${totals.sessions} session(s), ${t.total} tokens (input ${t.input}, output ${t.output}, cache writes ${t.cache_write}; cache reads ${t.cache_read} apart), ${totals.subagents} sub-agent(s), Cairn agents in ${totals.cairn_sessions} session(s)`,
  ];
  for (const s of sessions) {
    const extra = s.subagents_unattributed ? ` + ${s.subagents_unattributed} sub-agent reply(ies) without an id` : '';
    lines.push(`  ${s.session_id} ${s.first_ts.slice(0, 10)}: ${s.tokens.total} tokens, ${s.models.join(', ')}, ${s.subagents} sub-agent(s)${extra}${s.cairn ? `, Cairn: ${s.cairn_agents.join(', ')}` : ''}`);
  }
  return `${lines.join('\n')}\n`;
}

function report(options) {
  const parsed = parseOptions(options, { '--by': 'by' });
  const by = parsed.by ?? 'day';
  if (!['day', 'model', 'tool'].includes(by)) {
    throw new Error(`Unknown report group: ${by}`);
  }
  const rows = readLedger(paths().ledger);
  const groups = aggregateUsage(rows, by);
  const note = 'Native units are kept separate; no currency conversion is inferred.';
  const sessions = summarizeClaudeSessions(rows);
  const claudeCode = { unit: 'token', exact: true, totals: claudeTotals(sessions), sessions };
  if (parsed.json) printJson({ schema: 'cairn.usage-report/1', by, note, groups, claudeCode });
  else {
    process.stdout.write(`${note}\n`);
    for (const group of groups) {
      const costs = Object.entries(group.cost).map(([unit, cost]) => `${cost} ${unit}`).join(', ');
      process.stdout.write(`${group.key}: ${costs || '0'}${group.cache_hit_rate !== undefined ? ` (prompt cache hit ${Math.round(group.cache_hit_rate * 100)} %)` : ''}\n`);
    }
    if (groups.length === 0) process.stdout.write('No usage collected.\n');
    if (sessions.length > 0) process.stdout.write(formatClaudeSessions(claudeCode));
  }
  return 0;
}

function savings(options) {
  const parsed = parseOptions(options, { '--days': 'days' });
  const days = parsed.days === undefined ? 30 : Number(parsed.days);
  if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error('usage savings --days must be an integer from 1 to 3650');
  const result = retrievalSavings({ days });
  if (parsed.json) {
    printJson(result);
    return 0;
  }
  const { measured, notMeasurable } = result;
  const lines = [`Brain savings, last ${days} day(s), estimate: ${result.questions} question(s) to the brain, ${result.answered} answered from it.`];
  if (!result.exists) lines.push(`No retrieval ledger yet (${result.ledger}). Brain ask and search write it.`);
  if (measured.questions > 0) {
    lines.push(`Measured on ${measured.questions} question(s): ${measured.tokensServed} tokens served, ${measured.tokensOfSources} tokens in the full source notes, about ${measured.tokensAvoided} tokens avoided${measured.ratio ? ` (answers ${measured.ratio}x smaller)` : ''}.`);
    if (measured.sourcesUnreadable > 0) lines.push(`${measured.sourcesUnreadable} source note(s) could not be read and count as 0 (the estimate is low).`);
  }
  if (notMeasurable.questions > 0) lines.push(`Not measurable: ${notMeasurable.questions} question(s) (${notMeasurable.tokensServed} tokens served)${notMeasurable.stillWritten ? `: ${notMeasurable.reason}` : ' recorded before source note sizes were kept'}.`);
  if (result.invalidRows > 0) lines.push(`${result.invalidRows} invalid ledger line(s) skipped.`);
  lines.push(`Method: ${result.method}`);
  process.stdout.write(`${lines.join('\n')}\n`);
  return 0;
}

// `cairn usage whatif`: Claude Code tokens of the window, priced with the model that ran and with another
// one, from the price blocks of the model catalogues. An estimate; "no price" without a price block.
function whatif(options, env = process.env) {
  const parsed = parseOptions(options, { '--days': 'days', '--tier': 'tier', '--model': 'model', '--home': 'home' });
  const days = parsed.days === undefined ? 30 : Number(parsed.days);
  if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error('usage whatif --days must be an integer from 1 to 3650');
  if (parsed.tier !== undefined && parsed.model !== undefined) throw new Error('usage whatif takes --tier or --model, not both');
  if (parsed.tier !== undefined && !TIERS.includes(parsed.tier)) throw new Error(`usage whatif --tier must be ${TIERS.join(', ')}`);
  const home = cairnHome(parsed.home, env);
  const ledger = env.CAIRN_USAGE_LEDGER ?? join(env.CAIRN_USAGE_DIR ?? join(home, 'usage'), 'ledger.jsonl');
  const rendered = withPackModels(readModelsConfig({ home }), selectedPackModels(installPackNames({ home })));
  const catalogue = availableModels('claude-code', rendered) ?? [];
  let target = null;
  if (parsed.model !== undefined) target = { model: parsed.model, source: 'model' };
  else if (parsed.tier !== undefined) {
    // The model Claude Code renders for the tier: the tier mapping, else Claude Code's alias for it.
    const model = resolveModel('claude-code', null, parsed.tier, rendered).model ?? claudeCodeModel(parsed.tier, null);
    target = { model, source: 'tier', tier: parsed.tier };
  }
  const { rows, invalid } = readLedgerReport(ledger);
  const result = { ...usageWhatif({ rows, catalogue, target, days }), ledger, invalidRows: invalid };
  if (parsed.json) printJson(result);
  else process.stdout.write(`${formatWhatif(result)}${invalid ? `${invalid} unreadable ledger line(s) skipped.\n` : ''}`);
  return 0;
}

const PROBE_HELP = 'cairn usage probe <snapshot|diff [<before>] [<after>|now]> [--surface copilot-app|vscode-chat|vscode-agent|copilot-cli|kiro|all] [--days N] [--json]';

function probeRoots(env = process.env) {
  const home = homedir();
  const fallback = process.platform === 'darwin' ? join(home, 'Library', 'Application Support') : join(home, '.config');
  return {
    home,
    appData: env.APPDATA ?? fallback,
    localAppData: env.LOCALAPPDATA ?? fallback,
  };
}

function probeDir(env = process.env) {
  return join(env.CAIRN_USAGE_DIR ?? join(homedir(), '.cairn', 'usage'), 'probe');
}

function parseProbe(options) {
  const parsed = { json: false, positional: [] };
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (option === '--json') parsed.json = true;
    else if (option === '--surface' || option === '--days') {
      const value = options[++index];
      if (value === undefined || value.startsWith('--')) throw new Error(`${option} requires a value`);
      parsed[option.slice(2)] = value;
    } else if (option.startsWith('--')) throw new Error(`Unknown usage probe option: ${option}`);
    else parsed.positional.push(option);
  }
  const [mode, ...refs] = parsed.positional;
  if (mode !== 'snapshot' && mode !== 'diff') throw new Error(`Usage: ${PROBE_HELP}`);
  if (mode === 'snapshot' && refs.length > 0) throw new Error(`Unexpected argument: ${refs[0]}`);
  if (refs.length > 2) throw new Error(`Usage: ${PROBE_HELP}`);
  const days = parsed.days === undefined ? 7 : Number(parsed.days);
  if (!Number.isFinite(days) || days <= 0) throw new Error(`Invalid --days value: ${parsed.days}`);
  return { mode, refs, json: parsed.json, surfaces: normalizeSurfaces(parsed.surface), days };
}

function probe(options) {
  const parsed = parseProbe(options);
  const dir = probeDir();
  const snap = () => takeSnapshot({ ...probeRoots(), surfaces: parsed.surfaces, recentDays: parsed.days });
  if (parsed.mode === 'snapshot') {
    const snapshot = snap();
    const path = writeSnapshot(dir, snapshot);
    if (parsed.json) printJson({ path, ...snapshot });
    else process.stdout.write(formatSnapshot(snapshot, path));
    return 0;
  }
  const [beforeRef, afterRef = 'now'] = parsed.refs;
  const beforePath = beforeRef ? resolveSnapshot(dir, beforeRef) : listSnapshots(dir).at(-1);
  if (!beforePath) throw new Error(`No probe snapshot in ${dir}; run: cairn usage probe snapshot`);
  const before = readSnapshot(beforePath);
  let afterPath;
  let after;
  if (afterRef === 'now') {
    after = snap();
    afterPath = writeSnapshot(dir, after);
  } else {
    afterPath = resolveSnapshot(dir, afterRef);
    after = readSnapshot(afterPath);
  }
  const diff = diffSnapshots(before, after, { surfaces: parsed.surfaces });
  if (parsed.json) printJson({ beforePath, afterPath, ...diff });
  else process.stdout.write(`Before: ${beforePath}\nAfter: ${afterPath}\n${formatDiff(diff)}`);
  return 0;
}

// `cairn usage agents [--since 30d] [--explain] [--json]`: why sessions land under an agent or the default chat.
function agents(options) {
  const explain = options.includes('--explain');
  const parsed = parseOptions(options.filter((option) => option !== '--explain'), { '--since': 'since' });
  const sourcePaths = paths();
  const since = parsed.since === undefined ? new Date(Date.now() - 30 * 86400000) : sinceDate(parsed.since);
  const result = agentsReport({ roots: { copilot: sourcePaths.copilot, claudeCode: sourcePaths.claudeCode, kiro: sourcePaths.kiro }, since, explain });
  if (parsed.json) printJson(result);
  else process.stdout.write(formatAgentsReport(result));
  return 0;
}

export function runUsage(args = []) {
  const [subcommand, ...options] = args;
  try {
    if (subcommand === 'collect') return collect(options);
    if (subcommand === 'report') return report(options);
    if (subcommand === 'probe') return probe(options);
    if (subcommand === 'savings') return savings(options);
    if (subcommand === 'whatif') return whatif(options);
    if (subcommand === 'agents') return agents(options);
    throw new Error(`Unknown usage command: ${subcommand ?? ''}`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
}
