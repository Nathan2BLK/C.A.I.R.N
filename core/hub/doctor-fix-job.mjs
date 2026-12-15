// The apply half of the hub's doctor-fix action, run as a job (worker thread) so the hub keeps answering
// while the allowlisted Cairn commands run. Logs one line per step; then checks again like `cairn doctor --fix`.
import { brainDoctor } from '../brain/doctor.mjs';
import { doctorReport } from '../doctor.mjs';
import { applyDoctorFixes, collectFindings, planDoctorFixes } from '../doctor-fix.mjs';
import { plural } from '../plural.mjs';

async function findingsAfter(home, vault) {
  const report = doctorReport({ home, vault: vault ?? undefined });
  const brainPath = report.vault?.v2 ? report.vault.path : null;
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

/**
 * runDoctorFixJob({ args: { plan, vault }, context: { home, vault }, log, run? }) -> { results, after }.
 * `run` is the spawn seam of applyDoctorFixes (tests run inline with it).
 */
export async function runDoctorFixJob({ args, context, log = () => {}, run }) {
  const { plan, vault = null } = args;
  const home = context.home;
  log(plan.steps.length ? `Running ${plural(plan.steps.length, 'safe fix', 'safe fixes')}, one by one.` : 'Nothing to fix automatically.');
  const results = applyDoctorFixes(plan, {
    home, vault: vault ?? undefined, ...(run ? { run } : {}),
    onStep: (step, index) => log(`${index + 1}/${plan.steps.length} ${step.title ?? step.id}: ${step.command}`),
    onResult: (result) => log(`${result.status === 'ok' ? 'Done' : 'Failed'}: ${result.command} (${result.ms} ms)`),
  });
  log('Checking again.');
  const after = await findingsAfter(home, vault ?? context.vault);
  const left = planDoctorFixes(after.findings, { brainAvailable: Boolean(after.brainPath) });
  const failed = results.filter(({ status }) => status === 'failed').length;
  const summary = { findings: after.findings.length, fixable: left.steps.reduce((sum, step) => sum + step.fixes.length, 0), manual: left.manual.length };
  log(`${failed ? `${plural(failed, 'fix', 'fixes')} failed. ` : ''}${plural(summary.findings, 'finding')} left (${summary.manual} for you).`);
  return { command: 'cairn doctor --fix --apply', results, after: summary };
}
