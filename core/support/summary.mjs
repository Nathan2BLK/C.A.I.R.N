// The few plain lines at the top of a support report: what a helper needs before opening the rest. Fixed rules,
// no model. It only repeats parts of the report, and is redacted with them.
const DAYS = 7;
const PROBLEMS = 5;
const CHECKS = 3;
const LINE = 300;
const OS = (os) => `${os.platform} ${os.release} (${os.arch})`;
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** Cuts long lines. Only after redaction: a cut before it could leave half a secret no rule knows. */
export const shortLines = (lines) => lines.map((line) => (line.length > LINE ? `${line.slice(0, LINE - 1).trimEnd()}…` : line));

function problem({ id, count, last, title, subject, error }) {
  const about = Object.values(subject ?? {}).join(' ');
  return `${id}, ${plural(count, 'time')}, last ${String(last).slice(0, 10)}: ${title}${about ? ` (${about})` : ''}${error ? `: ${error}` : ''}`;
}

function problemLines(journal, findings) {
  if (!journal) return ['The diagnostic journal could not be read: problems of the last days are unknown.'];
  if (!findings.length && journal.status?.enabled === false) return ['The diagnostic journal is turned off: problems of the last days are unknown.'];
  if (!findings.length) return [`No problem recorded in the last ${DAYS} days.`];
  const rest = findings.length - PROBLEMS;
  return [
    `${plural(findings.length, 'problem')} recorded in the last ${DAYS} days, the worst first:`,
    ...findings.slice(0, PROBLEMS).map(problem),
    ...(rest > 0 ? [`And ${rest} more, in "findings".`] : []),
  ];
}

function checkLines(doctor) {
  if (!doctor) return ['The health check (cairn doctor) could not run: see "omitted".'];
  const of = (severity) => (doctor.findings ?? []).filter((finding) => finding.severity === severity);
  const [errors, warnings] = [of('error'), of('warn')];
  const shown = [...errors, ...warnings].slice(0, CHECKS);
  if (!shown.length) return ['The health check (cairn doctor) found nothing to fix.'];
  const rest = errors.length + warnings.length - shown.length;
  return [
    `The health check (cairn doctor) found ${plural(errors.length, 'error')} and ${plural(warnings.length, 'warning')}:`,
    ...shown.map(({ rule, message }) => `${rule}: ${message}`),
    ...(rest > 0 ? [`And ${rest} more, in "doctor".`] : []),
  ];
}

/** reportSummary(the parts of the report) -> string[], one sentence per line. */
export function reportSummary({ versions, findings = [], doctor, journal, omitted = [] }) {
  return [
    `Cairn ${versions.cairn} on ${OS(versions.os)}, Node ${versions.node}.`,
    ...problemLines(journal, findings),
    ...checkLines(doctor),
    ...(omitted.length ? [`Not in this report: ${omitted.map(({ part }) => part).join(', ')}.`] : []),
  ];
}
