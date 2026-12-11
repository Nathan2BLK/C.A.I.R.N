#!/usr/bin/env node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeCodeAdapter, pluginDirectory } from './index.mjs';

// Writes the generated plugin into a folder, without touching ~/.claude or ~/.cairn. Used to hand
// the plugin to the official validator (`claude plugin validate <dir> --strict`) and to try it for
// one session (`claude --plugin-dir <dir>`).
//
//   node adapters/claude-code/render-plugin.mjs --out <dir> [--packs core,dev,brain-skill]

/** Renders the plugin for `packs` into `out` and returns the files written, relative to `out`. */
export async function renderPluginTo(out, { packs, models } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'cairn-claude-code-render-'));
  try {
    const root = join(home, '.cairn');
    const source = pluginDirectory(root);
    const entries = await claudeCodeAdapter.render({
      home: root,
      ...(packs ? { packs: new Set(packs) } : {}),
      models: models ?? { tierOverrides: {}, modelMappings: {}, presets: {}, activePreset: null },
    });
    const written = [];
    for (const entry of entries) {
      const path = relative(source, entry.path);
      if (path.startsWith('..')) continue; // the rendered copy and its manifest stay in ~/.cairn
      const target = join(resolve(out), path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, entry.content);
      written.push(path.replaceAll('\\', '/'));
    }
    return written.sort((left, right) => left.localeCompare(right));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function option(args, name) {
  const index = args.indexOf(name);
  return index === -1 ? null : args[index + 1] ?? null;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const out = option(args, '--out');
  if (!out) {
    console.error('Usage: render-plugin.mjs --out <dir> [--packs <name,name>]');
    process.exit(2);
  }
  const packs = option(args, '--packs')?.split(',').map((name) => name.trim()).filter(Boolean);
  const files = await renderPluginTo(out, { packs });
  console.log(`Wrote ${files.length} files to ${resolve(out)}`);
}
