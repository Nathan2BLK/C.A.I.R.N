// `cairn brain map`: a picture of a brain for a presentation. Notes grouped by zone (or top folder),
// topic notes as hubs, and the strongest links between them. Read straight from the Markdown (no
// index is built or needed). Every note crosses the same classification ceiling as a cross-brain read
// (public and internal only), whichever brain is mapped, because a map is made to be shown. Whatever
// is left out (above the ceiling, over --max, unresolved links) is counted in the result.
import { readFileSync } from 'node:fs';
import { basename, relative } from 'node:path';
import { idMaker } from '../diagram/render.mjs';
import { parseNote } from './frontmatter.mjs';
import { CROSS_BRAIN_AUDIENCE, classificationAllowed, isEligibleNote } from './retrieval.mjs';
import { loadVaultZones, zoneOfPath } from './templates/zones.mjs';
import { fold } from './text.mjs';
import { listNotes } from './vault.mjs';

export const BRAIN_MAP_SCHEMA = 'cairn.brain-map/1';
export const DEFAULT_MAP_MAX = 40;
const WIKILINK = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;
// A link in a typed property (topics, systems, related...) says more than a mention in the body.
const TYPED_WEIGHT = 2;
const MENTION_WEIGHT = 1;
const SKIPPED_PROPERTIES = new Set(['id', 'summary']);

const listValue = (value) => (Array.isArray(value) ? value.map(String) : value ? [String(value)] : []);
const titleOf = (path, props, body) => String(props.title ?? body.match(/^#\s+(.+)$/m)?.[1] ?? basename(path, '.md'));

function readNotes(vault) {
  const notes = [];
  let withheld = 0;
  let untyped = 0; // untyped notes, raw working files, templates and the journal
  for (const file of listNotes(vault)) {
    const path = relative(vault, file).replaceAll('\\', '/');
    let parsed;
    try { parsed = parseNote(readFileSync(file, 'utf8')); } catch { untyped += 1; continue; }
    const { props, body } = parsed;
    // Same scope as `cairn brain lint`: typed notes, without raw working files, templates and the journal.
    if (!isEligibleNote(path, props) || /^(templates\/|journal\/)/i.test(path)) { untyped += 1; continue; }
    if (!classificationAllowed(props.classification ?? null, CROSS_BRAIN_AUDIENCE)) { withheld += 1; continue; }
    const links = [];
    for (const [key, value] of Object.entries(props)) {
      if (SKIPPED_PROPERTIES.has(key.toLowerCase())) continue;
      for (const item of listValue(value)) for (const match of item.matchAll(WIKILINK)) links.push({ rel: key.toLowerCase(), target: match[1].trim() });
    }
    for (const match of body.matchAll(WIKILINK)) links.push({ rel: 'mentions', target: match[1].trim() });
    notes.push({ path, title: titleOf(path, props, body), type: String(props.type), links });
  }
  return { notes, withheld, untyped };
}

/**
 * @param {string} vault the brain folder
 * @param {{max?: number, id?: string|null}} [options] `max` caps the notes shown (the most linked first)
 * @returns {{schema, brain, groups, nodes, edges, cut: {notes, edges}, withheld, unresolved, total: {notes, edges}}}
 */
export function brainMap(vault, { max = DEFAULT_MAP_MAX, id = null } = {}) {
  if (!Number.isInteger(max) || max < 1) throw new Error('--max must be a whole number of 1 or more');
  const zones = loadVaultZones(vault);
  const { notes, withheld, untyped } = readNotes(vault);
  const byName = new Map();
  for (const note of notes) {
    for (const name of [note.title, basename(note.path, '.md'), note.path.replace(/\.md$/, '')]) {
      const key = fold(name);
      if (key && !byName.has(key)) byName.set(key, note);
    }
  }
  // One undirected edge per pair; its weight adds every link between them, either way.
  const pairs = new Map();
  let unresolved = 0;
  for (const note of notes) {
    const seen = new Set();
    for (const { rel, target } of note.links) {
      const other = byName.get(fold(target)) ?? byName.get(fold(basename(target)));
      if (!other) { unresolved += 1; continue; }
      if (other === note || seen.has(`${rel}\0${other.path}`)) continue;
      seen.add(`${rel}\0${other.path}`);
      const [a, b] = [note.path, other.path].sort();
      const key = `${a}\0${b}`;
      const edge = pairs.get(key) ?? { from: a, to: b, weight: 0, rels: new Set() };
      edge.weight += rel === 'mentions' ? MENTION_WEIGHT : TYPED_WEIGHT;
      edge.rels.add(rel);
      pairs.set(key, edge);
    }
  }
  const degree = new Map(notes.map((note) => [note.path, 0]));
  for (const edge of pairs.values()) {
    degree.set(edge.from, degree.get(edge.from) + edge.weight);
    degree.set(edge.to, degree.get(edge.to) + edge.weight);
  }
  // Topic hubs first, then the most linked notes; ties by path, so the map is the same every run.
  const ranked = [...notes].sort((a, b) => Number(b.type === 'topic') - Number(a.type === 'topic')
    || degree.get(b.path) - degree.get(a.path) || a.path.localeCompare(b.path));
  const kept = new Set(ranked.slice(0, max).map(({ path }) => path));
  const edgeCap = max * 2;
  const candidates = [...pairs.values()].filter((edge) => kept.has(edge.from) && kept.has(edge.to))
    .sort((a, b) => b.weight - a.weight || a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  const edges = candidates.slice(0, edgeCap).map(({ from, to, weight, rels }) => ({ from, to, weight, rels: [...rels].sort() }));
  const groupOf = (path) => zoneOfPath(zones, path)?.folder ?? (path.includes('/') ? path.split('/')[0] : '(root)');
  const nodes = ranked.filter(({ path }) => kept.has(path)).map((note) => ({
    path: note.path, title: note.title, type: note.type, group: groupOf(note.path), degree: degree.get(note.path),
  }));
  const groups = [...new Set(nodes.map(({ group }) => group))].sort((a, b) => a.localeCompare(b))
    .map((name) => ({ name, notes: nodes.filter(({ group }) => group === name).length, zone: zones.some(({ folder }) => folder === name) }));
  return {
    schema: BRAIN_MAP_SCHEMA,
    brain: { id, path: vault },
    max,
    groups,
    nodes,
    edges,
    total: { notes: notes.length, edges: pairs.size },
    cut: { notes: notes.length - nodes.length, edges: pairs.size - edges.length },
    withheld: { notes: withheld, ceiling: CROSS_BRAIN_AUDIENCE },
    skipped: { untyped },
    unresolved: { links: unresolved },
  };
}

/** One line saying what the map leaves out, or null when it shows everything. */
export function mapOmissions(map) {
  const parts = [];
  if (map.cut.notes > 0) parts.push(`${map.cut.notes} of ${map.total.notes} notes cut by --max ${map.max}`);
  if (map.cut.edges > 0) parts.push(`${map.cut.edges} of ${map.total.edges} links cut`);
  if (map.withheld.notes > 0) parts.push(`${map.withheld.notes} notes above ${map.withheld.ceiling} withheld`);
  if (map.unresolved.links > 0) parts.push(`${map.unresolved.links} links point at no note of the brain`);
  return parts.length ? parts.join('; ') : null;
}

/** The brain map as the diagram model of core/diagram/render.mjs. */
export function brainDiagram(map) {
  const nodeId = idMaker('node');
  const groupId = idMaker('group');
  const omissions = mapOmissions(map);
  return {
    title: `Brain ${map.brain.id ?? basename(map.brain.path)}${omissions ? ` (${omissions})` : ''}`,
    direction: 'LR',
    groups: map.groups.map(({ name, zone }) => ({ id: groupId(name), label: zone ? `zone ${name}` : name })),
    nodes: map.nodes.map((note) => ({
      id: nodeId(note.path), label: note.title, lines: [note.type], group: groupId(note.group), shape: note.type === 'topic' ? 'hub' : 'box',
    })),
    edges: map.edges.map((edge) => ({ from: nodeId(edge.from), to: nodeId(edge.to), weight: edge.weight, undirected: true, ...(edge.rels.includes('mentions') && edge.rels.length === 1 ? {} : { label: edge.rels.filter((rel) => rel !== 'mentions').join(', ') }) })),
  };
}
