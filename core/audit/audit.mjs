import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { readCopilotSessions } from '../transcripts/copilot.mjs';
import { safeHomePath } from '../security/home-path.mjs';
import { defaultRoots } from '../transcripts/replay.mjs';
import { auditBudgets } from './checks/budgets.mjs';
import { auditCost } from './checks/cost.mjs';
import { auditDrift } from './checks/drift.mjs';
import { auditDuplicates } from './checks/duplicates.mjs';
import { auditReplay } from './checks/replay.mjs';
import { auditUnused, kiroUnused } from './checks/unused.mjs';
import { notRun } from './finding.mjs';
import { inventory } from './inventory.mjs';

export const AUDIT_SCHEMA = 'cairn.audit/1';
const DAY = 86400000;

export const latestAuditPath = (home) => join(resolve(home), 'audit', 'latest.json');

export function defaultLedgerPath(home, env = process.env) {
  return env.CAIRN_USAGE_LEDGER ?? join(resolve(home), 'usage', 'ledger.jsonl');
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
export async function runAudit({ home, packs, adapters, days = 30, now = new Date(), roots = defaultRoots(), ledgerPath }) {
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
  const checks = [
    await guarded('budgets', () => auditBudgets({ home: root, packs, adapters })),
    transcriptError
      ? notRun('unused', transcriptError, { harness: 'copilot' })
      : await guarded('unused', () => auditUnused({ items, transcripts, days })),
    kiroUnused({ detected: existsSync(roots.kiro), root: roots.kiro }),
    await guarded('duplicates', () => auditDuplicates({ items })),
    await guarded('drift', () => auditDrift({ home: root })),
    await guarded('replay', () => auditReplay({ home: root })),
    transcriptError
      ? notRun('cost', transcriptError)
      : await guarded('cost', () => auditCost({ ledgerPath: ledgerPath ?? defaultLedgerPath(root), since, days, transcripts })),
  ];
  const findings = checks.flatMap((check) => check.findings);
  return {
    schema: AUDIT_SCHEMA,
    generated: now.toISOString(),
    days,
    since: since.toISOString(),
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
  return JSON.parse(readFileSync(path, 'utf8'));
}

const MAX_TEXT_FINDINGS = 15;

export function formatAudit(result, file) {
  const lines = [`Audit: last ${result.days} day(s) since ${result.since.slice(0, 10)}; packs: ${result.packs.join(', ') || '(none)'}`, ''];
  for (const check of result.checks) {
    const label = `${check.check}${check.harness ? ` (${check.harness})` : ''}`;
    lines.push(`  ${label.padEnd(20)} ${check.status.padEnd(8)} ${check.status === 'ran' ? `${check.findings} finding(s)` : check.reason}`);
  }
  for (const check of result.checks.filter(({ findings }) => findings > 0)) {
    const own = result.findings.filter((item) => item.check === check.check);
    lines.push('', `${check.check}:`);
    for (const item of own.slice(0, MAX_TEXT_FINDINGS)) lines.push(`  ${item.severity.padEnd(4)}  ${item.id}  ${item.rule}  ${item.message}`);
    if (own.length > MAX_TEXT_FINDINGS) lines.push(`  ... ${own.length - MAX_TEXT_FINDINGS} more in --json or ${file ?? 'the saved audit'}`);
  }
  lines.push('', `${result.counts.warn} warning(s), ${result.counts.info} info; ${result.notRun.length} check(s) not run.`);
  if (file) lines.push(`Saved: ${file}`);
  return lines.join('\n');
}
