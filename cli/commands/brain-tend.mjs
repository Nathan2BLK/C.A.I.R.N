// `cairn brain tend`: today's short list for this brain (core/brain/tend.mjs). Read-only.
import { tendBrain } from '../../core/brain/tend.mjs';
import { plural } from '../../core/plural.mjs';
import { gardenTarget } from './brain-garden.mjs';

const USAGE = 'Usage: cairn brain tend [--brain <id>] [--json]';

function print(list) {
  const out = (line = '') => process.stdout.write(`${line}\n`);
  const where = list.brain === 'own' ? 'your brain' : `brain ${list.brain}`;
  if (!list.items.length) {
    out(`Today in ${where}: nothing for you to look at${list.total ? ` (${plural(list.total, 'note')} for the others)` : ''}.`);
    return;
  }
  out(`Today in ${where}, ${list.date}: ${plural(list.items.length, 'note')} to look at, of ${list.mine} in your share${list.people > 1 ? ` (${list.total} between ${list.people} people)` : ''}.`);
  list.items.forEach((item, index) => {
    out(`${index + 1}. ${item.title}  (${item.path})`);
    out(`   ${item.why}`);
    out(`   ${item.action}`);
    out(`   ${item.canCheck ? 'still true: ' : ''}${item.command}`);
  });
  out('Tomorrow brings others. Everything at once: cairn brain garden');
  if (list.brain !== 'own') out(`Commands act on the brain CAIRN_BRAIN points to: set it to brain ${list.brain}'s folder before running them.`);
}

export function runBrainTend(options = []) {
  const fail = (message) => { process.stderr.write(`${message}\n`); return 1; };
  let json = false;
  let brain = null;
  for (let index = 0; index < options.length; index += 1) {
    if (options[index] === '--json') json = true;
    else if (options[index] === '--brain') {
      brain = options[++index];
      if (!brain || brain.startsWith('--')) return fail(`--brain requires a value\n${USAGE}`);
    } else return fail(`Unknown brain tend option: ${options[index]}\n${USAGE}`);
  }
  let list;
  try {
    const chosen = gardenTarget(brain);
    list = tendBrain(chosen.path, { audience: chosen.audience, brainId: chosen.id });
  } catch (error) { return fail(error.message); }
  if (json) process.stdout.write(`${JSON.stringify(list, null, 2)}\n`);
  else print(list);
  return 0;
}
