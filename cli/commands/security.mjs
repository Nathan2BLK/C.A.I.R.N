import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { userInfo } from 'node:os';
import { scanDirectory } from '../../core/security/scan.mjs';
import { ALLOWLIST_FILE, LEAK_TERMS_ENV, LEAK_TERMS_FILE_ENV, areaOf, envLeakTerms, findTerms, globMatch, readAllowlist } from '../../core/spec/leak-guard.mjs';

// With CAIRN_LEAK_TERMS or CAIRN_LEAK_TERMS_FILE set (a CI secret), the scan also reports every file
// that names one of those organisation terms, as category `organisation-term` and the term's number,
// never the term. Organisation pack folders and the leak allowlist of a Cairn checkout are left out,
// and its allowlist entries apply.
function termFindings(target, report) {
  const { terms, notes } = envLeakTerms();
  if (terms.length === 0) return { findings: [], notes };
  const root = resolve(report.path);
  const allowlist = existsSync(join(root, ALLOWLIST_FILE)) ? readAllowlist(join(root, ALLOWLIST_FILE)) : { entries: [] };
  const findings = [];
  for (const { file, text } of report.texts) {
    if (file === ALLOWLIST_FILE || areaOf(file) === 'org-pack') continue;
    for (const hit of [...findTerms(file, terms), ...findTerms(text, terms)]) {
      if ((allowlist.entries ?? []).some((entry) => globMatch(entry.path, file) && (entry.term === '*' || entry.term === hit.term))) continue;
      findings.push({ file, line: hit.line, category: 'organisation-term', term: `${LEAK_TERMS_ENV} #${terms.indexOf(hit.term) + 1}` });
    }
  }
  return { findings, notes };
}

// Generic leak hints, with no term list: a host name under a private suffix (`build.corp`, `wiki.intranet`, `nas.lan`)
// and this computer's own login name (a path like C:\Users\<login>\... pasted into a file). They are
// warnings, never a failed scan: a public file may name them on purpose (an example, a test).
const PRIVATE_HOST = /\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)*\.(?:corp|intranet|lan|localdomain)\b/gi;
const GENERIC_LOGINS = new Set(['user', 'users', 'root', 'admin', 'administrator', 'runner', 'runneradmin', 'node', 'guest', 'default', 'public', 'vagrant', 'ubuntu', 'cairn']);

export function localLogin(info = () => userInfo()) {
  try {
    const name = String(info().username ?? '').trim().toLowerCase();
    return name.length >= 4 && !GENERIC_LOGINS.has(name) ? name : null;
  } catch {
    return null;
  }
}

export function hintFindings(texts, login = localLogin()) {
  const warnings = [];
  for (const { file, text } of texts) {
    if (file === ALLOWLIST_FILE || areaOf(file) === 'org-pack') continue;
    const lines = text.split(/\r?\n/);
    lines.forEach((line, index) => {
      if (PRIVATE_HOST.test(line)) warnings.push({ file, line: index + 1, category: 'private-host-name' });
      PRIVATE_HOST.lastIndex = 0;
      if (login && line.toLowerCase().includes(login)) warnings.push({ file, line: index + 1, category: 'local-login-name' });
    });
  }
  return warnings;
}

export async function runSecurity(args) {
  const [subcommand, ...rest] = args;
  if (subcommand !== 'scan') throw new Error('security requires the scan subcommand');

  let path;
  let json = false;
  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index];
    if (argument === '--json') {
      json = true;
      continue;
    }
    if (argument !== '--path') throw new Error(`Unknown security scan option: ${argument}`);
    path = rest[++index];
    if (!path || path.startsWith('--')) throw new Error('--path requires a value');
  }

  let report;
  const withTerms = Boolean(process.env[LEAK_TERMS_ENV] || process.env[LEAK_TERMS_FILE_ENV]);
  try {
    report = scanDirectory(path, { keepText: true });
  } catch (error) {
    throw new Error(`Cannot scan ${path ?? process.cwd()}: ${error.code === 'ENOENT' ? 'it does not exist' : (error.code ?? error.message)}`);
  }
  const terms = withTerms ? termFindings(path, report) : { findings: [], notes: [] };
  const termCount = withTerms ? envLeakTerms().terms.length : 0;
  report = {
    ...report,
    findings: [...report.findings, ...terms.findings],
    // Said, never implied: a scan without terms did not look for organisation names at all.
    organisationTerms: { checked: termCount > 0, terms: termCount },
    warnings: hintFindings(report.texts),
    ...(terms.notes.length ? { notes: terms.notes } : {}),
  };
  delete report.texts;
  if (json) {
    console.log(JSON.stringify({ schema: 'cairn.security-scan/1', ...report }, null, 2));
  } else {
    if (report.findings.length === 0) console.log(`Security scan: no findings in ${report.path} (secrets${report.organisationTerms.checked ? ' and organisation terms' : ''}).`);
    for (const finding of report.findings) {
      console.log(`${finding.file}:${finding.line} ${finding.category}${finding.term ? ` (${finding.term})` : ''}`);
    }
    console.log(report.organisationTerms.checked
      ? `Organisation terms: ${report.organisationTerms.terms} checked.`
      : `Organisation terms: not checked (0 terms). Set ${LEAK_TERMS_ENV} or ${LEAK_TERMS_FILE_ENV} to look for your organisation's names.`);
    for (const warning of report.warnings) console.log(`warn: ${warning.file}:${warning.line} ${warning.category}`);
    for (const item of report.skipped) console.log(`not scanned: ${item.file} (${item.reason})`);
    for (const note of report.notes ?? []) console.log(`note: ${note}`);
  }
  // Exit 2: findings. Exit 1 (thrown above): the scan could not run.
  return report.findings.length === 0 ? 0 : 2;
}
