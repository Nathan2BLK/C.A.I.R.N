import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { childEnv } from './security/child-env.mjs';

// `cairn doctor --fix`: turns doctor findings that have a safe, deterministic fix into a plan of Cairn
// commands, and runs them with `--apply`. A step is on the allowlist only when it is a Cairn command that
// is local or free, rebuilds what Cairn itself derived, and can be undone or redone (install backs up every
// file it changes; an index and a registry card copy are rebuilt from the brain). Everything else, including
// findings that carry a fix hint, is listed as manual with the reason: nothing is skipped silently.

const CLI = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const INSTALL_FIX = /^Run `cairn install --apply`/;

// Steps run in this order: install first (it may change what packs and brains look like), then the brain.
export const FIX_STEPS = {
  'install-apply': {
    command: ['install', '--apply'],
    scope: 'home',
    title: 'Re-render the install',
    writes: 'rendered agent, skill and MCP files of your tools, the install manifest and packs.lock.json; every changed file is backed up first (`cairn rollback` restores them)',
    network: false,
  },
  'pack-sync': {
    command: ['pack', 'sync'],
    scope: 'home',
    title: 'Put back the pinned external packs',
    writes: 'external pack folders under ~/.cairn/packs: a pack that no longer matches its pin is replaced by the pinned content (to keep your changes instead, run `cairn pack update <id>`)',
    network: true,
    networkNote: 'downloads the pinned packs with git from their repository (no paid service)',
  },
  'brain-card-sync': {
    command: ['brain', 'card', 'sync'],
    scope: 'brain',
    title: 'Copy brain cards into the registry',
    writes: '_brain/brains.json of this brain (the copy of each reachable brain\'s card)',
    network: false,
  },
  'brain-index': {
    command: ['brain', 'index'],
    scope: 'brain',
    title: 'Rebuild the search index',
    writes: '_brain/cache/ of this brain (the search index, rebuilt from the notes)',
    network: false,
  },
};
const ORDER = Object.keys(FIX_STEPS);

/** The allowlisted step that fixes `finding`, or null (then it is manual). */
export function fixStepFor(finding) {
  switch (finding.rule) {
    case 'pack-lock-drift':
    case 'pack-unlocked':
    case 'installed-drift':
    case 'installed-blocks-changed':
      return 'install-apply';
    case 'mcp-missing':
      return INSTALL_FIX.test(finding.fix ?? '') ? 'install-apply' : null;
    case 'pack-pin-mismatch':
      return 'pack-sync';
    case 'pack-skipped':
      return /pack-pin-mismatch/.test(finding.message ?? '') ? 'pack-sync' : null;
    case 'card-copy-stale':
      return 'brain-card-sync';
    case 'index-missing':
    case 'index-outdated':
      return 'brain-index';
    default:
      return null;
  }
}

/**
 * Doctor's report and the brain doctor's report as one list of findings. Drift and changed install blocks,
 * which doctor reports as state rather than findings, become findings here so they can be fixed.
 */
export function collectFindings(report, brain = null) {
  const findings = report.findings.map((finding) => ({ source: 'doctor', ...finding }));
  const missing = report.drift.files.filter(({ status }) => status === 'missing');
  const modified = report.drift.files.filter(({ status }) => status !== 'missing');
  if (report.drift.count > 0) {
    findings.push({
      source: 'doctor', check: 'install', rule: 'installed-drift', severity: 'warn', files: report.drift.files.map(({ path }) => path),
      message: `${report.drift.count} installed file(s) differ from the last install (${missing.length} missing, ${modified.length} changed by hand or by another tool).`,
      fix: 'Run `cairn install --apply` (files changed by hand are replaced; the previous bytes are backed up).',
    });
  } else if (report.installedBlocks.manifest && !report.installedBlocks.intact) {
    findings.push({
      source: 'doctor', check: 'install', rule: 'installed-blocks-changed', severity: 'warn',
      message: 'A Cairn block in an installed file was changed or removed.', fix: 'Run `cairn install --apply`.',
    });
  }
  for (const finding of brain?.findings ?? []) findings.push({ source: 'brain doctor', ...finding });
  return findings;
}

/** The plan: allowlisted steps (each with the findings it fixes) and the manual findings with the reason. */
export function planDoctorFixes(findings, { brainAvailable = true } = {}) {
  const steps = new Map();
  const manual = [];
  for (const finding of findings) {
    const id = fixStepFor(finding);
    const summary = { source: finding.source, rule: finding.rule, severity: finding.severity, message: finding.message, ...(finding.fix ? { fix: finding.fix } : {}) };
    if (id && (FIX_STEPS[id].scope !== 'brain' || brainAvailable)) {
      if (!steps.has(id)) steps.set(id, { id, ...FIX_STEPS[id], command: `cairn ${FIX_STEPS[id].command.join(' ')}`, fixes: [] });
      steps.get(id).fixes.push(summary);
    } else {
      manual.push({
        ...summary,
        why: id ? 'needs a brain: run doctor inside it or with --vault' : finding.fix ? 'not on the safe allowlist: review the fix and run it yourself' : 'no automatic fix: read the message',
      });
    }
  }
  return { steps: [...steps.values()].sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id)), manual };
}

export const FIX_STEP_TIMEOUT_MS = 15 * 60_000;

function tail(text, lines = 8) {
  return String(text ?? '').trim().split(/\r?\n/).filter(Boolean).slice(-lines).join('\n');
}

/**
 * Runs each step of the plan, one by one, as the Cairn CLI (same Node, same home, same brain). A failing
 * step is reported and the next one still runs. `run` is a test seam; onStep/onResult report progress.
 */
export function applyDoctorFixes(plan, { home, vault, env = process.env, run = spawnSync, onStep = () => {}, onResult = () => {} } = {}) {
  const results = [];
  for (const [index, step] of plan.steps.entries()) {
    onStep(step, index);
    const args = [CLI, ...FIX_STEPS[step.id].command, ...(home && FIX_STEPS[step.id].scope === 'home' ? ['--home', home] : [])];
    // A step that goes online (pack sync) never waits on a git login prompt, and none runs forever.
    const stepEnv = { ...childEnv(env), GIT_TERMINAL_PROMPT: '0', ...(home ? { CAIRN_HOME: home } : {}), ...(vault ? { CAIRN_BRAIN: vault } : {}) };
    const started = Date.now();
    const child = run(process.execPath, args, { encoding: 'utf8', env: stepEnv, windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: FIX_STEP_TIMEOUT_MS });
    const ok = child.status === 0 && !child.error;
    results.push({
      id: step.id,
      command: step.command,
      status: ok ? 'ok' : 'failed',
      exitCode: child.status ?? null,
      ms: Date.now() - started,
      output: tail(ok ? child.stdout : `${child.stdout ?? ''}\n${child.stderr ?? ''}\n${child.error?.message ?? ''}`),
    });
    onResult(results.at(-1));
  }
  return results;
}
