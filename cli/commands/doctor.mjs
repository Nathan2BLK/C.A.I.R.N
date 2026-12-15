import { INSTALL_ADAPTERS } from '../../adapters/index.mjs';
import { doctorReport, previewWithoutUserLayer } from '../../core/doctor.mjs';
import { verifyInstall } from '../../core/verify/verify.mjs';
import { writeSupportReport } from '../../core/support/report.mjs';
import { applyDoctorFixes, collectFindings, planDoctorFixes } from '../../core/doctor-fix.mjs';
import { brainDoctor } from '../../core/brain/doctor.mjs';
import { findVault } from '../../core/brain/config.mjs';

const ADAPTERS = INSTALL_ADAPTERS;

// `adapters` is a test seam; the CLI re-renders with the install adapters.
// `detectEngine` is a test seam too: with it no engine process is started.
export async function runDoctor({ json = false, home, vault, disableUserLayer = false, allEngines = false, detectEngine, platform, adapters = ADAPTERS, fix = false, apply = false, runStep } = {}) {
  if (fix) return runDoctorFix({ json, home, vault, apply, allEngines, detectEngine, platform, runStep });
  const report = doctorReport({ home, vault, disableUserLayer, allEngines, detectEngine, platform });
  const { drift } = report;
  // M4: the same render without the personal pack. Nothing is written; the pack's files stay as they are.
  if (disableUserLayer) report.packs.userLayer.preview = await previewWithoutUserLayer({ home, adapters });
  // `cairn verify` in short: one status per installed tool; `cairn verify` gives the rows and fixes.
  try {
    const verified = verifyInstall({ home });
    report.verify = {
      status: verified.status,
      summary: verified.summary,
      tools: verified.tools.filter(({ installed }) => installed).map(({ id, status, checks }) => ({
        id, status, failing: checks.filter((row) => row.status !== 'ok').map(({ check, status: rowStatus }) => `${check}:${rowStatus}`),
      })),
    };
  } catch (error) {
    report.verify = { status: 'error', error: error.message, summary: { ok: 0, warn: 0, fail: 0 }, tools: [] };
  }

  if (json) {
    console.log(JSON.stringify({ schema: 'cairn.doctor/1', ...report }, null, 2));
  } else {
    console.log(`Node ${report.node.version} (${report.node.status}${report.node.minimum ? `; requires >= ${report.node.minimum}` : ''})`);
    console.table(report.tools.map(({ name, detected, status, path }) => ({
      Tool: name,
      Detected: detected ? 'yes' : 'no',
      Adapter: status,
      Path: path,
    })));
    console.table({
      SQLite: `${report.sqlite.available ? 'yes' : 'no'} / FTS5 ${report.sqlite.fts5 ? 'yes' : 'no'}`,
      Git: report.git.available ? 'yes' : 'no',
      Vault: report.vault.found ? report.vault.path : 'not found',
      'Vault v2': report.vault.v2 ? 'yes' : 'no',
      Backup: report.backup.configured ? 'configured' : 'not configured',
      'Installed blocks': report.installedBlocks.intact ? 'intact' : 'changed',
      Drift: drift.count === 0 ? 'none'
        : `${drift.count} (${drift.files.slice(0, 3).map(({ path, status }) => `${path} [${status}]`).join(', ')}${drift.count > 3 ? ', ...' : ''})`,
      'brain on PATH': report.brainOnPath.path ? `${report.brainOnPath.status} (${report.brainOnPath.path})` : report.brainOnPath.status,
      'cairn on PATH': report.cairnOnPath.path ? `${report.cairnOnPath.status} (${report.cairnOnPath.path})` : report.cairnOnPath.status,
    });
    const { packs } = report;
    console.log(`Packs loaded: ${packs.loaded.join(', ') || '(none)'}${packs.skipped.length > 0 ? `; skipped: ${packs.skipped.map(({ pack, rules }) => `${pack} (${rules.join(', ')})`).join(', ')}` : ''}`);
    console.log(`User layer: ${packs.userLayer.enabled ? 'on' : `off (${packs.userLayer.disabledBy})`}${packs.userLayer.present.length > 0 ? `; personal pack has ${packs.userLayer.present.join(', ')}` : ''}`);
    if (packs.userLayer.preview) {
      const { preview } = packs.userLayer;
      console.log(`Without the user layer ${preview.total} rendered file(s) would change; no file was touched.`);
      for (const item of preview.adapters) {
        for (const path of item.changed) console.log(`  ${item.id}  changes  ${path}`);
        for (const path of item.removed) console.log(`  ${item.id}  removes  ${path}`);
      }
    }
    if (report.mcp.servers.length > 0) {
      console.log('MCP servers requested by the enabled agents:');
      console.table(report.mcp.servers.map(({ server, agents, status }) => ({ Server: server, Agents: agents.join(', '), ...status })));
    }
    if (report.engines.checked) {
      console.log(allEngines ? 'Engines (every engine Cairn knows; nothing is ever installed for you):' : 'Engines required by the enabled packs (nothing is ever installed for you):');
      console.table(report.engines.engines.map(({ title, status, version, requiredBy }) => ({
        Engine: title,
        Status: status === 'ok' ? `ok${version ? ` ${version}` : ''}` : status === 'too-old' ? `too old (${version})` : ({ missing: 'not found', 'optional-missing': 'not found (optional)', 'version-unknown': 'found, version unknown', unchecked: 'not checked' })[status] ?? status,
        'Needed by': requiredBy.map(({ pack, range, optional }) => `${pack}${range === '*' ? '' : ` ${range}`}${optional ? ' (optional)' : ''}`).join(', ') || '-',
      })));
    }
    const { verify } = report;
    if (verify.status === 'error') console.log(`Verify: not run (${verify.error})`);
    else if (verify.tools.length > 0) {
      console.log(`Verify (cairn verify for details): ${verify.tools.map(({ id, status }) => `${id} ${status}`).join(', ')}; ${verify.summary.ok} ok, ${verify.summary.warn} warn, ${verify.summary.fail} fail.`);
    } else console.log('Verify: Cairn is not installed in any tool yet.');
    if (report.findings.length === 0) console.log('No findings.');
    for (const finding of report.findings) {
      console.log(`${finding.severity.padEnd(4)}  ${finding.rule}  ${finding.message}`);
      if (finding.fix) console.log(`      fix: ${finding.fix}`);
      if (finding.snippet) console.log(`      add: ${finding.snippet}`);
    }
  }

  // Exit 2 when a finding is an error (as `cairn brain doctor`), so scripts and CI can gate on doctor.
  return report.findings.some(({ severity }) => severity === 'error') ? 2 : 0;
}

/** `cairn doctor --report [--out <file>]`: writes the redacted support bundle (core/support/report.mjs). */
export function runDoctorReport({ json = false, home, vault, out, ...seams } = {}) {
  let result;
  try {
    result = writeSupportReport({ home, vault, out, ...seams });
  } catch (error) {
    console.error(error.message);
    return 1;
  }
  const reminder = 'Read it before you share it: names, paths, emails and tokens were replaced, but only you know what else in it is private.';
  if (json) console.log(JSON.stringify({ schema: 'cairn.doctor-report/1', path: result.path, bytes: result.bytes, redaction: result.redaction, scan: result.scan, reminder }, null, 2));
  else {
    const counts = Object.entries(result.redaction.counts).filter(([, count]) => count > 0).map(([kind, count]) => `${count} ${kind}`).join(', ');
    console.log(`Support report written to ${result.path}`);
    console.log(`Redacted: ${counts || 'nothing to replace'}.`);
    console.log(reminder);
  }
  return 0;
}

// Every finding of doctor and, when a brain is found, of the brain doctor. A brain doctor that cannot run
// becomes a finding itself, so a fix plan never looks clean because a check was skipped.
async function fixFindings({ home, vault, allEngines, detectEngine, platform }) {
  const report = doctorReport({ home, vault, allEngines, detectEngine, platform });
  const brainPath = report.vault.v2 ? report.vault.path : null;
  let brain = null;
  if (brainPath) {
    try {
      brain = await brainDoctor(brainPath);
    } catch (error) {
      brain = { findings: [{ rule: 'brain-doctor-failed', severity: 'warn', message: `The brain doctor could not run: ${error.message}` }] };
    }
  }
  return { findings: collectFindings(report, brain), brainPath };
}

async function runDoctorFix({ json, home, vault, apply, allEngines, detectEngine, platform, runStep }) {
  const before = await fixFindings({ home, vault, allEngines, detectEngine, platform });
  const plan = planDoctorFixes(before.findings, { brainAvailable: Boolean(before.brainPath) });
  const output = { schema: 'cairn.doctor-fix/1', dryRun: !apply, findings: before.findings.length, steps: plan.steps, manual: plan.manual };
  if (apply) {
    output.results = applyDoctorFixes(plan, { home, vault: before.brainPath ?? vault ?? findVault() ?? undefined, ...(runStep ? { run: runStep } : {}) });
    const after = await fixFindings({ home, vault, allEngines, detectEngine, platform });
    const left = planDoctorFixes(after.findings, { brainAvailable: Boolean(after.brainPath) });
    output.after = { findings: after.findings.length, fixable: left.steps.reduce((sum, step) => sum + step.fixes.length, 0), steps: left.steps.map(({ id }) => id) };
  }
  const failed = (output.results ?? []).filter(({ status }) => status === 'failed').length;
  if (json) {
    console.log(JSON.stringify(output, null, 2));
    return failed ? 1 : 0;
  }
  if (!plan.steps.length) console.log('No finding has a safe automatic fix.');
  else console.log(apply ? `Running ${plan.steps.length} safe fix(es), one by one:` : `Safe fixes (dry run, nothing was changed; add --apply to run them):`);
  for (const [position, step] of plan.steps.entries()) {
    const result = output.results?.[position];
    console.log(`${position + 1}. ${step.title}: ${step.command}${result ? `  [${result.status}${result.status === 'failed' ? `, exit ${result.exitCode}` : ''}]` : ''}`);
    console.log(`   fixes: ${step.fixes.map(({ rule }) => rule).join(', ')}`);
    console.log(`   writes: ${step.writes}`);
    console.log(`   network: ${step.network ? `yes, ${step.networkNote}` : 'no'}`);
    if (result?.output) console.log(result.output.split('\n').map((line) => `   | ${line}`).join('\n'));
  }
  if (plan.manual.length) {
    console.log(`Manual (${plan.manual.length}): Cairn does not run these for you.`);
    for (const item of plan.manual) {
      console.log(`  ${item.severity.padEnd(4)}  ${item.rule}  ${item.message}`);
      console.log(`        ${item.fix ? `fix: ${item.fix}` : item.why}`);
    }
  }
  if (output.after) console.log(`After: ${output.after.findings} finding(s) left, ${output.after.fixable} still with a safe fix${failed ? `; ${failed} step(s) failed` : ''}.`);
  return failed ? 1 : 0;
}
