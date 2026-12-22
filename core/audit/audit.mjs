import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { readCopilotSessions } from '../transcripts/copilot.mjs';
import { readClaudeSessions } from '../transcripts/claude-code.mjs';
import { readKiroSessions } from '../transcripts/kiro.mjs';
import { safeHomePath } from '../security/home-path.mjs';
import { installPackNames } from '../packs.mjs';
import { collectBeforeReport, formatCollect } from '../usage/collect.mjs';
import { defaultRoots } from '../transcripts/replay.mjs';
import { auditBudgets } from './checks/budgets.mjs';
import { auditCost } from './checks/cost.mjs';
import { auditDrift } from './checks/drift.mjs';
import { auditDuplicates } from './checks/duplicates.mjs';
import { auditReplay } from './checks/replay.mjs';
import { auditKiroSteering } from './checks/steering.mjs';
import { auditUnused } from './checks/unused.mjs';
import { notRun } from './finding.mjs';
import { inventory } from './inventory.mjs';
import { parseJson } from '../fs/json.mjs';
import { readIgnoredTools } from '../tools/ignored.mjs';

export const AUDIT_SCHEMA = 'cairn.audit/1';
const DAY = 86400000;

export const latestAuditPath = (home) => join(resolve(home), 'audit', 'latest.json');

export function defaultLedgerPath(home, env = process.env) {
  return env.CAIRN_USAGE_LEDGER ?? join(resolve(home), 'usage', 'ledger.jsonl');
}

// The tools the install manifest holds files for, without the ones switched off in Setup: a tool Cairn is not
// set up in costs nothing, so its files are not audited. Null (every tool) before the first install.
function installedTools(home) {
  try {
    const manifest = parseJson(readFileSync(join(home, 'rendered', 'install', 'manifest.json'), 'utf8'));
    const ids = new Set((manifest.files ?? []).map(({ adapter }) => adapter).filter(Boolean));
    for (const id of readIgnoredTools({ home })) ids.delete(id);
    return ids.size > 0 ? [...ids].sort() : null;
  } catch {
    return null;
  }
}

// A check that throws is reported as not-run with the error, never dropped.
async function guarded(check, action) {
  try {
    return await action();
  } catch (error) {
    return notRun(check, `check failed: ${error.message}`);
  }
}

/**
 * Deterministic audit, no model calls. Output holds names, counts, file names and
 * session ids only; message text never leaves the transcript reader.
 */
export async function runAudit({ home, packs, adapters, days = 30, now = new Date(), roots = defaultRoots(), ledgerPath, usageCollect = null }) {
  const root = resolve(home);
  const since = new Date(now.getTime() - days * DAY);
  const items = inventory({ home: root, packs });
  // An unreadable transcript root turns the checks that need it into not-run, never a crashed audit.
  let transcripts = null;
  let transcriptError = null;
  try {
    transcripts = readCopilotSessions({ root: roots.copilot, since });
  } catch (error) {
    transcriptError = `Copilot transcripts at ${roots.copilot} could not be read: ${error.code ?? error.message}`;
  }
  let kiro = null;
  let kiroError = null;
  try {
    kiro = readKiroSessions({ root: roots.kiro, since });
  } catch (error) {
    kiroError = `Kiro transcripts at ${roots.kiro} could not be read: ${error.code ?? error.message}`;
  }
  // Claude Code transcripts feed the cost check only (dispatch counts beside each hot spot); an
  // unreadable root leaves Claude Code sessions without transcript data, as when no root is set.
  let claude = null;
  try {
    claude = roots.claudeCode ? readClaudeSessions({ root: roots.claudeCode, since }) : null;
  } catch {
    claude = null;
  }
  // Installed Kiro steering lives beside the sessions root: ~/.kiro/steering.
  const steeringDir = roots.kiroSteering ?? join(dirname(roots.kiro), 'steering');
  const checks = [
    await guarded('budgets', () => auditBudgets({ home: root, packs, adapters, installed: installedTools(root) })),
    transcriptError
      ? notRun('unused', transcriptError, { harness: 'copilot' })
      : await guarded('unused', () => auditUnused({ items, transcripts, days })),
    kiroError
      ? notRun('unused', kiroError, { harness: 'kiro' })
      : await guarded('unused', () => auditUnused({ items, transcripts: kiro, days, harness: 'kiro' })),
    kiroError
      ? notRun('steering', kiroError, { harness: 'kiro' })
      : await guarded('steering', () => auditKiroSteering({ transcripts: kiro, steeringDir, days })),
    await guarded('duplicates', () => auditDuplicates({ items })),
    await guarded('drift', () => auditDrift({ home: root })),
    await guarded('replay', () => auditReplay({ home: root })),
    transcriptError
      ? notRun('cost', transcriptError)
      : await guarded('cost', () => auditCost({ ledgerPath: ledgerPath ?? defaultLedgerPath(root), since, days,
        transcripts: {
          sessions: [...transcripts.sessions, ...(kiro?.sessions ?? []), ...(claude?.sessions ?? [])],
          read: ['copilot', ...(kiro ? ['kiro'] : []), ...(claude ? ['claude-code'] : [])],
        } })),
  ];
  const findings = checks.flatMap((check) => check.findings);
  return {
    schema: AUDIT_SCHEMA,
    generated: now.toISOString(),
    days,
    since: since.toISOString(),
    ...(usageCollect ? { usageCollect } : {}),
    packs: [...packs].sort(),
    checks: checks.map(({ findings: list, ...check }) => ({ ...check, findings: list.length })),
    notRun: checks.filter(({ status }) => status === 'not-run')
      .map(({ check, harness, reason }) => ({ check, ...(harness ? { harness } : {}), reason })),
    counts: {
      warn: findings.filter(({ severity }) => severity === 'warn').length,
      info: findings.filter(({ severity }) => severity === 'info').length,
    },
    findings,
  };
}

export function writeLatestAudit(home, result) {
  const path = safeHomePath(home, latestAuditPath(home));
  mkdirSync(dirname(path), { recursive: true });
  const temporary = safeHomePath(home, `${path}.tmp-${process.pid}`);
  writeFileSync(temporary, `${JSON.stringify(result, null, 2)}\n`);
  renameSync(temporary, path);
  return path;
}

export function readLatestAudit(home) {
  const path = latestAuditPath(home);
  if (!existsSync(path)) return null;
  return parseJson(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
}

/**
 * What `cairn audit` does: collect usage into the ledger the cost check reads (unless
 * `collect` is false), run the audit for the enabled packs and save it as latest.json.
 */
export async function auditAndSave({ home, adapters, days = 30, now = new Date(), roots = defaultRoots(), ledgerPath, collect = true }) {
  const root = resolve(home);
  const ledger = ledgerPath ?? defaultLedgerPath(root);
  const usageCollect = collectBeforeReport({ skip: !collect, copilotRoot: roots.copilot, kiroRoot: roots.kiro, claudeRoot: roots.claudeCode ?? null, ledgerPath: ledger,
    since: new Date(now.getTime() - days * DAY) });
  const result = await runAudit({ home: root, packs: installPackNames({ home: root }), adapters, days, now, ledgerPath: ledger, roots, usageCollect });
  return { result, file: writeLatestAudit(root, result) };
}

const MAX_TEXT_FINDINGS = 15;

export function formatAudit(result, file) {
  const lines = [`Audit: last ${result.days} day(s) since ${result.since.slice(0, 10)}; packs: ${result.packs.join(', ') || '(none)'}`];
  if (result.usageCollect) lines.push(formatCollect(result.usageCollect));
  lines.push('');
  for (const check of result.checks) {
    const label = `${check.check}${check.harness ? ` (${check.harness})` : ''}`;
    lines.push(`  ${label.padEnd(20)} ${check.status.padEnd(8)} ${check.status === 'ran' ? `${check.findings} finding(s)` : check.reason}`);
    const zero = check.summary?.zeroUsage ?? [];
    if (zero.length > 0) lines.push(`  ${''.padEnd(29)} zeroUsage: ${zero.length} session(s) with shutdown totals all 0, out of the ledger coverage: ${zero.slice(0, 5).join(', ')}${zero.length > 5 ? `, ${zero.length - 5} more in --json` : ''}`);
  }
  for (const check of result.checks.filter(({ findings }) => findings > 0)) {
    // Checks that run per harness (unused) keep their findings apart by evidence.harness.
    const own = result.findings.filter((item) => item.check === check.check
      && (!check.harness || (item.evidence?.harness ?? check.harness) === check.harness));
    lines.push('', `${check.check}${check.harness ? ` (${check.harness})` : ''}:`);
    for (const item of own.slice(0, MAX_TEXT_FINDINGS)) lines.push(`  ${item.severity.padEnd(4)}  ${item.id}  ${item.rule}  ${item.message}`);
    if (own.length > MAX_TEXT_FINDINGS) lines.push(`  ... ${own.length - MAX_TEXT_FINDINGS} more in --json or ${file ?? 'the saved audit'}`);
  }
  lines.push('', `${result.counts.warn} warning(s), ${result.counts.info} info; ${result.notRun.length} check(s) not run.`);
  if (file) lines.push(`Saved: ${file}`);
  return lines.join('\n');
}
