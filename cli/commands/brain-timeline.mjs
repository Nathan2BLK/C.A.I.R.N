import { loadConfig } from '../../core/config.mjs';
import { resolveActiveBrain } from '../../core/brain/brains.mjs';
import { findVault, loadVaultConfig } from '../../core/brain/config.mjs';
import {
  buildTimeline, dayOf, DEFAULT_MAX, DEFAULT_TYPES, timelineMarkdown, timelineMermaid, timelineNotices,
} from '../../core/brain/timeline.mjs';
import { reachableBrain } from './brain-bridge.mjs';
import { noVaultError } from '../../core/config.mjs';

const USAGE = 'Usage: cairn brain timeline [--brain <id>] [--types decision,release,milestone] [--since YYYY-MM-DD] [--format mermaid|md|json] [--max N] [--all-classes]';
const FORMATS = new Set(['mermaid', 'md', 'json']);

function parse(args) {
  const options = { brain: null, kinds: [...DEFAULT_TYPES], since: null, format: 'mermaid', max: DEFAULT_MAX, allClasses: false };
  const value = (index, name) => {
    const next = args[index + 1];
    if (!next || next.startsWith('--')) throw new Error(`${name} requires a value`);
    return next;
  };
  for (let index = 0; index < args.length; index += 1) {
    const option = args[index];
    if (option === '--all-classes') options.allClasses = true;
    else if (option === '--json') options.format = 'json';
    else if (option === '--brain') options.brain = value(index++, option);
    else if (option === '--types') {
      options.kinds = value(index++, option).split(',').map((kind) => kind.trim()).filter(Boolean);
      if (!options.kinds.length) throw new Error('--types requires one or more kinds');
    } else if (option === '--since') {
      options.since = dayOf(value(index++, option));
      if (!options.since) throw new Error('--since must be a date written YYYY-MM-DD');
    } else if (option === '--format') {
      options.format = value(index++, option);
      if (!FORMATS.has(options.format)) throw new Error('--format must be mermaid, md or json');
    } else if (option === '--max') {
      options.max = Number(value(index++, option));
      if (!Number.isInteger(options.max) || options.max < 1 || options.max > 500) throw new Error('--max must be a whole number from 1 to 500');
    } else throw new Error(`Unknown brain timeline option: ${option}`);
  }
  return options;
}

// Same brain choice as the other read commands: --brain, else the active brain, else your own vault.
function target(vault, explicit) {
  if (explicit) return { id: explicit, path: reachableBrain(vault, explicit).path, own: false };
  let active = null;
  try {
    active = loadConfig().activeBrain ?? null;
  } catch {
    active = null;
  }
  if (!active) return { id: null, path: vault, own: true };
  return { id: active, path: resolveActiveBrain(vault, active).path, own: false };
}

export function runBrainTimeline(args = []) {
  let options;
  try {
    options = parse(args);
  } catch (error) {
    process.stderr.write(`${error.message}\n${USAGE}\n`);
    return 1;
  }
  try {
    const vault = findVault();
    if (!vault) throw noVaultError('Set CAIRN_BRAIN or run inside a v2 vault.');
    const chosen = target(vault, options.brain);
    // Another brain is read up to internal, as everywhere else in Cairn: --all-classes is for your own brain.
    if (options.allClasses && !chosen.own) throw new Error(`--all-classes reads confidential and restricted notes: only for your own brain, not ${chosen.id}.`);
    const timeline = buildTimeline(chosen.path, options);
    let name = chosen.id;
    if (!name) {
      try {
        name = loadVaultConfig(chosen.path).vault_id;
      } catch {
        name = 'brain';
      }
    }
    const title = `${name} history`;
    if (options.format === 'json') {
      process.stdout.write(`${JSON.stringify({ brain: chosen.id ?? 'own', ...timeline }, null, 2)}\n`);
      return 0;
    }
    process.stdout.write(options.format === 'md' ? timelineMarkdown(timeline, { title }) : timelineMermaid(timeline, { title }));
    // Mermaid has no room for notes: what was left out goes to stderr, so the diagram stays pasteable.
    if (options.format === 'mermaid') for (const notice of timelineNotices(timeline)) process.stderr.write(`${notice}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
}
