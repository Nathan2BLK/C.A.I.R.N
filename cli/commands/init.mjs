import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { composeTemplate } from '../../core/brain/templates/compose.mjs';
import { materializeTemplate } from '../../core/brain/templates/materialize.mjs';
import { DEFAULT_TEMPLATE } from '../../core/brain/templates/registry.mjs';
import { validateTemplate } from '../../core/brain/templates/validate.mjs';

function value(args, index, option) {
  const next = args[index + 1];
  if (!next || next.startsWith('--')) throw new Error(`${option} requires a value`);
  return next;
}

const describe = (findings) => findings.map(({ code, message }) => `  ${code}: ${message}`).join('\n');

// Without `--template` the vault is the work template copied as it is, with nothing recorded:
// the output of a plain `cairn init` stays what it has always been. With `--template`, the
// template is composed (base first), and its id, version and zones are recorded in the vault.
function loadTemplate(reference) {
  const composed = composeTemplate(reference ?? DEFAULT_TEMPLATE);
  if (reference !== null && !composed.shipped) {
    // A template from a folder goes through the whole gate first: fail closed.
    const report = validateTemplate(reference);
    if (!report.ok) throw new Error(`Brain template ${reference} does not validate; nothing was created.\n${describe(report.findings)}`);
  }
  if (composed.findings.length > 0) throw new Error(`Brain template ${reference ?? DEFAULT_TEMPLATE} is not usable:\n${describe(composed.findings)}`);
  return composed;
}

export async function runInit(args = []) {
  let vault = resolve(process.cwd(), 'brain');
  let owner = process.env.USERNAME ?? process.env.USER ?? 'me';
  let git = false;
  let template = null;
  try {
    for (let index = 0; index < args.length; index += 1) {
      if (args[index] === '--vault') vault = resolve(value(args, index, '--vault'));
      else if (args[index] === '--owner') owner = value(args, index, '--owner');
      else if (args[index] === '--template') template = value(args, index, '--template');
      else if (args[index] === '--git') git = true;
      else throw new Error(`Unknown init option: ${args[index]}`);
      if (args[index] !== '--git') index += 1;
    }
    if (existsSync(vault) && !statSync(vault).isDirectory()) {
      throw new Error(`Refusing to initialize ${vault}: it is a file, not a folder`);
    }
    if (existsSync(vault) && readdirSync(vault).length > 0) {
      throw new Error(`Refusing to initialize non-empty directory: ${vault}`);
    }
    const composed = loadTemplate(template);
    materializeTemplate(composed, vault, { owner, record: template !== null });
    process.stdout.write(`Initialized Cairn vault at ${vault}\n`);
    // The brain is made: a missing git is a warning, never a half-made brain that a re-run refuses.
    if (git) {
      try {
        execFileSync('git', ['init', '--quiet', vault], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      } catch (error) {
        process.stderr.write(`Warning: git init skipped (${error.code === 'ENOENT' ? 'git not found' : String(error.stderr || error.message).trim().split(/\r?\n/)[0]}). Install git, then run: git init "${vault}"\n`);
      }
    }
    if (template !== null) process.stdout.write(`Template: ${composed.id} ${composed.version} (${composed.zones.length} zones)\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
  process.stdout.write(`Next steps:\n  set CAIRN_BRAIN=${vault}\n  cairn install --dry-run\n`);
  return 0;
}
