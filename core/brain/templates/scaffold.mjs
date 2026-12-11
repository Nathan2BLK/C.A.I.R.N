// `cairn brain template new`: writes a template folder that passes the validation as it is, so the
// author starts from something that works and edits from there.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { uuidv7 } from '../id.mjs';
import { PALETTE } from '../obsidian/generate.mjs';
import { composeTemplate } from './compose.mjs';
import { isPortableName, TEMPLATE_ID_PATTERN, TEMPLATE_SCHEMA } from './manifest.mjs';
import { FILES_DIR, MANIFEST_FILE, shippedTemplateIds } from './registry.mjs';
import { validateTemplate } from './validate.mjs';

export const DEFAULT_EXTENDS = 'base';

function indexNote(zone) {
  return `---
id: ${uuidv7()}
type: topic
summary: Index of the ${zone} zone, saying what belongs here, what does not, and where to start.
owner: "{{owner}}"
origin: cairn-brain-template
visibility: personal
classification: internal
privacy: orange
---

# ${zone}

## What goes here

Describe the notes that belong in \`${zone}/\`.

## What does not

Name the zone that takes what is often filed here by mistake.

## Start here

Link the notes a reader should open first.
`;
}

/**
 * @param {{id: string, dir?: string, extends?: string, zones?: string[], cwd?: string}} options
 * @returns {{dir: string, written: string[], report: object}}
 */
export function scaffoldTemplate({ id, dir, extends: base = DEFAULT_EXTENDS, zones = [], cwd = process.cwd() }) {
  if (typeof id !== 'string' || !TEMPLATE_ID_PATTERN.test(id)) {
    throw new Error('Template id must be lowercase letters, digits and dashes, starting with a letter.');
  }
  const shipped = shippedTemplateIds();
  if (shipped.includes(id)) throw new Error(`"${id}" is a template shipped with Cairn; choose another id.`);
  if (!shipped.includes(base)) throw new Error(`--extends must be one of ${shipped.join(', ')}.`);
  const parent = composeTemplate(base);
  const taken = new Set(parent.zones.map((zone) => zone.folder.toLowerCase()));
  const seen = new Set();
  for (const zone of zones) {
    if (!isPortableName(zone) || zone.startsWith('.') || zone.startsWith('_')) throw new Error(`Zone "${zone}" is not a folder name that is valid on Windows.`);
    if (taken.has(zone.toLowerCase())) throw new Error(`Zone "${zone}" already exists in the ${base} template.`);
    if (seen.has(zone.toLowerCase())) throw new Error(`Zone "${zone}" is listed twice.`);
    seen.add(zone.toLowerCase());
  }
  const target = resolve(cwd, dir ?? id);
  // Never write into a folder that holds something: a scaffold must not overwrite work.
  const created = !existsSync(target);
  if (!created && readdirSync(target).length > 0) throw new Error(`Refusing to write into non-empty directory: ${target}`);

  // Colours the base does not use yet come first, so new zones are told apart at a glance.
  const used = new Set(parent.zones.map((zone) => zone.colour));
  const colours = [...Object.keys(PALETTE).filter((colour) => !used.has(colour) && colour !== 'grey'),
    ...Object.keys(PALETTE).filter((colour) => used.has(colour) && colour !== 'grey')];
  const manifest = {
    schema: TEMPLATE_SCHEMA,
    id,
    title: `${id[0].toUpperCase()}${id.slice(1)} brain`,
    description: `Brain template ${id}: replace this line with what the brain holds.`,
    version: '0.1.0',
    extends: base,
    zones: zones.map((zone, index) => ({
      folder: zone,
      title: zone,
      purpose: `Replace with one line saying what belongs in ${zone}.`,
      colour: colours[index % colours.length],
      types: ['reference', 'procedure'],
      vocabulary: [zone.toLowerCase()],
    })),
  };
  const written = [];
  try {
    mkdirSync(join(target, FILES_DIR), { recursive: true });
    writeFileSync(join(target, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
    written.push(MANIFEST_FILE);
    for (const zone of zones) {
      mkdirSync(join(target, FILES_DIR, zone), { recursive: true });
      writeFileSync(join(target, FILES_DIR, zone, `${zone}.md`), indexNote(zone));
      written.push(`${FILES_DIR}/${zone}/${zone}.md`);
    }
    const report = validateTemplate(target);
    if (!report.ok) throw new Error(`The scaffold does not validate: ${report.findings.map(({ code, message }) => `${code}: ${message}`).join(' ')}`);
    return { dir: target, written, report };
  } catch (cause) {
    // Leave nothing half-written behind.
    if (created) rmSync(target, { recursive: true, force: true });
    else for (const entry of readdirSync(target)) rmSync(join(target, entry), { recursive: true, force: true });
    throw cause;
  }
}
