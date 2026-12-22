// A brain template as a creation: the shape of a new brain (its zones, what each holds, the words that
// send questions there), written into one of the user's packs so `cairn init --template <id>` and the
// hub's Add a brain offer it. The draft is plain text a person can fill: one zone per line,
// "Folder: what belongs here (word, word)". The checks are the real gate: the draft is written to a
// scratch folder and run through `validateTemplate`, the same as `cairn brain template validate`.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { uuidv7 } from '../brain/id.mjs';
import { PALETTE } from '../brain/obsidian/generate.mjs';
import { buildCard } from '../brain/templates/card.mjs';
import { composeTemplate } from '../brain/templates/compose.mjs';
import { isPortableName, TEMPLATE_ID_PATTERN, TEMPLATE_SCHEMA } from '../brain/templates/manifest.mjs';
import { FILES_DIR, MANIFEST_FILE, shippedTemplateIds } from '../brain/templates/registry.mjs';
import { validateTemplate } from '../brain/templates/validate.mjs';
import { NOTE_TYPES } from '../brain/validate.mjs';
import { listOf } from './build.mjs';

export const TEMPLATES_DIR = 'brain-templates/';
export const DEFAULT_BASE = 'base';
const text = (value) => (typeof value === 'string' ? value.trim() : '');
// The note types a zone usually holds, in braces: "Folder [team] {decision, gotcha}: …". Shown on the brain's card.
const DEFAULT_TYPES = Object.freeze(['reference', 'procedure']);
const ZONE_LINE = /^([^:()[\]{}]+?)\s*(?:\[([a-z]+)\])?\s*(?:\{([^{}]*)\})?\s*:\s*(.*?)\s*(?:\(([^()]*)\))?\s*$/;
// Labels a zone's new notes get, by the word in brackets after its folder. Without one, Cairn's defaults
// apply (restricted, orange: the owner and their own agents only).
export const ZONE_LABELS = Object.freeze({
  private: Object.freeze({ classification: 'restricted', privacy: 'orange' }),
  sensitive: Object.freeze({ classification: 'restricted', privacy: 'red' }),
  team: Object.freeze({ classification: 'internal', privacy: 'green' }),
});
const labelWord = (defaults) => Object.entries(ZONE_LABELS).find(([, labels]) => labels.classification === defaults?.classification && labels.privacy === defaults?.privacy)?.[0] ?? null;

/** "Accounts: bank accounts and statements (bank, account)" lines to zones; `problems` name the bad lines. */
export function parseZones(value) {
  const zones = [];
  const problems = [];
  for (const line of listOf(value)) {
    const match = ZONE_LINE.exec(line);
    if (!match || !match[4]) { problems.push(`"${line}" is not "Folder: what belongs here (words, for, routing)".`); continue; }
    const folder = match[1].trim();
    if (match[2] && !ZONE_LABELS[match[2]]) { problems.push(`${folder}: [${match[2]}] is not one of ${Object.keys(ZONE_LABELS).map((word) => `[${word}]`).join(', ')}.`); continue; }
    const types = [...new Set((match[3] ?? '').split(',').map((word) => word.trim().toLowerCase()).filter(Boolean))];
    const unknown = types.filter((type) => !NOTE_TYPES.includes(type));
    if (unknown.length) { problems.push(`${folder}: {${unknown.join(', ')}} is not a note type. Use ${NOTE_TYPES.join(', ')}.`); continue; }
    const vocabulary = (match[5] ?? '').split(',').map((word) => word.trim().toLowerCase()).filter(Boolean);
    zones.push({ folder, purpose: match[4].trim().replace(/\.?$/, '.'), vocabulary: vocabulary.length ? [...new Set(vocabulary)] : [folder.toLowerCase()], ...(match[2] ? { defaults: { ...ZONE_LABELS[match[2]] } } : {}), ...(types.length ? { types } : {}) });
  }
  return { zones, problems };
}

/** The zone lines of a manifest, the way the form shows them. */
export function zoneLines(zones = []) {
  const typesOf = (zone) => (Array.isArray(zone.types) && zone.types.length && zone.types.join() !== DEFAULT_TYPES.join() ? ` {${zone.types.join(', ')}}` : '');
  return zones.map((zone) => `${zone.folder}${labelWord(zone.defaults) ? ` [${labelWord(zone.defaults)}]` : ''}${typesOf(zone)}: ${String(zone.purpose ?? '').replace(/\.$/, '')}${zone.vocabulary?.length ? ` (${zone.vocabulary.join(', ')})` : ''}`);
}

// Labels no word in brackets can say (public notes, for example) are kept as the author wrote them.
const keptLabels = (zone) => (zone?.defaults && !labelWord(zone.defaults) ? { defaults: zone.defaults } : {});

function baseOf(draft) {
  const base = text(draft.extends) || DEFAULT_BASE;
  return shippedTemplateIds().includes(base) ? base : DEFAULT_BASE;
}

/**
 * The template.json a draft becomes. Colours the base template does not use yet go first. `before`: the
 * template.json being changed; what the form does not ask (version, omit, a zone's title, colour, roles or
 * labels of its own) is kept for the zones that stay.
 */
export function templateManifest(draft, before = null) {
  const base = baseOf(draft);
  let parent = [];
  try { parent = composeTemplate(base).zones; } catch { parent = []; }
  const used = new Set(parent.map((zone) => zone.colour));
  const colours = [...Object.keys(PALETTE).filter((colour) => !used.has(colour) && colour !== 'grey'),
    ...Object.keys(PALETTE).filter((colour) => used.has(colour) && colour !== 'grey')];
  const { zones } = parseZones(draft.zones);
  const old = new Map((Array.isArray(before?.zones) ? before.zones : []).map((zone) => [zone?.folder, zone]));
  const manifest = {
    schema: TEMPLATE_SCHEMA,
    id: text(draft.id),
    title: text(draft.title),
    description: text(draft.description).replace(/\s*\r?\n\s*/g, ' '),
    version: text(draft.version) || text(before?.version) || '0.1.0',
    ...(text(draft.scope) ? { scope: text(draft.scope).replace(/\s*\r?\n\s*/g, ' ') } : {}),
    extends: base,
    // Paths left out are paths of one base template: they only hold while the base stays the same.
    ...(Array.isArray(before?.omit) && before.extends === base ? { omit: before.omit } : {}),
    zones: zones.map((zone, index) => ({
      folder: zone.folder,
      title: old.get(zone.folder)?.title ?? zone.folder,
      purpose: zone.purpose,
      colour: old.get(zone.folder)?.colour ?? colours[index % colours.length],
      ...(zone.defaults ? { defaults: zone.defaults } : keptLabels(old.get(zone.folder))),
      types: zone.types ?? [...DEFAULT_TYPES],
      vocabulary: zone.vocabulary,
      ...(old.get(zone.folder)?.roles ? { roles: old.get(zone.folder).roles } : {}),
    })),
  };
  return manifest;
}

function indexNote(zone) {
  const summary = `Index of the ${zone.folder} zone: ${zone.purpose}`.replace(/\.$/, '');
  const fitted = summary.length < 40 ? `${summary}, and where to start reading` : summary.slice(0, 200);
  return `---
id: ${uuidv7()}
type: topic
summary: ${JSON.stringify(fitted)}
owner: "{{owner}}"
origin: cairn-brain-template
visibility: personal
classification: ${zone.defaults?.classification ?? 'restricted'}
privacy: ${zone.defaults?.privacy ?? 'orange'}
---

# ${zone.folder}

${zone.purpose}

## Start here

Link the notes a reader should open first.
`;
}

/** The files of the template folder, relative to it: template.json and one index note per zone. */
export function templateFiles(draft, before = null) {
  const manifest = templateManifest(draft, before);
  return [
    { rel: MANIFEST_FILE, content: `${JSON.stringify(manifest, null, 2)}\n`, always: true },
    ...manifest.zones.map((zone) => ({ rel: `${FILES_DIR}/${zone.folder}/${zone.folder}.md`, content: indexNote(zone), always: false })),
  ];
}

/** A template.json back to a draft. */
export function templateDraft(manifest = {}) {
  return {
    id: manifest.id ?? '',
    title: manifest.title ?? '',
    description: manifest.description ?? '',
    scope: manifest.scope ?? '',
    extends: manifest.extends ?? DEFAULT_BASE,
    zones: zoneLines(manifest.zones),
  };
}

/**
 * The template checks: id and zones as a person typed them, then the real gate on a scratch copy.
 * `taken`: Map of template ids already offered (shipped or by a pack) to who offers them.
 * Returns { findings: [{ severity, rule, field, message }], rows }: `rows` are the lines of the card a brain
 * made from it starts with (empty while an error remains).
 */
export function templateFindings(draft, { taken = new Map(), editing = null, before = null } = {}) {
  const findings = [];
  let rows = [];
  const add = (severity, rule, field, message) => findings.push({ severity, rule, field, message });
  const id = text(draft.id);
  if (id && !TEMPLATE_ID_PATTERN.test(id)) add('error', 'template-id', 'id', 'The id is lowercase letters, digits and "-", starts with a letter, at most 40 characters (for example finance).');
  if (id && taken.has(id) && id !== editing) add('error', 'name-taken', 'id', `A brain template named "${id}" already exists (${taken.get(id)}): choose another id.`);
  if (text(draft.extends) && !shippedTemplateIds().includes(text(draft.extends))) add('error', 'template-extends', 'extends', `Start from one of ${shippedTemplateIds().join(', ')}.`);
  const { zones, problems } = parseZones(draft.zones);
  for (const problem of problems) add('error', 'template-zone-line', 'zones', problem);
  let parent = [];
  try { parent = composeTemplate(baseOf(draft)).zones.map((zone) => zone.folder.toLowerCase()); } catch { parent = []; }
  const seen = new Set();
  for (const zone of zones) {
    if (!isPortableName(zone.folder) || zone.folder.startsWith('.') || zone.folder.startsWith('_')) add('error', 'template-zone-folder', 'zones', `"${zone.folder}" is not a folder name that works on Windows (no / \\ : * ? " < > |, not starting with . or _).`);
    else if (parent.includes(zone.folder.toLowerCase())) add('error', 'template-zone-taken', 'zones', `The ${baseOf(draft)} template already has a ${zone.folder} zone: name yours differently, or start from base.`);
    if (seen.has(zone.folder.toLowerCase())) add('error', 'template-zone-twice', 'zones', `${zone.folder} is listed twice.`);
    seen.add(zone.folder.toLowerCase());
    if (zone.vocabulary.length === 1 && zone.vocabulary[0] === zone.folder.toLowerCase()) add('info', 'template-zone-words', 'zones', `${zone.folder}: add a few words in brackets that people use for it (they send questions to this brain).`);
  }
  if (zones.length > 12) add('warn', 'template-zones-many', 'zones', `${zones.length} zones of your own: a brain is easier to file into with 3 to 9.`);
  if (text(draft.description).length > 200) add('warn', 'template-description', 'description', 'Keep the description to one line (200 characters).');
  if (findings.some(({ severity }) => severity === 'error') || !id || !zones.length) return { findings, rows };

  // The real gate: the folder this draft writes, validated the way `cairn init --template` does.
  const scratch = mkdtempSync(join(tmpdir(), 'cairn-author-template-'));
  try {
    const dir = join(scratch, id);
    for (const file of templateFiles(draft, before)) {
      mkdirSync(join(dir, file.rel, '..'), { recursive: true });
      writeFileSync(join(dir, file.rel), file.content);
    }
    const report = validateTemplate(dir);
    for (const finding of report.findings) {
      if (finding.code === 'TEMPLATE_ID_TAKEN') continue;
      const field = /zone|folder|vocabulary|colour/i.test(`${finding.code} ${finding.field ?? ''}`) ? 'zones' : (['id', 'title', 'description', 'scope', 'extends'].includes(String(finding.field)) ? finding.field : 'zones');
      add('error', 'template-invalid', field, finding.message);
    }
    if (!findings.some(({ severity }) => severity === 'error')) {
      const card = buildCard(composeTemplate(dir));
      rows = cardRows(card);
      if (card.privacyCeiling === 'red' && zones.some((zone) => zone.defaults?.privacy === 'red')) {
        add('info', 'template-brain-red', 'zones', `One [sensitive] zone makes the whole brain private (red): an AI tool opens it only when you name it. For a brain Cairn may open by itself, keep ${zones.filter((zone) => zone.defaults?.privacy === 'red').map((zone) => zone.folder).join(', ')} in a brain of its own.`);
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return { findings, rows };
}

const CEILING_INFO = Object.freeze({ green: 'may be shared', orange: 'yours and your own agents\'', red: 'private, opened only when you name it' });
const listed = (words, max) => `${words.slice(0, max).join(', ')}${words.length > max ? ` and ${words.length - max} more` : ''}`;
function cardRows(card) {
  return [
    { label: 'Answers', value: card.scope },
    { label: 'Topics', value: listed(card.topics, 20) },
    { label: 'Opens for the words', value: listed(card.vocabulary, 16) },
    { label: 'Most private note', value: `${card.privacyCeiling}: ${CEILING_INFO[card.privacyCeiling]}` },
    ...card.zones.map((zone) => ({ label: `Zone ${zone.title}`, value: `${zone.purpose}${zone.types.length ? ` Holds ${zone.types.join(', ')} notes.` : ''}` })),
  ];
}
