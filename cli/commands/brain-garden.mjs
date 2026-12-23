import { loadConfig } from '../../core/config.mjs';
import { resolveActiveBrain } from '../../core/brain/brains.mjs';
import { findVault } from '../../core/brain/config.mjs';
import { gardenBrain } from '../../core/brain/garden.mjs';
import { CROSS_BRAIN_AUDIENCE } from '../../core/brain/retrieval.mjs';
import { reachableBrain } from './brain-bridge.mjs';
import { noVaultError } from '../../core/config.mjs';

const USAGE = 'Usage: cairn brain garden [--brain <id>] [--json]';

// Proposals (`cairn propose`) write only the personal pack and Cairn's config, never brain notes, so the
// garden cannot hand its fixes to them. Said plainly instead of accepting a flag that would do nothing.
export const PROPOSE_UNAVAILABLE = 'brain garden --propose is not available: Cairn proposals write only the personal pack and its config, never brain notes. Each finding prints the exact command to run instead.';

/** The brain a gardening command reads: --brain, else the active one, else your own (brain-tend.mjs uses it too). */
export function gardenTarget(explicit) {
  const vault = findVault();
  if (!vault) throw noVaultError('Set CAIRN_BRAIN or run inside a v2 vault.');
  if (explicit) return { id: explicit, path: reachableBrain(vault, explicit).path, audience: CROSS_BRAIN_AUDIENCE };
  let active = null;
  try {
    active = loadConfig().activeBrain ?? null;
  } catch {
    active = null;
  }
  if (!active) return { id: null, path: vault, audience: null };
  return { id: active, path: resolveActiveBrain(vault, active).path, audience: CROSS_BRAIN_AUDIENCE };
}

function print(report) {
  const out = (line = '') => process.stdout.write(`${line}\n`);
  out(`Garden of ${report.brain === 'own' ? 'your brain' : `brain ${report.brain}`} on ${report.date}: ${report.notes} note(s), ${report.inbox} in the Inbox.`);
  for (const problem of report.problems) out(`Setting ignored: ${problem}`);
  if (!report.findings.length) out('Nothing to tend.');
  for (const item of report.findings) {
    out(`${item.severity.padEnd(4)} ${item.rule}  ${item.path}`);
    out(`     why: ${item.why}`);
    out(`     do:  ${item.action}`);
    out(`     run: ${item.command}`);
  }
  for (const [rule, count] of Object.entries(report.omitted)) out(`${count} more ${rule} finding(s) not listed (--json lists the counts).`);
  const { skipped, elsewhere } = report;
  if (skipped.unreadable.length) out(`Not read: ${skipped.unreadable.map(({ path }) => path).join(', ')}.`);
  if (skipped.hiddenByClassification) out(`${skipped.hiddenByClassification} note(s) above internal were not read (another brain).`);
  out(`Also: ${elsewhere.lint.findings ?? '?'} lint finding(s)${elsewhere.lint.summary ? `, ${elsewhere.lint.summary} on summaries` : ''} (${elsewhere.lint.command}); ${elsewhere.doctor.nearDuplicates} body near-duplicate pair(s) (${elsewhere.doctor.command}).`);
  if (report.brain !== 'own') out(`Commands act on the brain CAIRN_BRAIN points to: set it to brain ${report.brain}'s folder before running them.`);
}

export function runBrainGarden(options = []) {
  let json = false;
  let brain = null;
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (option === '--json') json = true;
    else if (option === '--brain') {
      brain = options[++index];
      if (!brain || brain.startsWith('--')) {
        process.stderr.write(`--brain requires a value\n${USAGE}\n`);
        return 1;
      }
    } else if (option === '--propose') {
      process.stderr.write(`${PROPOSE_UNAVAILABLE}\n`);
      return 1;
    } else {
      process.stderr.write(`Unknown brain garden option: ${option}\n${USAGE}\n`);
      return 1;
    }
  }
  let report;
  try {
    const chosen = gardenTarget(brain);
    report = gardenBrain(chosen.path, { audience: chosen.audience, brainId: chosen.id });
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
  if (json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else print(report);
  return report.ok ? 0 : 2;
}
