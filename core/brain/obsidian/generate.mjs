// Generates the parts of the vault template's `.obsidian/` that derive from Cairn's note schema:
// `types.json` (property types) and `graph.json` (one colour group per note type).
// Source of truth: NOTE_TYPES and the required properties in core/brain/validate.mjs.
// A test fails when vault-template/.obsidian differs from this output.
//
//   node core/brain/obsidian/generate.mjs            # check the template (exit 1 when it differs)
//   node core/brain/obsidian/generate.mjs --write    # regenerate the template files
//   node core/brain/obsidian/generate.mjs --write <vault-dir>
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NOTE_TYPES, REQUIRED_PROPERTIES } from '../validate.mjs';

export const TEMPLATE_ROOT = fileURLToPath(new URL('../../../vault-template', import.meta.url));

// Obsidian property types. Required properties are all text; the optional ones are those the
// Bases views and note types use. Add a property here when a Base or template starts using it.
export const OPTIONAL_PROPERTY_TYPES = Object.freeze({
  status: 'text',
  state: 'text',
  confidence: 'text',
  topics: 'multitext',
  tags: 'tags',
  aliases: 'aliases',
  related: 'multitext',
  sources: 'multitext',
  supersedes: 'multitext',
  superseded_by: 'text',
  decided: 'date',
  verified: 'date',
  created: 'date',
  updated: 'date',
  as_of: 'date',
  kind: 'text',
  repo_path: 'text',
  remote: 'text',
  team_kind: 'text',
  lead: 'text',
  owns: 'multitext',
  members: 'multitext',
  systems: 'multitext',
  team: 'text',
  role: 'text',
  url: 'text',
  source_status: 'text',
  parent: 'text',
});

// One palette for the whole vault: the graph colour groups here and the file explorer in
// `.obsidian/snippets/cairn-explorer.css` use the same hex values (a test compares them).
// Soft pastels that read on a dark graph canvas; the explorer snippet darkens them on light themes.
// Thirteen categories are more than any palette separates perfectly, so colour is a hint, not the only cue.
export const PALETTE = Object.freeze({
  rosewater: 'F5E0DC',
  flamingo: 'F2CDCD',
  maroon: 'EBA0AC',
  pink: 'F5C2E7',
  mauve: 'CBA6F7',
  red: 'F38BA8',
  peach: 'FAB387',
  yellow: 'F9E2AF',
  green: 'A6E3A1',
  teal: '94E2D5',
  sky: '89DCEB',
  sapphire: '74C7EC',
  blue: '89B4FA',
  lavender: 'B4BEFE',
  grey: '9399B2',
});

// Vault layer (top-level folder role) -> palette colour. Used by the explorer snippet.
export const LAYER_COLOURS = Object.freeze({
  Journal: 'blue',
  Knowledge: 'mauve',
  Maps: 'yellow',
  People: 'maroon',
  Procedures: 'green',
  Sources: 'sky',
  Systems: 'teal',
  Teams: 'lavender',
  Work: 'peach',
  Inbox: 'red',
});

// Note type -> palette colour. A work-item is a ticket, so it takes the Work (peach) colour.
export const NOTE_TYPE_PALETTE = Object.freeze({
  decision: 'mauve',
  gotcha: 'red',
  concept: 'sapphire',
  reference: 'grey',
  procedure: 'green',
  system: 'teal',
  team: 'lavender',
  person: 'maroon',
  topic: 'yellow',
  'work-item': 'peach',
  workstream: 'pink',
  source: 'sky',
  daily: 'blue',
});

export const NOTE_TYPE_COLOURS = Object.freeze(Object.fromEntries(
  Object.entries(NOTE_TYPE_PALETTE).map(([type, name]) => [type, PALETTE[name]]),
));

// Graph forces and display, tuned so a vault of tens of notes reads as clusters around its
// systems and teams rather than a hairball (strong repel, short links) or loose dots (weak centre).
export const GRAPH_DISPLAY = Object.freeze({
  'collapse-filter': false,
  showTags: false,
  showAttachments: false,
  hideUnresolved: true,
  showOrphans: false,
  'collapse-color-groups': false,
  'collapse-display': false,
  showArrow: false,
  textFadeMultiplier: -0.8,
  nodeSizeMultiplier: 1.35,
  lineSizeMultiplier: 0.7,
  'collapse-forces': false,
  centerStrength: 0.35,
  repelStrength: 13,
  linkStrength: 0.9,
  linkDistance: 110,
});

export function generateTypes() {
  const types = {};
  for (const property of REQUIRED_PROPERTIES) types[property] = 'text';
  for (const [property, type] of Object.entries(OPTIONAL_PROPERTY_TYPES)) {
    if (types[property] === undefined) types[property] = type;
  }
  return { types };
}

export const GRAPH_SEARCH = '-path:Templates -path:Maps -path:_brain -path:Journal -path:docs/agent -file:AGENTS -file:log -file:Home';

export function generateGraph() {
  const missing = NOTE_TYPES.filter((type) => !NOTE_TYPE_COLOURS[type]);
  if (missing.length > 0) throw new Error(`No graph colour for note type(s): ${missing.join(', ')}. Add them to NOTE_TYPE_PALETTE.`);
  return {
    // Templates carry a note type; Bases, AGENTS, Home, log and the daily notes only list or link everything: none of them is knowledge.
    search: GRAPH_SEARCH,
    ...GRAPH_DISPLAY,
    colorGroups: NOTE_TYPES.map((type) => ({
      query: `[type:${type}]`,
      color: { a: 1, rgb: Number.parseInt(NOTE_TYPE_COLOURS[type], 16) },
    })),
  };
}

export const renderJson = (value) => `${JSON.stringify(value, null, 2)}\n`;

/** @returns {Map<string, string>} vault-relative path -> exact file text (LF, no BOM) */
export function generateFiles() {
  return new Map([
    ['.obsidian/types.json', renderJson(generateTypes())],
    ['.obsidian/graph.json', renderJson(generateGraph())],
  ]);
}

// Git may check files out with CRLF; compare line endings loosely, bytes otherwise.
const normalise = (text) => text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');

/** @returns {{ok: boolean, differences: Array<{path: string, reason: 'missing'|'different'}>}} */
export function checkFiles(root = TEMPLATE_ROOT) {
  const differences = [];
  for (const [path, text] of generateFiles()) {
    const file = join(root, path);
    if (!existsSync(file)) differences.push({ path, reason: 'missing' });
    else if (normalise(readFileSync(file, 'utf8')) !== text) differences.push({ path, reason: 'different' });
  }
  return { ok: differences.length === 0, differences };
}

export function writeFiles(root = TEMPLATE_ROOT) {
  const written = [];
  for (const [path, text] of generateFiles()) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text, 'utf8');
    written.push(path);
  }
  return written;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const write = args.includes('--write');
  const root = args.find((argument) => !argument.startsWith('--')) ?? TEMPLATE_ROOT;
  if (write) {
    for (const path of writeFiles(root)) process.stdout.write(`wrote ${path}\n`);
  } else {
    const { ok, differences } = checkFiles(root);
    for (const { path, reason } of differences) process.stdout.write(`${path}: ${reason}\n`);
    process.stdout.write(ok ? 'Obsidian generated files are up to date.\n' : 'Run with --write to regenerate.\n');
    process.exitCode = ok ? 0 : 1;
  }
}
