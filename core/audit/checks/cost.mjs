import { existsSync } from 'node:fs';
import { readLedgerReport } from '../../usage/ledger.mjs';
import { finding, notRun, ran } from '../finding.mjs';

export const TOP_SESSIONS = 5;

// Top sessions by native cost per unit (units are never converted), with transcript counts.
export function auditCost({ ledgerPath, since, days, transcripts, top = TOP_SESSIONS }) {
  if (!existsSync(ledgerPath)) return notRun('cost', `no usage ledger at ${ledgerPath}; run \`cairn usage collect\``);
  const ledger = readLedgerReport(ledgerPath);
  const rows = ledger.rows.filter((row) => new Date(row.ts) >= since);
  const skipped = ledger.invalid > 0 ? ` (${ledger.invalid} malformed or invalid row(s) skipped)` : '';
  if (rows.length === 0) return notRun('cost', `the usage ledger has no valid rows in the last ${days} day(s)${skipped}; run \`cairn usage collect\``);
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.tool}\u0000${row.session_id}\u0000${row.unit}`;
    const group = groups.get(key) ?? { tool: row.tool, session: row.session_id, unit: row.unit, cost: 0, rows: 0, inputTokens: 0, outputTokens: 0 };
    group.cost += Number(row.cost_native) || 0;
    group.rows += 1;
    group.inputTokens += Number(row.input_tokens) || 0;
    group.outputTokens += Number(row.output_tokens) || 0;
    groups.set(key, group);
  }
  // Transcript sessions keyed by harness and id; `read` lists the harnesses whose transcripts were read.
  const byId = new Map((transcripts?.sessions ?? []).map((session) => [`${session.harness ?? 'copilot'}:${session.id}`, session]));
  const read = new Set(transcripts?.read ?? ['copilot']);
  const totals = {};
  for (const group of groups.values()) totals[group.unit] = (totals[group.unit] ?? 0) + group.cost;
  const findings = [];
  for (const unit of Object.keys(totals).sort()) {
    const ranked = [...groups.values()].filter((group) => group.unit === unit && group.cost > 0)
      .sort((left, right) => right.cost - left.cost || left.session.localeCompare(right.session))
      .slice(0, top);
    ranked.forEach((group, index) => {
      const session = byId.get(`${group.tool}:${group.session}`);
      const share = totals[unit] > 0 ? Math.round((group.cost / totals[unit]) * 100) : 0;
      const transcript = session
        ? { dispatches: session.dispatches.length, skillLoads: session.skills.length, turns: session.turns.length }
        : { dispatches: null, transcriptNote: read.has(group.tool) ? `no ${group.tool} transcript for this session in the window` : `no ${group.tool} transcript reader` };
      findings.push(finding('cost', 'cost-hot-spot', 'info', `${group.tool}:${group.session}:${unit}`,
        `${group.tool} session ${group.session}: #${index + 1} by ${unit}, ${group.cost} (${share}% of ${days}-day total), ${transcript.dispatches ?? '?'} dispatch(es).`,
        { rank: index + 1, tool: group.tool, session: group.session, unit, cost: group.cost, share, rows: group.rows,
          inputTokens: group.inputTokens, outputTokens: group.outputTokens, ...transcript }));
    });
  }
  return ran('cost', findings, { ledger: ledgerPath, rows: rows.length, invalidRows: ledger.invalid, sessions: new Set([...groups.values()].map(({ session }) => session)).size, totals });
}
