import { scanDirectory } from '../../core/security/scan.mjs';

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
  try {
    report = scanDirectory(path);
  } catch (error) {
    throw new Error(`Cannot scan ${path ?? process.cwd()}: ${error.code === 'ENOENT' ? 'it does not exist' : (error.code ?? error.message)}`);
  }
  if (json) {
    console.log(JSON.stringify({ schema: 'cairn.security-scan/1', ...report }, null, 2));
  } else {
    if (report.findings.length === 0) console.log(`Security scan: no findings in ${report.path}`);
    for (const finding of report.findings) {
      console.log(`${finding.file}:${finding.line} ${finding.category}`);
    }
    for (const item of report.skipped) console.log(`not scanned: ${item.file} (${item.reason})`);
  }
  // Exit 2: findings. Exit 1 (thrown above): the scan could not run.
  return report.findings.length === 0 ? 0 : 2;
}
