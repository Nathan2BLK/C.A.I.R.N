// Adopting a brain that does not follow Cairn's format (a colleague's notes, a wiki export, an older vault):
// Cairn writes two small files into its _brain folder, and nothing else. No note is rewritten, moved or
// renamed. From then on:
//   - it is a Cairn brain (it can be written to, indexed, routed to, made the main vault);
//   - its older notes (no Cairn id) are read best effort, as a foreign brain's pages are, with the privacy and
//     classification declared here as their floor (red and confidential until declared: fail closed);
//   - `cairn brain lint` reports each older note once, as a warning (LEGACY_NOTE), never as a failure;
//   - new notes, written by Cairn and its agents, follow Cairn's format and are checked as in any brain.
// Is a full adapter per foreign format worth it? Only for a format many people use (see brain-adapters/okf):
// a brain in an unknown format is read as it is (foreign, read-only) or adopted in place (this file).
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { writeFileAtomic } from '../fs/atomic.mjs';
import { suggestCard, writeCard } from './cards.mjs';
import { DEFAULT_ROLES } from './config.mjs';
import { CLASSIFICATIONS, FOREIGN_DEFAULTS, listForeignNotes, normalizeAdaptation } from './foreign.mjs';
import { parseNote } from './frontmatter.mjs';
import { readFileSync } from 'node:fs';

const PRIVACY = ['green', 'orange', 'red'];
const slug = (text) => String(text ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]+/g, '-')
  .replace(/^[^A-Za-z0-9]+|-+$/g, '').slice(0, 60) || 'brain';

/**
 * What adopting the folder at `path` writes, without writing. Throws (a plain message) when it cannot be
 * adopted: not a folder, already a Cairn brain. `privacy` / `classification` are the floor for its older notes;
 * `adaptation` (from the registry, while it was foreign) says which of their fields to read.
 */
export function adoptPlan(path, { id, owner = 'unknown', privacy, classification, adaptation = null } = {}) {
  const root = resolve(String(path ?? ''));
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`No folder at ${root}.`);
  if (existsSync(join(root, '_brain', 'config.json'))) throw new Error(`${root} is already a Cairn brain (it has _brain/config.json): nothing to adopt.`);
  if (privacy !== undefined && privacy !== null && !PRIVACY.includes(privacy)) throw new Error('privacy must be green, orange or red.');
  if (classification !== undefined && classification !== null && !CLASSIFICATIONS.includes(classification)) throw new Error(`classification must be one of ${CLASSIFICATIONS.join(', ')}.`);
  const legacy = { privacy: privacy ?? FOREIGN_DEFAULTS.privacy, classification: classification ?? FOREIGN_DEFAULTS.classification };
  const fields = normalizeAdaptation(adaptation)?.fields;
  if (fields && Object.keys(fields).length) legacy.fields = fields;
  let notes = 0;
  let withId = 0;
  for (const file of listForeignNotes(root)) {
    notes += 1;
    try { if (parseNote(readFileSync(file, 'utf8')).props?.id) withId += 1; } catch { /* unreadable: counted as an older note */ }
  }
  const config = {
    vault_id: slug(id ?? root.split(/[\\/]/).filter(Boolean).pop()),
    owner: String(owner || 'unknown'),
    schema_version: 2,
    roles: { ...DEFAULT_ROLES },
    conformance: 'tolerant',
    legacy,
    adopted: new Date().toISOString().slice(0, 10),
  };
  const card = { ...suggestCard(root, { foreign: legacy, name: config.vault_id }).card, privacyCeiling: legacy.privacy };
  const notesOut = [
    `${notes - withId === 1 ? '1 note from before Cairn stays' : `${notes - withId} notes from before Cairn stay`} exactly as they are: read best effort, counted as ${legacy.privacy} and ${legacy.classification} until a note says otherwise.`,
    'Only _brain/config.json and _brain/card.json are written. New notes follow Cairn\'s format.',
    ...(privacy === undefined || privacy === null ? ['Its notes count as red (private) until you say what it holds: agents open it only when named.'] : []),
  ];
  return { path: root, config, card, legacy, notes: notesOut, counts: { notes, legacy: notes - withId }, writes: [join(root, '_brain', 'config.json'), join(root, '_brain', 'card.json')] };
}

/** Write what adoptPlan said: the two files, nothing else. Refuses if the folder became a Cairn brain meanwhile. */
export function applyAdopt(plan) {
  if (existsSync(join(plan.path, '_brain', 'config.json'))) throw new Error(`${plan.path} became a Cairn brain meanwhile: nothing written.`);
  mkdirSync(join(plan.path, '_brain'), { recursive: true });
  writeFileAtomic(join(plan.path, '_brain', 'config.json'), `${JSON.stringify(plan.config, null, 2)}\n`);
  const card = writeCard(plan.path, plan.card);
  return { path: plan.path, vaultId: plan.config.vault_id, card, written: plan.writes };
}
