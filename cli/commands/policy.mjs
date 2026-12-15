import { policyReport } from '../../core/policy/org.mjs';

const USAGE = 'Usage: cairn policy [--json] [--home <dir>]';

// `cairn policy`: the organisation policy the installed org packs declare (core/policy/org.mjs) and
// every violation of the current config. Exit 1 when there is a violation or an error finding.
export function runPolicy(args) {
  let home;
  let json = false;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--json') json = true;
    else if (argument === '--home') {
      home = args[++index];
      if (!home || home.startsWith('--')) { console.error('--home requires a value'); return 1; }
    } else { console.error(`Unknown policy option: ${argument}\n${USAGE}`); return 1; }
  }
  let report;
  try {
    report = policyReport({ home });
  } catch (error) {
    console.error(error.message);
    return 1;
  }
  const failed = report.violations.length > 0 || report.findings.some(({ severity }) => severity === 'error');
  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return failed ? 1 : 0;
  }
  if (report.policies.length === 0) console.log('No organisation policy: no installed org pack ships policy.json.');
  for (const { pack, policy } of report.policies) {
    console.log(`Policy of ${pack}${policy.reason ? `: ${policy.reason}` : ''}`);
    const list = (items) => (items?.length ? items.join(', ') : null);
    const lines = [
      ['packs allowed', list(policy.packs?.allowed)], ['packs required', list(policy.packs?.required)], ['packs forbidden', list(policy.packs?.forbidden)],
      ['max tier', policy.models?.maxTier], ...Object.entries(policy.models?.allowed ?? {}).map(([tool, ids]) => [`${tool} models`, list(ids)]),
      ['presets required', list(policy.presets?.required)], ['min Cairn version', policy.cairn?.minVersion],
    ].filter(([, value]) => value);
    for (const [label, value] of lines) console.log(`  ${label}: ${value}`);
  }
  for (const { severity, rule, message } of report.findings) console.log(`${severity} ${rule}: ${message}`);
  if (report.policies.length > 0) console.log(report.violations.length === 0 ? 'No violations.' : `${report.violations.length} violation(s):`);
  for (const { rule, message, pack, reason } of report.violations) console.log(`  ${rule}: ${message} (${pack}${reason ? `: ${reason}` : ''})`);
  return failed ? 1 : 0;
}
