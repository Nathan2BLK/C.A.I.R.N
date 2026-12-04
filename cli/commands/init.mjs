import { execFileSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const template = fileURLToPath(new URL('../../vault-template', import.meta.url));

function value(args, index, option) {
  const next = args[index + 1];
  if (!next || next.startsWith('--')) throw new Error(`${option} requires a value`);
  return next;
}

export async function runInit(args = []) {
  let vault = resolve(process.cwd(), 'brain');
  let owner = process.env.USERNAME ?? process.env.USER ?? 'me';
  let git = false;
  try {
    for (let index = 0; index < args.length; index += 1) {
      if (args[index] === '--vault') vault = resolve(value(args, index, '--vault'));
      else if (args[index] === '--owner') owner = value(args, index, '--owner');
      else if (args[index] === '--git') git = true;
      else throw new Error(`Unknown init option: ${args[index]}`);
      if (args[index] !== '--git') index += 1;
    }
    if (existsSync(vault) && readdirSync(vault).length > 0) {
      throw new Error(`Refusing to initialize non-empty directory: ${vault}`);
    }
    mkdirSync(vault, { recursive: true });
    cpSync(template, vault, { recursive: true });
    const configFile = join(vault, '_brain', 'config.json');
    writeFileSync(configFile, readFileSync(configFile, 'utf8')
      .replaceAll('{{owner}}', JSON.stringify(owner).slice(1, -1))
      .replaceAll('{{vault_id}}', basename(vault)));
    for (const note of markdownFiles(vault)) {
      writeFileSync(note, readFileSync(note, 'utf8').replaceAll('{{owner}}', owner));
    }
    if (git) execFileSync('git', ['init', '--quiet', vault]);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
  process.stdout.write(`Initialized Cairn vault at ${vault}\n`);
  process.stdout.write(`Next steps:\n  set CAIRN_BRAIN=${vault}\n  cairn install --dry-run\n`);
  return 0;
}

function markdownFiles(root) {
  const files = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory() && entry.name !== '.git') files.push(...markdownFiles(path));
    else if (entry.isFile() && path.endsWith('.md')) files.push(path);
  }
  return files;
}
