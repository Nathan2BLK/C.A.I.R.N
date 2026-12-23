// The brain explorer's graph (GET /api/brain/graph, `cairn brain graph --json`): every note a reader may see,
// the links between them, and the links that point at a note nobody has written yet ("wanted" notes).
// Read straight from the Markdown, nothing written. Same visibility rules as the hub's brain scan:
// privacy red behind `showRestricted` for a brain of your own, the cross-brain classification ceiling
// (`audience`) for a shared brain, the foreign floor for a foreign brain. A link to a note the reader may
// not see is dropped and counted (`hidden.links`), never shown as a wanted note: its name stays out too.
import { readFileSync, statSync } from 'node:fs';
import { basename, dirname, posix, relative } from 'node:path';
import { parseNote } from './frontmatter.mjs';
import { classificationAllowed, isEligibleNote } from './retrieval.mjs';
import { classificationOf, isRed, privacyOf } from './labels.mjs';
import { foreignProps, legacyProfile, listForeignNotes, readForeignNote } from './foreign.mjs';
import { loadVaultZones, zoneOfPath } from './templates/zones.mjs';
import { fold } from './text.mjs';
import { unlinkedMentions } from './unlinked.mjs';
import { isRawLayerFile, listNotes } from './vault.mjs';

export const BRAIN_GRAPH_SCHEMA = 'cairn.brain-graph/1';
export const DEFAULT_GRAPH_MAX = 4000;

const WIKILINK = /\[\[([^\]|#^]*)(?:[#^][^\]|]*)?(?:\|[^\]]*)?\]\]/g;
const MD_LINK = /\[[^\]]*\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g;
const ATTACHMENT = /\.(png|jpe?g|gif|svg|webp|avif|bmp|pdf|mp3|mp4|m4a|mov|webm|wav|ogg|zip|canvas|excalidraw|base)$/i;
const SKIPPED_PROPERTIES = new Set(['id', 'summary', 'title', 'type', 'created', 'updated', 'privacy', 'classification']);
const listValue = (value) => (Array.isArray(value) ? value.map(String) : value ? [String(value)] : []);
// Code is not prose: a [[link]] inside a fence or backticks is an example, not a link.
const withoutCode = (body) => body.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, '').replace(/`[^`\n]*`/g, '');
const notLinted = (path, props) => isRawLayerFile(path, props) || /^(templates\/|journal\/|log\.md$)/i.test(path);

/** Every link a note makes: typed (a frontmatter property holding [[links]]) or a mention in the text. */
export function noteLinks(props, body) {
  const links = [];
  for (const [key, value] of Object.entries(props ?? {})) {
    if (SKIPPED_PROPERTIES.has(key.toLowerCase())) continue;
    for (const item of listValue(value)) for (const match of item.matchAll(WIKILINK)) links.push({ rel: key.toLowerCase(), target: match[1].trim(), kind: 'wiki' });
  }
  const text = withoutCode(String(body ?? ''));
  for (const match of text.matchAll(WIKILINK)) links.push({ rel: 'mentions', target: match[1].replace(/\\$/, '').trim(), kind: 'wiki' });
  for (const match of text.matchAll(MD_LINK)) {
    const target = match[1];
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) continue; // web, mail, obsidian://, anchors
    let decoded = target.split('#')[0];
    try { decoded = decodeURIComponent(decoded); } catch { /* keep it as written */ }
    if (!/\.md$/i.test(decoded) && !ATTACHMENT.test(decoded)) continue;
    links.push({ rel: 'mentions', target: decoded, kind: 'path' });
  }
  return links.filter((link) => link.target);
}

function readVisible(vault, { audience, foreign, showRestricted }) {
  const notes = [];
  const hiddenNames = new Set();
  let hidden = 0;
  let skipped = 0;
  const hide = (path, props) => {
    hidden += 1;
    for (const name of [props.title, basename(path, '.md'), path.replace(/\.md$/i, '')]) if (name) hiddenNames.add(fold(name));
  };
  // Labels read through labels.mjs: a label written oddly (case, spaces, unknown word) counts as red/restricted.
  const sees = (props) => (!audience || classificationAllowed(classificationOf(props), audience))
    && (!isRed(props) || (!audience && !foreign && showRestricted));
  if (foreign) {
    for (const file of listForeignNotes(vault)) {
      let note;
      try { note = readForeignNote(vault, file, foreign); } catch { skipped += 1; continue; }
      const { path, parsed: { props, body } } = note;
      if (!sees(props)) { hide(path, props); continue; }
      notes.push({ file, path, props, body });
    }
    return { notes, hidden, hiddenNames, skipped };
  }
  const legacy = legacyProfile(vault);
  for (const file of listNotes(vault)) {
    const path = relative(vault, file).replaceAll('\\', '/');
    let parsed;
    try { parsed = parseNote(readFileSync(file, 'utf8')); } catch { skipped += 1; continue; }
    if (legacy && !parsed.props?.id && !notLinted(path, parsed.props)) parsed = { ...parsed, props: foreignProps(path, parsed, legacy) };
    const { props, body } = parsed;
    if (!isEligibleNote(path, props) || /^(templates\/|journal\/)/i.test(path)) { skipped += 1; continue; }
    if (!sees(props)) { hide(path, props); continue; }
    notes.push({ file, path, props, body });
  }
  return { notes, hidden, hiddenNames, skipped };
}

const titleOf = (path, props, body) => String(props.title ?? String(body).match(/^#\s+(.+)$/m)?.[1] ?? basename(path, '.md'));
function updatedOf(file, props) {
  if (props.updated) return String(props.updated).slice(0, 10);
  try { return statSync(file).mtime.toISOString().slice(0, 10); } catch { return null; }
}

/**
 * @param {string} vault the brain folder
 * @param {{audience?: string|null, foreign?: object|null, showRestricted?: boolean, max?: number, id?: string|null, now?: Date}} [options]
 * @returns {object} `cairn.brain-graph/1`: nodes, wanted (unresolved targets), directed links, unlinked (a note named without a link), groups and what was left out
 */
export function brainGraph(vault, { audience = null, foreign = null, showRestricted = false, max = DEFAULT_GRAPH_MAX, id = null, now = new Date() } = {}) {
  if (!Number.isInteger(max) || max < 1) throw new Error('max must be a whole number of 1 or more');
  const zones = foreign ? [] : loadVaultZones(vault);
  const { notes, hidden, hiddenNames, skipped } = readVisible(vault, { audience, foreign, showRestricted });
  const byName = new Map();
  const byPath = new Map();
  for (const note of notes) {
    note.title = titleOf(note.path, note.props, note.body);
    byPath.set(fold(note.path), note);
    for (const name of [note.title, basename(note.path, '.md'), note.path.replace(/\.md$/i, ''), ...listValue(note.props.aliases)]) {
      const key = fold(String(name).trim());
      if (key && !byName.has(key)) byName.set(key, note);
    }
  }
  const resolve = (from, link) => {
    if (link.kind === 'path') {
      const joined = posix.normalize(posix.join(dirname(from.path).replaceAll('\\', '/'), link.target)).replace(/^\.\//, '');
      return byPath.get(fold(joined)) ?? byPath.get(fold(link.target.replace(/^\/+/, ''))) ?? null;
    }
    const target = link.target.replace(/\.md$/i, '');
    return byName.get(fold(target)) ?? byName.get(fold(basename(target))) ?? null;
  };

  const pairs = new Map(); // "from\0to" (directed) -> {source, target, rels:Set, weight}
  const wanted = new Map(); // folded name -> {title, refs, from:Set}
  let hiddenLinks = 0;
  let attachments = 0;
  for (const note of notes) {
    for (const link of noteLinks(note.props, note.body)) {
      if (ATTACHMENT.test(link.target)) { attachments += 1; continue; }
      const other = resolve(note, link);
      if (!other) {
        const key = fold(link.target.replace(/\.md$/i, ''));
        if (hiddenNames.has(key) || hiddenNames.has(fold(basename(link.target, '.md')))) { hiddenLinks += 1; continue; }
        const w = wanted.get(key) ?? { title: basename(link.target.replace(/\.md$/i, '')), refs: 0, from: new Set() };
        w.refs += 1;
        w.from.add(note.path);
        wanted.set(key, w);
        continue;
      }
      if (other === note) continue;
      const k = `${note.path}\0${other.path}`;
      const edge = pairs.get(k) ?? { source: note.path, target: other.path, rels: new Set(), weight: 0 };
      if (!edge.rels.has(link.rel)) edge.weight += link.rel === 'mentions' ? 1 : 2;
      edge.rels.add(link.rel);
      pairs.set(k, edge);
    }
  }
  const degree = new Map(notes.map((note) => [note.path, 0]));
  for (const edge of pairs.values()) {
    degree.set(edge.source, degree.get(edge.source) + 1);
    degree.set(edge.target, degree.get(edge.target) + 1);
  }
  // Over `max`: the most linked notes stay (topics first); ties by path, so the same brain gives the same graph.
  const ranked = [...notes].sort((a, b) => Number(b.props.type === 'topic') - Number(a.props.type === 'topic')
    || degree.get(b.path) - degree.get(a.path) || a.path.localeCompare(b.path));
  const kept = new Set(ranked.slice(0, max).map(({ path }) => path));
  const groupOf = (path) => (foreign ? null : zoneOfPath(zones, path)?.folder) ?? (path.includes('/') ? path.split('/')[0] : '(root)');
  const nodes = notes.filter(({ path }) => kept.has(path)).sort((a, b) => a.path.localeCompare(b.path)).map((note) => ({
    id: note.path,
    title: note.title,
    type: String(note.props.type),
    group: groupOf(note.path),
    updated: updatedOf(note.file, note.props),
    created: note.props.created ? String(note.props.created).slice(0, 10) : null,
    summary: String(note.props.summary ?? '').slice(0, 280),
    topics: listValue(note.props.topics).map((topic) => topic.replace(/^\[\[|\]\]$/g, '')).slice(0, 12),
    privacy: privacyOf(note.props),
    classification: classificationOf(note.props),
  }));
  const links = [...pairs.values()].filter((edge) => kept.has(edge.source) && kept.has(edge.target))
    .sort((a, b) => a.source.localeCompare(b.source) || a.target.localeCompare(b.target))
    .map(({ source, target, rels, weight }) => ({ source, target, rels: [...rels].sort(), weight }));
  const wantedList = [...wanted.entries()].map(([key, w]) => ({ id: `?${key}`, title: w.title, refs: w.refs, from: [...w.from].filter((path) => kept.has(path)).sort() }))
    .filter((w) => w.from.length).sort((a, b) => b.refs - a.refs || a.id.localeCompare(b.id));
  // Among the notes on the map only, so the name of a hidden note can never come back through its text.
  const unlinked = unlinkedMentions(notes.filter(({ path }) => kept.has(path)), (a, b) => pairs.has(`${a}\0${b}`) || pairs.has(`${b}\0${a}`));
  const groups = [...new Set(nodes.map(({ group }) => group))].sort((a, b) => a.localeCompare(b))
    .map((name) => ({ name, zone: zones.some(({ folder }) => folder === name), notes: nodes.filter(({ group }) => group === name).length }));
  return {
    schema: BRAIN_GRAPH_SCHEMA,
    brain: { id },
    generatedAt: now.toISOString(),
    max,
    nodes,
    links,
    wanted: wantedList,
    unlinked: unlinked.pairs,
    groups,
    total: { notes: notes.length, links: pairs.size, unlinked: unlinked.total },
    cut: { notes: notes.length - nodes.length },
    hidden: { notes: hidden, links: hiddenLinks },
    skipped: { files: skipped, attachments },
  };
}
