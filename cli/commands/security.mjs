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

  const report = scanDirectory(path);
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else if (report.findings.length === 0) {
    console.log(`Security scan: no findings in ${report.path}`);
  } else {
    for (const finding of report.findings) {
      console.log(`${finding.file}:${finding.line} ${finding.category}`);
    }
  }
  return report.findings.length === 0 ? 0 : 1;
}
