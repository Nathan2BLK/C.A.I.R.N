import { createHash } from 'node:crypto';

// Stable finding ids: the same check, rule and subject give the same id on every run,
// so `cairn propose new --from-audit <id>` can point at a finding from a saved audit.
export function findingId(check, rule, subject) {
  const hash = createHash('sha256').update(`${check}\u0000${rule}\u0000${subject}`).digest('hex').slice(0, 10);
  return `${check}-${hash}`;
}

export function finding(check, rule, severity, subject, message, evidence = {}) {
  return { id: findingId(check, rule, subject), check, rule, severity, subject, message, evidence };
}

export const ran = (check, findings, summary = {}) => ({ check, status: 'ran', findings, summary });
export const notRun = (check, reason, extra = {}) => ({ check, status: 'not-run', reason, findings: [], summary: {}, ...extra });
