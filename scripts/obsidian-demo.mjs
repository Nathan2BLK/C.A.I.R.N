// Builds a demo vault for previewing the Obsidian baseline: `cairn init`, then ~70 generic notes.
//
//   node scripts/obsidian-demo.mjs <new-folder> [--owner <name>]
//
// The target folder must not exist or be empty (cairn init refuses otherwise). Nothing is real data.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDemoNotes } from '../core/brain/obsidian/demo.mjs';

const args = process.argv.slice(2);
const ownerIndex = args.indexOf('--owner');
const owner = ownerIndex >= 0 ? args[ownerIndex + 1] : 'demo';
const target = args.find((argument, index) => !argument.startsWith('--') && args[index - 1] !== '--owner');
if (!target) {
  process.stderr.write('Usage: node scripts/obsidian-demo.mjs <new-folder> [--owner <name>]\n');
  process.exit(1);
}

const vault = resolve(target);
const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const init = spawnSync(process.execPath, [cli, 'init', '--vault', vault, '--owner', owner], { encoding: 'utf8' });
if (init.status !== 0) {
  process.stderr.write(init.stderr || init.stdout);
  process.exit(init.status ?? 1);
}
const notes = buildDemoNotes({ owner });
for (const [path, text] of notes) {
  const file = join(vault, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, 'utf8');
}
process.stdout.write(`Demo vault with ${notes.size} notes at ${vault}\n`);
