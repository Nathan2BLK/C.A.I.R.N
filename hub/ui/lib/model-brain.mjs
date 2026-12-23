// View models for the Brain screen: /api/brain/context, /search, /note and /health (docs/hub/API.md).
import { cairn as stoneCairn } from './stones.mjs';
import { plainNote } from './format.mjs';
// Screens never read raw API fields; when the brain contract moves, only this file changes.
// Pure functions only (no DOM), so test/hub-ui-brain-team.test.mjs can run them under Node.

/** Note types the core accepts as a search filter (core/brain/validate.mjs NOTE_TYPES). */
export const NOTE_TYPES = ['decision', 'gotcha', 'concept', 'reference', 'procedure', 'system', 'team', 'person', 'topic', 'work-item', 'workstream', 'source', 'daily'];

/** Plain names and one-line meanings for every note type the vault uses. */
export const TYPE_INFO = {
  decision: { label: 'Decision', plural: 'decisions', hint: 'A choice that was made, and why' },
  gotcha: { label: 'Gotcha', plural: 'gotchas', hint: 'A trap someone fell into, and how to avoid it' },
  concept: { label: 'Concept', plural: 'concepts', hint: 'An idea, explained once' },
  reference: { label: 'Reference', plural: 'references', hint: 'Facts to look up' },
  procedure: { label: 'Procedure', plural: 'procedures', hint: 'Steps to follow' },
  system: { label: 'System', plural: 'systems', hint: 'A system: what it is and how it works' },
  team: { label: 'Team', plural: 'team notes', hint: 'A team and what it owns' },
  person: { label: 'Person', plural: 'people', hint: 'Who someone is and what they work on' },
  topic: { label: 'Map', plural: 'maps', hint: 'A map that links the notes of one topic' },
  source: { label: 'Source', plural: 'sources', hint: 'Where a fact came from' },
  'work-item': { label: 'Work item', plural: 'work items', hint: 'A ticket or task with its context' },
  workstream: { label: 'Workstream', plural: 'workstreams', hint: 'A longer stream of work and its notes' },
  daily: { label: 'Daily', plural: 'daily notes', hint: 'A day’s log' },
  ticket: { label: 'Ticket', plural: 'tickets', hint: 'A ticket and its context' },
};

// Most useful types first in the filter row; the rest follow by count.
const TYPE_PRIORITY = ['gotcha', 'decision', 'procedure', 'concept', 'system', 'reference', 'topic'];

export const typeLabel = (t) => (TYPE_INFO[t] ? TYPE_INFO[t].label : String(t || 'Note').replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()));
export const typeHint = (t) => (TYPE_INFO[t] ? TYPE_INFO[t].hint : '');
export const typePlural = (t) => (TYPE_INFO[t] ? TYPE_INFO[t].plural : `${typeLabel(t).toLowerCase()} notes`);

/** Address of one note on the Brain screen (#/brain?note=<path>): the palette and links open notes there. */
export const brainNoteHash = (path) => `#/brain?note=${encodeURIComponent(String(path || ''))}`;

/** Classification (frontmatter) -> word, tone and meaning. Missing means restricted (fail-closed, SECURITY.md). */
export const CLASSIFICATION = {
  public: { label: 'Public', tone: 'neutral', hint: 'Can be shared outside the company.' },
  internal: { label: 'Internal', tone: 'neutral', hint: 'For people inside the company.' },
  confidential: { label: 'Confidential', tone: 'neutral', hint: 'Only for the people who need it.' },
  restricted: { label: 'Restricted', tone: 'neutral', hint: 'Readable by your own agent; do not copy it into shared outputs.' },
};

/** Privacy label (frontmatter) -> word and meaning. Red notes never leave the vault through agents. */
export const PRIVACY = {
  green: { label: 'Privacy green', tone: 'neutral', hint: 'Agents may read and quote it.' },
  orange: { label: 'Privacy orange', tone: 'warn', hint: 'Your own agent may read it; keep it out of shared outputs.' },
  red: { label: 'Private', tone: 'error', hint: 'Privacy red: hidden from agents, exports and shares. Shown here because Settings allow private notes.' },
};

export function classificationInfo(c) {
  if (!c) return null;
  return CLASSIFICATION[c] || { label: String(c).replace(/^./, (x) => x.toUpperCase()), tone: 'neutral', hint: '' };
}
export const privacyInfo = (p) => (p && PRIVACY[p]) || null;

const HIDDEN_RE = /(\d+) restricted (?:note|result)(?:\(s\)|s)? \(privacy: red\) hidden/;

/** Count of private notes the server hid, read from the envelope notes ("3 restricted note(s) … hidden"). */
export function hiddenCount(notes = []) {
  for (const n of notes || []) {
    const m = HIDDEN_RE.exec(String(n));
    if (m) return Number(m[1]);
  }
  return 0;
}

/** Envelope notes worth showing: everything except the hidden-count line (shown on its own) and sample-data markers. */
export function otherNotes(notes = []) {
  return (notes || []).map(String).filter((n) => !HIDDEN_RE.test(n) && !/^Sample data/i.test(n));
}

/** Sort [type, count] pairs: useful types first, then by count, then by name. */
function orderTypes(entries) {
  const rank = (t) => { const i = TYPE_PRIORITY.indexOf(t); return i === -1 ? 99 : i; };
  return entries.sort((a, b) => (b[1] > 0) - (a[1] > 0) || rank(a[0]) - rank(b[0]) || b[1] - a[1] || a[0].localeCompare(b[0]));
}

/** Filter chips: [{type, label, count}] from a counts object. */
export function typeChips(counts = {}) {
  return orderTypes(Object.entries(counts || {}).filter(([, n]) => n > 0)).map(([type, count]) => ({ type, label: typeLabel(type), count, searchable: NOTE_TYPES.includes(type) }));
}

/** Counts per type in a result list. */
export function countTypes(results = []) {
  const counts = {};
  for (const r of results) counts[r.type] = (counts[r.type] || 0) + 1;
  return counts;
}

/** One result or recent note as a card. `updatedByPath` fills freshness when the search result does not carry it. */
export function noteCard(r = {}, updatedByPath = {}) {
  return {
    path: r.path,
    title: r.title || String(r.path || '').split('/').pop().replace(/\.md$/i, ''),
    type: r.type || null,
    typeLabel: typeLabel(r.type),
    typeHint: typeHint(r.type),
    summary: r.summary || '',
    classification: classificationInfo(r.classification),
    privacy: privacyInfo(r.privacy),
    updated: r.updated || updatedByPath[r.path] || null,
    folder: String(r.path || '').split('/').slice(0, -1).join(' / '),
  };
}

/**
 * contextModel(env) -> { vault, total, chips[], topics[], recent[], updatedByPath, hidden, notes[], scannedAt, empty }
 * /api/brain/context: counts by type, top topics and the 10 most recent notes (after the privacy filter).
 */
export function contextModel(env) {
  const d = (env && env.data) || {};
  const recent = (d.recent || []).map((r) => noteCard(r));
  const updatedByPath = Object.fromEntries(recent.filter((r) => r.updated).map((r) => [r.path, r.updated]));
  return {
    vault: d.vault || null,
    total: d.notes || 0,
    counts: d.counts || {},
    chips: typeChips(d.counts),
    topics: (d.topTopics || []).map((t) => ({ topic: t.topic, count: t.count })),
    recent,
    updatedByPath,
    hidden: hiddenCount(env && env.notes),
    notes: otherNotes(env && env.notes),
    scannedAt: d.scannedAt || (env && env.generatedAt) || null,
    empty: !d.notes,
    activeBrain: d.activeBrain || { id: null, kind: 'own', access: 'write' },
  };
}

/**
 * searchModel(env, { type, updatedByPath }) -> { query, results[], chips[], counts, shown[], hidden, notes[], limited }
 * Counts come from the unfiltered results; `shown` keeps only the selected type.
 */
export function searchModel(env, { type = null, typedEnv = null, updatedByPath = {} } = {}) {
  const d = (env && env.data) || {};
  const results = (d.results || []).map((r) => noteCard(r, updatedByPath));
  const counts = countTypes(results);
  let shown = results;
  if (type) {
    const typed = typedEnv && typedEnv.data ? (typedEnv.data.results || []).map((r) => noteCard(r, updatedByPath)) : results;
    shown = typed.filter((r) => r.type === type);
  }
  return {
    query: d.query || '',
    results,
    counts,
    chips: typeChips(counts),
    shown,
    hidden: Math.max(hiddenCount(env && env.notes), hiddenCount(typedEnv && typedEnv.notes)),
    notes: otherNotes(env && env.notes),
    limited: !!d.limit && results.length >= d.limit,
    limit: d.limit || null,
  };
}

/**
 * healthModel(env) -> { indexed, eligible, visible, notIndexed, backend, lastIndexed, errors, warnings, findings[],
 *   skippedCount, skipped[], hidden, notes[], scannedAt, scanMs, files, tone, summary }
 * /api/brain/health: lint counts, raw-layer notes left out of the index, index stats.
 */
export function healthModel(env) {
  const d = (env && env.data) || {};
  const notes = d.notes || {};
  const lint = d.lint || {};
  const index = d.index || {};
  const indexed = index.indexedNotes === undefined ? null : index.indexedNotes;
  const eligible = notes.eligible ?? null;
  const notIndexed = indexed !== null && eligible !== null ? Math.max(0, eligible - indexed) : 0;
  const errors = lint.errors || 0;
  const warnings = lint.warnings || 0;
  const noIndex = !index.backend;
  const tone = errors ? 'error' : (warnings || notIndexed || noIndex || indexed === null) ? 'warn' : 'ok';
  const configError = d.vault && d.vault.configError ? d.vault.configError : null;
  return {
    vault: d.vault || null,
    configError,
    files: d.files ?? null,
    visible: notes.visible ?? null,
    eligible,
    indexed,
    notIndexed,
    noIndex,
    backend: index.backend || null,
    lastIndexed: index.lastIndexed || null,
    errors,
    warnings,
    findings: (lint.findings || []).map((f) => ({ code: f.code, severity: f.severity === 'error' ? 'error' : 'warn', field: f.field || null, path: f.path || null, text: lintText(f) })),
    groups: lintGroups((lint.findings || []).map((f) => ({ code: f.code, severity: f.severity === 'error' ? 'error' : 'warn', field: f.field || null, path: f.path || null, text: lintText(f) }))),
    skippedCount: notes.skippedRawLayer || 0,
    skipped: (notes.skipped || []).map((s) => ({ path: s.path, type: s.type, typeLabel: typeLabel(s.type) })),
    hidden: hiddenCount(env && env.notes),
    notes: otherNotes(env && env.notes),
    scannedAt: d.scannedAt || (env && env.generatedAt) || null,
    scanMs: d.scanMs ?? null,
    tone,
    activeBrain: d.activeBrain || { id: null, kind: 'own', access: 'write' },
  };
}

const LINT_TEXT = {
  MISSING_REQUIRED: (f) => `Missing the required field “${f.field}”.`,
  INVALID_ENUM: (f) => `“${f.field}” has a value the brain does not know${ENUM_VALUES[f.field] ? ` (expected one of: ${ENUM_VALUES[f.field].join(', ')})` : ''}.`,
  INVALID_UUIDV7: () => '“id” is not a valid UUIDv7.',
  INVALID_SUMMARY_LENGTH: () => '“summary” must be 40–200 characters.',
  INVALID_STRING: (f) => `“${f.field}” must be a non-empty string.`,
  UNPARSEABLE_FRONTMATTER: () => 'The frontmatter (the --- block at the top) could not be parsed.',
  MULTILINE_YAML: (f) => `“${f.field}” uses a multi-line YAML value, which the brain cannot read; use a single-line value instead.`,
  STALE: () => 'Not verified for a long time: check it is still true.',
  VAULT_NOT_V2: () => 'The vault uses an older layout. Run cairn brain migrate to upgrade it.',
  VAULT_NEWER: () => 'This brain was written by a newer Cairn. You can read it here; update Cairn to write in it.',
  VAULT_CONFIG_UNREADABLE: () => 'The vault settings file (_brain/config.json) cannot be read.',
};

/** Valid values for each enum field (core/brain/validate.mjs ENUMS), used to word INVALID_ENUM and group fixes. */
const ENUM_VALUES = {
  type: NOTE_TYPES,
  visibility: ['personal', 'team', 'department'],
  classification: ['public', 'internal', 'confidential', 'restricted'],
  privacy: ['green', 'orange', 'red'],
};

/** One plain sentence for a lint finding. */
export function lintText(f = {}) {
  const fn = LINT_TEXT[f.code];
  if (fn) return fn(f);
  const words = String(f.code || 'Problem').toLowerCase().replace(/_/g, ' ');
  return `${words.replace(/^./, (c) => c.toUpperCase())}${f.field ? ` (${f.field})` : ''}.`;
}

/** One line of concrete remediation for a group of findings on the same note (null when there is nothing to add). */
function groupFix(items) {
  const missing = items.filter((i) => i.code === 'MISSING_REQUIRED').map((i) => i.field);
  const badEnum = items.filter((i) => i.code === 'INVALID_ENUM');
  const bits = [];
  if (missing.length) bits.push(`add ${missing.join(', ')}`);
  for (const i of badEnum) bits.push(`set “${i.field}” to one of: ${(ENUM_VALUES[i.field] || []).join(', ')}`);
  return bits.length ? `Fix: ${bits.join('; ')}.` : null;
}

/**
 * Lint findings grouped one row per note: several field problems on the same note (for example a note
 * missing six required fields plus an invalid type) read as one row with one fix, not as that many
 * separate list items that look like separate notes. Findings with no path (vault-level) each keep their
 * own row.
 */
export function lintGroups(findings) {
  const byKey = new Map();
  const order = [];
  (findings || []).forEach((f, index) => {
    const key = f.path || `<vault>:${index}`;
    if (!byKey.has(key)) { byKey.set(key, []); order.push(key); }
    byKey.get(key).push(f);
  });
  return order.map((key) => {
    const items = byKey.get(key);
    return { path: items[0].path || null, severity: items.some((i) => i.severity === 'error') ? 'error' : 'warn', items, fix: groupFix(items) };
  });
}

/**
 * readerModel(env, fallback) -> { title, type, typeLabel, summary, path, classification, privacy, updated, obsidianUri, sections[] }
 * sections: outline headings below the title, [{title, depth, level}] where level 0 is a top section.
 */
export function readerModel(env, fallback = {}) {
  const d = (env && env.data) || {};
  const outline = Array.isArray(d.outline) ? d.outline.filter((o) => o && typeof o === 'object' && o.depth > 1) : [];
  const top = outline.length ? Math.min(...outline.map((o) => o.depth)) : 2;
  return {
    title: d.title || fallback.title || '',
    type: d.type || fallback.type || null,
    typeLabel: typeLabel(d.type || fallback.type),
    typeHint: typeHint(d.type || fallback.type),
    summary: d.summary ?? fallback.summary ?? '',
    path: d.path || fallback.path || '',
    classification: classificationInfo(d.classification) || fallback.classification || null,
    privacy: privacyInfo(d.privacy) || fallback.privacy || null,
    updated: d.updated || fallback.updated || null,
    obsidianUri: typeof d.obsidianUri === 'string' && /^obsidian:\/\//.test(d.obsidianUri) ? d.obsidianUri : null,
    sections: outline.map((o) => ({ title: o.title, depth: o.depth, level: Math.min(3, o.depth - top), line: o.line })),
    // the title heading: reading it as a section returns the whole body (offered when a note has no sections)
    whole: Array.isArray(d.outline) ? ((d.outline.find((o) => o && o.depth === 1) || {}).title || null) : null,
  };
}

/**
 * sectionText(env, name) -> markdown text of one section without its own heading line, or null.
 * Live API: data.text (mode=section). Sample data only: data.sections[name], because the sample server returns one file for every mode.
 */
export function sectionText(env, name) {
  const d = (env && env.data) || {};
  let text = typeof d.text === 'string' && (!d.section || String(d.section).toLowerCase() === String(name).toLowerCase()) ? d.text : null;
  if (text === null && d.sections && typeof d.sections[name] === 'string') text = d.sections[name];
  if (text === null) return null;
  return text.replace(/\r\n?/g, '\n').replace(/^\s*#{1,6}[ \t]+[^\n]*\n?/, '').replace(/^\n+/, '').trimEnd();
}

/* ---------- Markdown: a small, safe block and inline parser (no HTML is ever injected) ---------- */

const FENCE = /^(\s*)(`{3,}|~{3,})\s*([\w+-]*)/;
const HEADING = /^\s{0,3}(#{1,6})[ \t]+(.*?)[ \t#]*$/;
const HR = /^\s{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/;
const QUOTE = /^\s{0,3}>[ \t]?(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const indentOf = (s) => { let n = 0; for (const c of s) { if (c === ' ') n += 1; else if (c === '\t') n += 4; else break; } return n; };
const isBlockStart = (line) => HEADING.test(line) || FENCE.test(line) || QUOTE.test(line) || ITEM.test(line) || HR.test(line);
const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

/**
 * parseMarkdown(text) -> blocks: {t:'h', level, text} | {t:'p', text} | {t:'list', ordered, start, items:[{task, blocks}]}
 *   | {t:'code', lang, text} | {t:'quote', blocks} | {t:'table', head[], rows[][]} | {t:'hr'}
 * Inline text is kept raw; parseInline() splits it. Nothing is interpreted as HTML.
 * Bounded work: a note longer than MAX_NOTE_CHARS is cut with a short note, quotes and lists nest at most
 * MAX_NESTING deep (deeper is plain text), and parseInline() only looks a bounded distance for a closing mark.
 */
export const MAX_NOTE_CHARS = 200_000;
export const TOO_LONG_NOTE = 'This note is too long to show here; open it in your editor to read the rest.';
const MAX_NESTING = 12;

export function parseMarkdown(src = '', depth = 0) {
  let source = String(src);
  const cut = depth === 0 && source.length > MAX_NOTE_CHARS;
  if (cut) source = source.slice(0, MAX_NOTE_CHARS);
  if (depth > MAX_NESTING) return [{ t: 'p', text: source.replace(/\s+/g, ' ').trim() }];
  const blocks = parseBlocks(source, depth);
  if (cut) blocks.push({ t: 'p', text: TOO_LONG_NOTE });
  return blocks;
}

function parseBlocks(source, depth) {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }
    const fence = FENCE.exec(line);
    if (fence) {
      const close = fence[2][0];
      const body = [];
      i += 1;
      while (i < lines.length && !new RegExp(`^\\s*\\${close}{${fence[2].length},}\\s*$`).test(lines[i])) { body.push(lines[i]); i += 1; }
      i += 1;
      blocks.push({ t: 'code', lang: fence[3] || '', text: body.join('\n') });
      continue;
    }
    const h = HEADING.exec(line);
    if (h) { blocks.push({ t: 'h', level: h[1].length, text: h[2] }); i += 1; continue; }
    if (HR.test(line)) { blocks.push({ t: 'hr' }); i += 1; continue; }
    if (line.trim().startsWith('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      const head = cells(line);
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith('|')) { rows.push(cells(lines[i])); i += 1; }
      blocks.push({ t: 'table', head, rows });
      continue;
    }
    if (QUOTE.test(line)) {
      const body = [];
      while (i < lines.length && QUOTE.test(lines[i])) { body.push(QUOTE.exec(lines[i])[1]); i += 1; }
      blocks.push({ t: 'quote', blocks: parseMarkdown(body.join('\n'), depth + 1) });
      continue;
    }
    const item = ITEM.exec(line);
    if (item) { const r = parseList(lines, i, depth); blocks.push(r.block); i = r.next; continue; }
    const para = [line.trim()];
    i += 1;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i]) && !(lines[i].trim().startsWith('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]))) { para.push(lines[i].trim()); i += 1; }
    blocks.push({ t: 'p', text: para.join(' ') });
  }
  return blocks;
}

function parseList(lines, start, depth) {
  const first = ITEM.exec(lines[start]);
  const base = indentOf(first[1]);
  const ordered = /\d/.test(first[2]);
  const items = [];
  let cur = null;
  let i = start;
  while (i < lines.length) {
    const line = lines[i];
    const m = ITEM.exec(line);
    if (m && indentOf(m[1]) <= base + 1 && /\d/.test(m[2]) === ordered) {
      cur = { body: [m[3]], content: indentOf(m[1]) + m[2].length + 1 };
      items.push(cur);
      i += 1;
      continue;
    }
    if (!line.trim()) {
      // a blank line continues the list only when the next line is indented under the item or is a sibling item
      const next = lines[i + 1];
      if (next !== undefined && next.trim() && (indentOf(next) > base || (ITEM.exec(next) && indentOf(ITEM.exec(next)[1]) <= base + 1))) { cur.body.push(''); i += 1; continue; }
      break;
    }
    if (indentOf(line) > base) { cur.body.push(line.slice(Math.min(indentOf(line), cur.content))); i += 1; continue; }
    if (m || isBlockStart(line)) break;
    cur.body.push(line.trim()); // lazy continuation of the item's paragraph
    i += 1;
  }
  return {
    next: i,
    block: {
      t: 'list', ordered, start: ordered ? Number.parseInt(first[2], 10) || 1 : 1,
      items: items.map((it) => {
        const task = /^\[( |x|X)\][ \t]+/.exec(it.body[0]);
        if (task) it.body[0] = it.body[0].slice(task[0].length);
        return { task: task ? (task[1] === ' ' ? 'todo' : 'done') : null, blocks: parseMarkdown(it.body.join('\n'), depth + 1) };
      }),
    },
  };
}

// Every lazy or open-ended part is bounded ({0,N}), so a missing close mark costs at most N steps, not the
// rest of the note: the scan stays linear in the text length (a 1 MB note renders in well under a second).
const INLINE = /(`+)([\s\S]{0,2000}?[^`])\1(?!`)|!\[\[([^\]]{1,300})\]\]|!\[([^\]]{0,300})\]\([^)]{0,2000}\)|\[\[([^\]|#]{1,300})(?:#[^\]|]{0,300})?(?:\|([^\]]{1,300}))?\]\]|\[([^\]]{1,500})\]\(([^)\s]{1,2000})(?:\s+"[^"]{0,300}")?\)|\*\*(?=\S)([\s\S]{0,1000}?\S)\*\*|__(?=\S)([\s\S]{0,1000}?\S)__|(?<![\w*])\*(?=\S)([^*]{0,1000}?\S)\*(?![\w*])|(?<![\w_])_(?=\S)([^_]{0,1000}?\S)_(?![\w_])/g;

/**
 * parseInline(text) -> [{t:'text', text} | {t:'code', text} | {t:'strong'|'em', children} | {t:'wiki', target, text}
 *   | {t:'link', href, text} | {t:'embed', text}]
 * Links keep only http(s) and mailto targets; anything else becomes plain text.
 */
const MAX_INLINE_CHARS = 20_000; // past this, a paragraph's text is shown as it is, without formatting

export function parseInline(text = '') {
  const out = [];
  const whole = String(text);
  const s = whole.slice(0, MAX_INLINE_CHARS);
  let last = 0;
  const re = new RegExp(INLINE.source, 'g'); // a fresh cursor per call: strong and em recurse
  let m;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push({ t: 'text', text: s.slice(last, m.index) });
    if (m[1]) out.push({ t: 'code', text: m[2].replace(/^ (.*) $/, '$1') });
    else if (m[3] !== undefined) out.push({ t: 'embed', text: m[3].split('|')[0] });
    else if (m[4] !== undefined) out.push({ t: 'embed', text: m[4] || 'image' });
    else if (m[5] !== undefined) out.push({ t: 'wiki', target: m[5].trim(), text: (m[6] || m[5]).trim() });
    else if (m[7] !== undefined) {
      const href = m[8];
      // The hub's own documentation (/docs/…, linked from release notes) is a link too; other paths stay text.
      if (/^(https?:|mailto:)/i.test(href) || /^\/docs\/(?!.*\.\.)[^\\]*$/.test(href)) out.push({ t: 'link', href, text: m[7] });
      else out.push({ t: 'text', text: m[7] });
    } else if (m[9] !== undefined || m[10] !== undefined) out.push({ t: 'strong', children: parseInline(m[9] ?? m[10]) });
    else out.push({ t: 'em', children: parseInline(m[11] ?? m[12]) });
    last = re.lastIndex;
  }
  if (last < whole.length) out.push({ t: 'text', text: whole.slice(last) });
  return out;
}

/* ---------- Brains: the registry (GET /api/brain/brains, /api/brain/templates, brain-add, brain-remove) ---------- */

export const BRAIN_KIND = {
  own: { label: 'Yours', hint: 'A brain you own: read like your main vault.' },
  team: { label: 'Team', hint: 'Shared by a team: only public and internal notes cross over.' },
  pod: { label: 'Pod', hint: 'Shared by a pod: only public and internal notes cross over.' },
  provider: { label: 'Provider', hint: 'Served by a provider: only public and internal notes cross over.' },
  pack: { label: 'From a pack', hint: 'Comes with a pack: read-only, updated and removed with the pack.' },
};
export const BRAIN_LOCATION = {
  local: 'On this computer', git: 'Git repository', 'encrypted-git': 'Encrypted git repository', remote: 'Remote (not readable yet)',
};
export const BRAIN_POLICY = {
  auto: { label: 'Opened when a question fits', hint: 'Cairn opens it when a question matches its card.' },
  confirm: { label: 'Proposed, opened on confirm', hint: 'Cairn proposes it and opens it only once you say so.' },
  explicit: { label: 'Only when named', hint: 'Cairn never opens it on its own: name it, or switch to it here.' },
};
// B1: privacy says what it means, not a policy colour (the colour word stays in the tooltip for policy users).
export const PRIVACY_WORD = { green: 'Shareable', orange: 'Personal', red: 'Private' };
export const PRIVACY_POLICY = { green: 'privacy green', orange: 'privacy orange', red: 'privacy red' };
const PRIVACY_TONE = { green: 'neutral', orange: 'neutral', red: 'neutral' };
const STATE = {
  ok: { label: 'Ready', tone: 'ok' },
  missing: { label: 'Not on this computer', tone: 'warn' },
  locked: { label: 'Locked (encrypted)', tone: 'warn' },
  remote: { label: 'Remote', tone: 'neutral' },
};
/** "team-docs" -> "Team docs"; a name that already has capitals or spaces is kept. */
export function humanName(text) {
  const t = String(text || '').trim();
  if (!t) return 'Unnamed brain';
  if (/[A-Z ]/.test(t)) return t;
  const words = t.replace(/[-_.]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
const plainCount = (n, one, many) => `${n} ${n === 1 ? one : many}`;

const SYNC = {
  clean: { label: 'Saved', tone: 'ok', text: 'Everything is on the remote.' },
  changes: { label: 'Changes not saved', tone: 'warn', text: 'Notes changed on this computer are not on the remote yet.' },
  ahead: { label: 'Commits not pushed', tone: 'warn', text: 'Commits made here are not on the remote yet.' },
  behind: { label: 'Remote is ahead', tone: 'info', text: 'The remote has commits this computer does not have yet: pull them.' },
  diverged: { label: 'Diverged', tone: 'warn', text: 'This computer and the remote both have new commits: pull or push, and Cairn merges them note by note.' },
  'no-upstream': { label: 'Never pushed', tone: 'warn', text: 'This branch was never pushed: the first push sends its whole history.' },
  'no-remote': { label: 'No backup', tone: 'neutral', text: 'This brain is a git repository without a remote: it lives on this computer only.' },
  'not-repo': { label: 'Not versioned', tone: 'neutral', text: 'This brain is a plain folder: no history and no backup.' },
};
// The same states for a folder that sits inside a bigger repository (a brain that comes with a pack, say):
// the repository versions it, so the words speak of this folder and that repository's remote.
const SYNC_IN_REPOSITORY = {
  clean: 'Everything in this folder is on the repository’s remote.',
  changes: 'Notes changed in this folder are not on the repository’s remote yet.',
  ahead: 'Commits that touch this folder are not on the repository’s remote yet.',
  behind: 'The repository’s remote has commits that touch this folder: pull them in that repository.',
  diverged: 'This computer and the repository’s remote both have new commits for this folder: merge them in a terminal.',
  'no-upstream': 'The repository’s branch was never pushed.',
  'no-remote': 'The repository has no remote: it lives on this computer only.',
};
const OP_WORD = { add: 'new', modify: 'changed', delete: 'deleted', rename: 'renamed', conflict: 'conflict' };

/**
 * syncModel(git, now) -> what the brain card shows about its backup: a status badge, plain facts
 * (remote, branch, last saved), the changed files, and which buttons apply (push, pull, check).
 */
export function syncModel(git, now = new Date()) {
  if (!git) return null;
  // A folder inside a repository: that repository's state, limited to this folder, and who saves it.
  const inside = !git.isRepo && git.enclosing ? git.enclosing : null;
  const state = inside || git;
  const s = SYNC[git.summary] || SYNC['not-repo'];
  const changes = (state.changes || []).map((c) => ({ path: c.from ? `${c.from} → ${c.path}` : c.path, op: c.op, word: OP_WORD[c.op] || c.op }));
  const ago = (iso) => { if (!iso) return null; const d = Math.round((now.getTime() - new Date(iso).getTime()) / 60000); return d < 1 ? 'just now' : d < 60 ? `${d} min ago` : d < 1440 ? `${Math.round(d / 60)} h ago` : `${Math.round(d / 1440)} d ago`; };
  const counts = [
    state.changeCount ? `${state.changeCount} file${state.changeCount === 1 ? '' : 's'} not saved` : null,
    state.ahead ? `${state.ahead} commit${state.ahead === 1 ? '' : 's'} to push` : null,
    state.behind ? `${state.behind} commit${state.behind === 1 ? '' : 's'} to pull` : null,
  ].filter(Boolean);
  // Why Cairn saves nothing from here, in the person's words (the server says it: a pack's brain, or part of a repository).
  const refusal = git.pushRefusal ? `${String(git.pushRefusal).charAt(0).toUpperCase()}${String(git.pushRefusal).slice(1)}.` : null;
  return {
    summary: git.summary,
    label: s.label,
    tone: s.tone,
    text: counts.length ? `${counts.join(', ')}.` : (inside && SYNC_IN_REPOSITORY[git.summary]) || s.text,
    isRepo: !!git.isRepo,
    // Versioned by git, by a repository of its own or by one it sits inside: what the facts and the hint depend on.
    versioned: !!git.isRepo || !!inside,
    repository: inside ? { name: inside.name, top: inside.top, text: `Versioned by the repository ${inside.name}, not a repository of its own.${refusal ? ` ${refusal}` : ''}` } : null,
    remote: state.remote || null,
    remoteName: state.remoteName || null,
    branch: state.branch || (state.detached ? 'detached HEAD' : null),
    upstream: state.upstream || null,
    lastSaved: state.upstreamCommit ? { when: ago(state.upstreamCommit.date), date: state.upstreamCommit.date, subject: state.upstreamCommit.subject } : null,
    lastCommit: state.lastCommit ? { when: ago(state.lastCommit.date), date: state.lastCommit.date || null, subject: state.lastCommit.subject } : null,
    checked: state.fetchedAt ? ago(state.fetchedAt) : 'never',
    changes,
    more: state.truncated ? state.changeCount - changes.length : 0,
    unpushed: state.unpushed || [],
    canPush: !!git.canPush && (git.changeCount > 0 || git.ahead > 0 || !git.upstream),
    pushRefusal: git.pushRefusal || null,
    canPull: !!git.canPull && git.behind > 0 && !git.changeCount,
    canCheck: !!git.isRepo && !!git.remoteName,
  };
}

/**
 * brainsModel(env) -> { active, brains[] } where each brain is ready to draw: title, badges, scope,
 * zones with counts, facts (location, path, repo, policy), and what can be done (canRead, canRemove).
 */
export function brainsModel(env) {
  const data = (env && env.data) || {};
  const brains = (data.brains || []).map((b) => {
    const card = b.card || null;
    const state = STATE[b.state] || (b.reachable === false ? STATE.missing : STATE.ok);
    const kind = BRAIN_KIND[b.kind] || { label: b.kind ? `${b.kind}?` : 'Unknown', hint: b.kind ? `"${b.kind}" is not a kind Cairn knows (a pack or an agent wrote it). Cairn reads it after the brains of known kinds; choose its kind in Settings.` : '' };
    const ceiling = b.privacyCeiling || (card && card.privacyCeiling) || 'orange';
    const zones = card && card.zones ? card.zones.map((z) => ({
      folder: z.folder, title: z.title || z.folder, purpose: z.purpose || '', files: typeof z.files === 'number' ? z.files : null,
      privacy: z.privacy || null, privacyTone: z.privacy ? PRIVACY_TONE[z.privacy] : null,
    })) : [];
    const badges = [
      { tone: b.own ? 'accent' : 'neutral', text: b.own ? 'Main vault' : kind.label, title: b.own ? 'Your main vault: Cairn writes here.' : kind.hint },
      { tone: b.access === 'write' ? 'ok' : 'neutral', text: b.access === 'write' ? 'Read and write' : 'Read only' },
      { tone: PRIVACY_TONE[ceiling] || 'neutral', text: `Up to ${PRIVACY_WORD[ceiling] || ceiling}`, title: `The most private kind of note this brain may hold (${PRIVACY_POLICY[ceiling] || ceiling}).` },
      ...(b.encryption && b.encryption !== 'none' ? [{ tone: 'ok', text: `Encrypted (${b.encryption})` }] : []),
      ...(b.foreign ? [{ tone: 'warn', text: 'Not Cairn-native', title: b.foreignNotice || 'Read-only, best-effort parsing, no index, limited support.' }] : []),
      ...(state !== STATE.ok ? [{ tone: state.tone, text: state.label, title: b.reason || '' }] : []),
    ];
    const facts = [
      { label: 'Where', value: BRAIN_LOCATION[b.location] || b.location || 'On this computer' },
      ...(b.path ? [{ label: 'Folder', value: b.path, code: true }] : []),
      ...(b.url ? [{ label: 'Address', value: b.url, code: true }] : []),
      ...(b.repo ? [{ label: 'Repository', value: b.repo, code: true }] : []),
      ...(b.managed && b.commit ? [{ label: 'Pinned at', value: `${b.commit.slice(0, 12)}${b.ref ? ` (${b.ref})` : ''}`, code: true, hint: `Cloned by Cairn, read-only. Update with: cairn brain brains update ${b.id}` }] : []),
      ...(b.foreign ? [{ label: 'Format', value: 'Not Cairn-native, limited support', hint: `${b.foreignNotice || ''} Pages without labels count as ${PRIVACY_WORD[ceiling] || ceiling} and ${b.classification || 'confidential'}.`.trim() }] : []),
      { label: 'Opened', value: (BRAIN_POLICY[b.policy] || BRAIN_POLICY.auto).label, hint: (BRAIN_POLICY[b.policy] || BRAIN_POLICY.auto).hint },
      ...(card && card.template ? [{ label: 'Template', value: `${card.template.id}${card.template.version ? ` ${card.template.version}` : ''}` }] : []),
      ...(card && card.languages && card.languages.length ? [{ label: 'Languages', value: card.languages.join(', ') }] : []),
      ...(card ? [{ label: 'Card', value: `${plainCount(card.vocabulary || 0, 'routing word', 'routing words')}, ${b.cardSource === 'registry' ? 'copy kept in the registry' : 'from the brain itself'}` }] : []),
    ];
    return {
      id: b.id,
      title: b.own ? (b.name ? `${b.name}` : 'Main vault') : b.id,
      subtitle: b.own ? 'own' : (b.name && b.name !== b.id ? b.name : null),
      // The human name first, the id as a secondary tag (agents and the terminal use the id).
      displayName: b.own ? 'Main vault' : humanName(b.name && b.name !== b.id ? b.name : b.id),
      tag: b.own ? (b.name || 'own') : b.id,
      repo: b.repo || null,
      own: !!b.own,
      active: !!b.active,
      reachable: b.reachable !== false,
      urlBacked: !!b.urlBacked,
      badges,
      scope: card && card.scope ? plainNote(card.scope) : null, // X10
      noCard: !card,
      topics: card && !zones.length ? (card.topics || []).slice(0, 12) : [],
      zones,
      files: typeof b.files === 'number' ? b.files : null,
      folders: Array.isArray(b.folders) ? b.folders : [],
      // one note count everywhere: the shown brain's own scan count when the server sends it, else its Markdown files
      notes: typeof b.notes === 'number' ? b.notes : typeof b.files === 'number' ? b.files : null,
      filesText: typeof b.files === 'number' ? `${plainCount(b.files, 'Markdown file', 'Markdown files')}${b.filesCapped ? ' or more' : ''}` : null,
      facts,
      problem: state !== STATE.ok ? { text: b.reason || state.label, fix: b.fix || null } : null,
      cardProblems: b.cardProblems || [],
      cardFix: b.cardFix || null,
      sync: syncModel(b.git),
      kind: b.kind || 'own',
      kindLabel: b.own ? 'Main vault' : kind.label,
      access: b.access || 'read',
      policy: b.policy || 'auto',
      policyLabel: (BRAIN_POLICY[b.policy] || BRAIN_POLICY.auto).label,
      privacyCeiling: ceiling,
      privacyTone: PRIVACY_TONE[ceiling] || 'neutral',
      encryption: b.encryption || 'none',
      privateNotes: b.privateNotes || 'auto',
      collaboration: b.collaboration || 'solo',
      sharesHere: Boolean(b.sharesHere),
      canShare: Boolean(b.canShare),
      location: b.location || 'local',
      managed: !!b.managed,
      foreign: !!b.foreign,
      path: b.path || null,
      stateLabel: state.label,
      stateTone: state.tone,
      card: card ? {
        scope: card.scope || '', topics: card.topics || [], vocabulary: card.vocabularyWords || [], languages: card.languages || [],
        template: card.template || null, source: b.cardSource || null,
      } : null,
      editable: {
        card: !!b.own || (b.reachable !== false && b.access === 'write' && !b.managed && !b.foreign),
        registry: !b.own,
      },
      canRead: !b.active && !b.urlBacked && b.reachable !== false && !data.mainMissing,
      canRemove: !b.own && !data.mainMissing && b.kind !== 'pack',
      canBeMain: !!b.canBeMain,
      movedTo: Array.isArray(b.movedTo) ? b.movedTo : [],
    };
  });
  const mainMissing = data.mainMissing ? {
    path: data.mainMissing.path,
    // Where the list of the other brains came from: the copy this computer keeps at every change.
    listNote: data.mainMissing.listFrom === 'copy'
      ? `Cairn still knows your other brains from the copy of the list this computer keeps${data.mainMissing.savedAt ? ` (saved ${String(data.mainMissing.savedAt).slice(0, 10)})` : ''}.`
      : 'Cairn has no copy of the list of your other brains on this computer.',
  } : null;
  return {
    active: data.active || null, brains, count: brains.length, others: brains.filter((b) => !b.own).length,
    connected: data.connected !== false && brains.length > 0, mainMissing,
  };
}

/** brainTemplatesModel(env) -> [{ id, title, description, zones[], ceiling }] usable templates only. */
export function brainTemplatesModel(env) {
  const list = (env && env.data && env.data.templates) || [];
  return list.filter((t) => t.usable !== false).map((t) => ({
    id: t.id, pack: t.pack || null, title: t.title || t.id, description: t.description || '', version: t.version || '',
    zones: (t.zones || []).map((z) => ({ folder: z.folder, title: z.title || z.folder, privacy: z.privacy || null })),
    ceiling: t.privacyCeiling || 'orange',
  }));
}

/** brainAddPreview(data, notes) -> { summary, facts[], zones[], warnings[], next[], command } for the add dialog. */
export function brainAddPreview(data = {}, notes = []) {
  const p = data.plan || {};
  const entry = p.entry || {};
  const create = p.mode === 'create';
  const editable = p.mode === 'clone-edit';
  const clone = p.mode === 'clone' || editable;
  const facts = [];
  const what = { cairn: 'Cairn brain', obsidian: 'Obsidian vault', foreign: 'foreign brain (not Cairn-native, read-only, limited support)' }[p.folderKind] || 'brain';
  if (create) facts.push({ icon: 'plus', text: `Creates ${p.template ? `${p.template.files} files from the ${p.template.title} template` : 'the brain'} in ${p.path}.` });
  else if (editable) facts.push({ icon: 'external', text: `Clones ${p.url}${p.ref ? ` (branch ${p.ref})` : ''} into ${p.path} as a git clone you edit. Kept pulled, fast-forward only; pushed only when you ask.` });
  else if (clone) facts.push({ icon: 'external', text: `Clones ${p.url}${p.ref ? ` at ${p.ref}` : ''} into ${p.path}, read-only; nothing is pushed.` });
  else facts.push({ icon: 'brain', text: `Registers the ${what} in ${p.path}; nothing in it is changed.` });
  if (p.git) facts.push({ icon: 'terminal', text: `Starts a git repository in it${entry.repo ? ` with ${entry.repo} as its remote` : ''}. Nothing is pushed.` });
  facts.push({ icon: 'shield', text: `${(BRAIN_KIND[entry.kind] || { label: entry.kind }).label}, ${entry.access === 'write' ? 'read and write' : 'read only'}, may hold notes up to ${PRIVACY_WORD[entry.privacyCeiling] || entry.privacyCeiling}. ${(BRAIN_POLICY[entry.policy] || BRAIN_POLICY.auto).hint}` });
  facts.push({ icon: 'undo', text: clone ? `To undo, remove it from the list: the registration goes, the clone stays in ${p.path} (delete it yourself if you no longer need it).` : 'To undo, remove it from the list: the registration goes, the folder stays.' });
  const card = p.card || null;
  return {
    id: p.id,
    summary: create ? `A new brain “${p.id}” from the ${p.template ? p.template.title : ''} template.`.replace(/\s+/g, ' ') : clone ? `Clone “${p.id}” from git and add it to your brains.` : `Add “${p.id}” to your brains.`,
    foreign: !!p.foreign,
    scope: card && card.scope ? card.scope : null,
    zones: card && card.zones ? card.zones.map((z) => ({ folder: z.folder, title: z.title || z.folder, privacy: z.privacy || null, privacyTone: z.privacy ? PRIVACY_TONE[z.privacy] : null })) : [],
    facts,
    warnings: notes || [],
    next: p.next || [],
    command: data.command || p.command || null,
  };
}


/* ---------- The Brains screen: tiles, one page per brain, routing, settings ---------- */

/** The tabs of a brain's page, in order. */
export const BRAIN_TABS = [
  { id: 'overview', label: 'Overview', icon: 'brain' },
  { id: 'notes', label: 'Notes', icon: 'note' },
  { id: 'map', label: 'Map', icon: 'route' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
  { id: 'reading', label: 'How it is read', icon: 'eye' },
  { id: 'backup', label: 'Backup', icon: 'route' },
  { id: 'decisions', label: 'Decisions', icon: 'route' },
  { id: 'health', label: 'Health', icon: 'shield' },
];

/** What Cairn looks for on each page of a brain in another format, in the words the screen uses. */
export const READ_ROLES = { title: 'Title', summary: 'Summary', type: 'Type', tags: 'Tags', updated: 'Date' };
const READ_LEVEL = {
  good: { kind: 'ok', text: 'Cairn reads this brain well' },
  partial: { kind: 'check', text: 'Cairn reads this brain in part' },
  poor: { kind: 'problem', text: 'Cairn can read little of this brain' },
};

/** adaptationModel(env) -> the adaptation card of a brain in another format (GET /api/brain/adaptation). */
export function adaptationModel(env) {
  const d = (env && env.data) || {};
  const pages = d.pages || { total: 0, measured: 0 };
  const level = READ_LEVEL[d.level] || READ_LEVEL.partial;
  const available = d.available || [];
  const roles = Object.keys(READ_ROLES).map((role) => {
    const from = (d.fields || {})[role] || null;
    const yours = Boolean(from && from.by === 'you');
    const names = available.map((f) => ({ value: f.name, label: `${f.name} (${plainCount(f.pages, 'page', 'pages')})` }));
    // A field somebody chose stays in the list even when no page has it any more.
    if (yours && !available.some((f) => f.name === from.field)) names.unshift({ value: from.field, label: `${from.field} (0 pages)` });
    return {
      role, label: READ_ROLES[role],
      percent: pages.measured ? Math.round((((d.read || {})[role] || 0) / pages.measured) * 100) : 0,
      value: yours ? from.field : '',
      auto: from && !yours ? `Let Cairn choose: ${from.field}` : 'Let Cairn choose',
      options: names,
    };
  });
  return {
    id: d.brain || null, level, inUse: d.inUse !== false,
    format: d.formatName || 'plain Markdown', evidence: d.evidence || '',
    pages: `${plainCount(pages.total, 'page', 'pages')}${pages.measured < pages.total ? `, ${pages.measured} measured` : ''}`,
    empty: !pages.total, roles, limits: (d.limits || []).map((l) => l.text),
  };
}

/** The choices that differ from what is kept: { role: field | null }, null giving the choice back to Cairn. */
export function adaptationChanges(model, values) {
  return Object.fromEntries(model.roles.filter((r) => (values[r.role] ?? r.value) !== r.value).map((r) => [r.role, values[r.role] || null]));
}

/** tileModel(b) -> one line of plain words per tile: role, size, and the one thing to look at. */
export function tileModel(b) {
  const attention = !b.reachable ? { tone: 'warn', text: b.problem ? b.problem.text : 'Not on this computer' }
    : b.sync && ['changes', 'ahead', 'diverged', 'no-upstream'].includes(b.sync.summary) ? { tone: b.sync.tone, text: b.sync.text }
      : b.noCard && !b.own ? { tone: 'info', text: 'No card yet: Cairn opens it only when you name it.' }
        : null;
  return {
    id: b.id,
    title: b.title,
    role: b.scope || (b.own ? 'Your main vault: Cairn reads it first.' : 'No description yet.'),
    size: b.filesText || (b.reachable ? null : 'Not readable here'),
    zones: b.zones.length,
    badges: [
      { tone: b.own ? 'accent' : 'neutral', text: b.kindLabel },
      { tone: b.privacyTone, text: `Up to ${PRIVACY_WORD[b.privacyCeiling] || b.privacyCeiling}` },
      ...(b.sync ? [{ tone: b.sync.tone, text: b.sync.label }] : []),
      ...(b.active ? [{ tone: 'accent', text: 'Notes shown' }] : []),
    ],
    opens: b.own ? 'Read first, for every question' : b.policyLabel,
    attention,
  };
}

const VERDICT = {
  selected: { label: 'Opens', tone: 'ok' },
  confirm: { label: 'Asks you first', tone: 'warn' },
  unreachable: { label: 'Not reachable', tone: 'warn' },
  skipped: { label: 'Stays closed', tone: 'neutral' },
};

/** routeModel(env) -> { question, rows: [{ id, verdict, tone, why }] } every brain, in the order an agent sees them. */
export function routeModel(env) {
  const d = (env && env.data) || {};
  const rows = [
    ...(d.selected || []).map((r) => ({ id: r.id, kind: 'selected', why: r.why === 'named' ? 'named in the question' : r.why })),
    ...(d.confirm || []).map((r) => ({ id: r.id, kind: 'confirm', why: r.reason })),
    ...(d.unreachable || []).map((r) => ({ id: r.id, kind: 'unreachable', why: r.fix ? `${r.reason}. ${r.fix}` : r.reason })),
    ...(d.skipped || []).map((r) => ({ id: r.id, kind: 'skipped', why: r.reason })),
  ].map((r) => ({ ...r, verdict: VERDICT[r.kind].label, tone: VERDICT[r.kind].tone, why: String(r.why || '').replace(/word\(s\)/g, 'words').replace(/brain\(s\)/g, 'brains') }));
  return { question: d.question || '', rows, opened: rows.filter((r) => r.kind === 'selected').map((r) => r.id) };
}

const words = (list) => (list || []).join(', ');

/** settingsForm(b) -> the values the Settings tab starts from, and which fields can be changed. */
export function settingsForm(b) {
  const card = b.card || { scope: '', topics: [], vocabulary: [], languages: [] };
  return {
    values: {
      scope: card.scope, topics: words(card.topics), vocabulary: words(card.vocabulary), languages: words(card.languages),
      policy: b.policy, privacyCeiling: b.privacyCeiling, encryption: b.encryption, privateNotes: b.privateNotes || 'auto', access: b.access, kind: b.kind, collaboration: b.collaboration || 'solo', sharesHere: Boolean(b.sharesHere),
    },
    canShare: Boolean(b.canShare),
    cardWhere: b.editable.card ? 'Written into the brain (_brain/card.json), so it travels with it.' : 'Kept in Cairn’s list of brains: Cairn never writes into this brain.',
    registry: b.editable.registry,
    accessLocked: b.managed || b.foreign,
    // A kind word Cairn does not define (a pack or an agent wrote "sibling"): offered to change to one it does.
    unknownKind: b.kind && !BRAIN_KIND[b.kind] ? b.kind : null,
    kindLocked: b.kind === 'pack',
  };
}

const splitWords = (text) => String(text || '').split(/[,\n]/).map((w) => w.trim()).filter(Boolean);

/** settingsChanges(form, values) -> only what changed, ready for the brain-settings action. */
export function settingsChanges(form, values) {
  const out = {};
  const start = form.values;
  if (values.scope.trim() !== start.scope.trim()) out.scope = values.scope.trim();
  for (const key of ['topics', 'vocabulary', 'languages']) {
    if (words(splitWords(values[key])) !== words(splitWords(start[key]))) out[key] = splitWords(values[key]);
  }
  for (const key of ['privacyCeiling', 'encryption', 'privateNotes', 'collaboration']) if (values[key] !== start[key]) out[key] = values[key];
  if (values.collaboration === 'shared' && Boolean(values.sharesHere) !== Boolean(start.sharesHere)) out.sharesHere = Boolean(values.sharesHere);
  if (form.registry) for (const key of ['policy', 'access', 'kind']) if (values[key] !== undefined && values[key] !== start[key]) out[key] = values[key];
  return out;
}

// ---- Connecting the brain from a folder or from its git repository (VaultConnect) ----

/**
 * True when the text reads as a repository rather than a folder path: owner/name, host.tld/owner/name,
 * an https or ssh URL, git@host:owner/name. A full path (C:\..., /home/..., \\server\...) never does.
 * The server decides for good (core/brain/github-brain.mjs); this only switches the field as you type.
 */
export function looksLikeRepoText(text) {
  const value = String(text ?? '').trim().replace(/^"(.*)"$/, '$1');
  if (!value || /\s/.test(value)) return false;
  if (/^https?:\/\//i.test(value) || /^ssh:\/\//i.test(value)) return true;
  if (/^[A-Za-z0-9_.-]+@[A-Za-z0-9.-]+:/.test(value)) return true;
  if (/^([A-Za-z]:|[\\/~.])/.test(value) || value.includes('\\')) return false;
  const parts = value.replace(/\/+$/, '').split('/');
  if (parts.length === 2) return /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(parts[0]) && /^[A-Za-z0-9._-]{1,100}$/.test(parts[1]);
  return parts.length >= 3 && /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(parts[0]);
}

/** The config-vault parameters for what the person typed, or { error } to show next to the field. */
export function vaultConnectRequest({ source = 'folder', path = '', repo = '', ref = '', into = '', keepPulled = true } = {}) {
  if (source === 'repo') {
    const r = String(repo).trim();
    if (!r) return { error: 'Type the repository first: owner/name on GitHub, or its https address.' };
    if (!looksLikeRepoText(r)) return { error: `${r} does not look like a repository. Give owner/name (GitHub) or the https address, for example https://gitlab.com/you/brain.` };
    if (/^https?:\/\/[^/@\s]+@/i.test(r)) return { error: 'Remove the user name or token from the address: git signs in with your credential manager, and Cairn never keeps a password.' };
    return { params: { repo: r, ...(String(ref).trim() ? { ref: String(ref).trim() } : {}), ...(String(into).trim() ? { into: String(into).trim() } : {}), ...(keepPulled === false ? { keepPulled: false } : {}) } };
  }
  const p = String(path).trim();
  if (!p) return { error: 'Paste the full path of the folder first.' };
  return { params: { path: p } };
}

/** The saved brains folder (GET /api/brain/brains `folder`) in words: { path, kind, text, waiting }. */
export function brainsFolderModel(env) {
  const folder = (env && env.data && env.data.folder) || null;
  if (!folder) return { path: null, kind: 'pending', text: '', waiting: 0 };
  const path = String(folder.path).replace(/\\/g, '/');
  if (folder.reason) return { path, kind: 'check', text: folder.reachable ? folder.reason : 'This folder is not on this computer now. The brains already connected stay in the list.', waiting: 0 };
  const waiting = (folder.waiting || []).length;
  const off = (folder.skipped || []).length;
  const text = [
    `${plainCount(folder.brains, 'brain', 'brains')} found.`,
    waiting ? `Not connected yet: ${folder.waiting.join(', ')}.` : off ? '' : 'All connected.',
    off ? `Left off the list, as you asked: ${folder.skipped.join(', ')}.` : '',
  ].filter(Boolean).join(' ');
  return { path, kind: waiting ? 'check' : 'ok', text, waiting };
}

/* ---------- Waymark brain views: cairns, strata, waymarks (pure, tested in test/hub-brain-waymark.test.mjs) ---------- */

/** How many stones a brain's cairn has: 1 per order of magnitude-ish of its notes, 1..6; 0 when unknown. */
export function cairnStones(files) {
  if (typeof files !== 'number' || !Number.isFinite(files) || files < 0) return 0;
  return Math.max(1, Math.min(6, Math.round(Math.log10(files + 1) * 2)));
}

/**
 * cairnPaths(id, n, { cx, base, w, h }) -> [{ d, face, edge, top }] n worn slabs (lib/stones.mjs) stacked on a
 * ground line at `base`, each a little narrower and set a little off the one below: the same stones as the
 * Home trail, and the same ones every time for the same brain.
 */
export function cairnPaths(id, n, { cx = 40, base = 60, w = 46, h = 11 } = {}) {
  return stoneCairn(id, n, { cx, base, w, h }).map((s, i) => ({ d: s.body, face: s.face, edge: s.edge, top: i === n - 1 }));
}

/** Waymark kind and short word for a brain's backup state (git, read locally). */
export const SYNC_WAYMARK = {
  clean: { kind: 'ok', word: 'Backed up' },
  changes: { kind: 'check', word: 'Not saved yet' },
  ahead: { kind: 'check', word: 'To push' },
  behind: { kind: 'info', word: 'To pull' },
  diverged: { kind: 'problem', word: 'Diverged' },
  'no-upstream': { kind: 'check', word: 'Never pushed' },
  'no-remote': { kind: 'pending', word: 'This computer only' },
  'not-repo': { kind: 'pending', word: 'No history' },
};

/** "owner/name" (and the host) from a git remote address, for GitHub and the like; null when it is not one. */
export function repoLabel(url) {
  const m = /^(?:https?:\/\/|ssh:\/\/)?(?:[^@/\s]+@)?([A-Za-z0-9.-]+)[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(String(url || '').trim());
  if (!m) return null;
  return { host: m[1], path: `${m[2]}/${m[3]}`, github: /(^|\.)github\.com$/i.test(m[1]) };
}

/**
 * cardIssue(b) -> what is wrong with a brain's card, in the card's own words, or null when nothing is.
 * { problems: each one a sentence, fix: where to fix it, reason: the first sentence (one line for a row),
 *   text: every problem and the fix, for the detail page and a hover }. The fix comes from the server
 * (`cardFix`), which knows whether this is the main vault or another brain.
 */
export function cardIssue(b) {
  const list = (b.cardProblems || []).map((p) => String(p).trim()).filter(Boolean).map((p) => (/[.!?]$/.test(p) ? p : `${p}.`));
  if (!list.length) return null;
  const fix = b.cardFix || 'edit _brain/card.json in the brain';
  const first = /^.*?[.!?](?=\s|$)/.exec(list[0])[0];
  return { problems: list, fix, reason: list.length > 1 ? `${first} (and ${list.length - 1} more)` : first, text: `${list.join(' ')} Fix: ${fix}.` };
}

/**
 * characterModel(b) -> what a brain's tile shows at a glance: its cairn (stones), notes figure, last change,
 * backup waymark, health waymark, privacy level, where it is kept (GitHub repo or folder) and its strata.
 */
export function characterModel(b, now = new Date(), counts = null) {
  const s = b.sync;
  const syncMark = !s ? { kind: 'pending', word: b.reachable ? 'Not a folder here' : 'Not on this computer', detail: null }
    : { ...(SYNC_WAYMARK[s.summary] || SYNC_WAYMARK['not-repo']), detail: s.text };
  const counted = s ? [s.changes.length + s.more, s.unpushed.length] : [0, 0];
  if (s && s.summary === 'changes' && counted[0]) syncMark.word = `${counted[0]} not saved`;
  const health = !b.reachable ? { kind: 'problem', word: b.stateLabel || 'Cannot be read', detail: b.problem ? `${b.problem.text}${b.problem.fix ? `. Fix: ${b.problem.fix}` : ''}` : null }
    : b.cardProblems.length ? { kind: 'check', word: 'Card needs a fix', reason: cardIssue(b).reason, detail: cardIssue(b).text }
      : b.noCard && !b.own ? { kind: 'check', word: 'No card yet' }
        : { kind: 'ok', word: 'Ready' };
  const remote = (s && s.remote) || b.repo || null;
  const repo = repoLabel(remote);
  const lastIso = s && s.lastCommit && s.lastCommit.date ? s.lastCommit.date : null;
  return {
    stones: cairnStones(b.notes ?? b.files),
    notes: b.notes ?? b.files,
    lastChange: s && s.lastCommit ? s.lastCommit.when : null,
    lastChangeAt: lastIso,
    sync: syncMark,
    health,
    privacy: { level: b.privacyCeiling, word: PRIVACY_WORD[b.privacyCeiling] || b.privacyCeiling },
    kept: repo ? { kind: repo.github ? 'github' : 'git', label: repo.path, host: repo.host } : b.path ? { kind: 'folder', label: b.path.split(/[\\/]/).filter(Boolean).slice(-2).join('/'), host: null } : null,
    strata: strataModel(b, counts),
  };
}

/**
 * strataModel(b, counts?) -> { bands: [{ label, count, share, series, privacy }], total, source, count, grouped, empty }
 * one band per zone (notes in it), in the zones' order; without zones, one band per note type from `counts` (the
 * active brain's /api/brain/context), else one band per top-level folder (`b.folders`).
 * Bands under 3 % are folded into "Other" (only when there are more than 4) and a zone without notes is not drawn,
 * so `bands.length` is NOT the number of zones: `count` is (zones, note types or folders on the card), `grouped` is
 * how many of them sit inside "Other" and `empty` how many have no notes and no band. The names of the grouped ones
 * are in `groupedLabels`. Series 1..STRATA_SERIES colour the bands in turn (the palette repeats after that, and
 * never a status colour); "Other" is series 0, the neutral one.
 */
export const STRATA_SERIES = 8;

export function strataModel(b, counts = null) {
  let raw = [];
  let source = 'none';
  if (b.zones && b.zones.some((z) => typeof z.files === 'number')) {
    raw = b.zones.map((z) => ({ label: z.title, count: z.files || 0, privacy: z.privacy || null, folder: z.folder }));
    source = 'zones';
  } else if (counts && Object.keys(counts).length) {
    raw = Object.entries(counts).filter(([, n]) => n > 0).sort((x, y) => y[1] - x[1]).map(([t, n]) => ({ label: typeLabel(t), count: n, privacy: null, type: t }));
    source = 'types';
  } else if (b.folders && b.folders.length) {
    // No zones on the card and not the brain whose notes are shown: its top-level folders, as they are on disk.
    raw = b.folders.map((f) => ({ label: f.folder, count: f.files || 0, privacy: null, folder: f.folder }));
    source = 'folders';
  }
  const total = raw.reduce((a, r) => a + r.count, 0);
  if (!total) return { bands: [], total: 0, source, count: raw.length, grouped: 0, groupedLabels: [], empty: 0 };
  const kept = [];
  const groupedLabels = [];
  let other = 0;
  let empty = 0;
  for (const r of raw) {
    if (r.count / total < 0.03 && raw.length > 4) {
      if (r.count) { other += r.count; groupedLabels.push(r.label); } else empty += 1;
    } else kept.push(r);
  }
  if (other) kept.push({ label: 'Other', count: other, privacy: null, other: true });
  // Colours: the n-th drawn band takes series n (1..STRATA_SERIES, then again), "Other" the neutral series 0.
  let n = 0;
  const bands = kept.map((r) => ({ ...r, share: r.count / total, series: r.other ? 0 : (n++ % STRATA_SERIES) + 1 }));
  return { bands, total, source, count: raw.length, grouped: groupedLabels.length, groupedLabels, empty };
}

/**
 * strataSummary(strata) -> { text, note, aria }  what the label under a strata bar says.
 * `text` counts what is on the card (not the drawn bands), `note` says what the bar leaves out of its own bands
 * (shown as the label's tooltip), `aria` is the accessible name of the bar: every band with its notes, then the note.
 * Null when the bar is empty.
 */
export function strataSummary(strata) {
  if (!strata || !strata.bands.length) return null;
  const n = strata.count;
  const unit = (one, many) => (n === 1 ? one : many);
  const text = strata.source === 'types' ? `${n} ${unit('note type', 'note types')}`
    : strata.source === 'folders' ? `${n} ${unit('folder', 'folders')}, no zones on its card`
      : `${n} ${unit('zone', 'zones')}`;
  const noun = (k) => (strata.source === 'types' ? (k === 1 ? 'note type' : 'note types') : strata.source === 'folders' ? (k === 1 ? 'folder' : 'folders') : (k === 1 ? 'zone' : 'zones'));
  const parts = [];
  if (strata.grouped) parts.push(`${strata.grouped} small ${noun(strata.grouped)} grouped as Other`);
  if (strata.empty) parts.push(`${strata.empty} empty ${noun(strata.empty)} not drawn`);
  const note = parts.length ? parts.join('; ') : null;
  const aria = `${text}. ${strata.bands.map((b) => `${b.label} ${b.count} ${b.count === 1 ? 'note' : 'notes'}`).join(', ')}${note ? `. ${note}` : ''}`;
  return { text, note, aria };
}

/** Questions to try in "Which brain answers?", picked from the brains' own topics when they have some. */
export function routeExamples(brains = []) {
  const out = [];
  for (const b of brains) {
    const t = (b.card && b.card.topics) || [];
    if (t.length) out.push(`Where are my notes about ${String(t[0]).toLowerCase()}?`);
    if (out.length >= 2) break;
  }
  return [...out, 'When is the car insurance due?', 'How do we cut a release?', 'What did we decide about retries?'].slice(0, 4);
}

/**
 * brainAddProblem(error, asked?) -> { kind, title, body, help?, raw }
 * B3: a failed clone or add said in one plain line (auth missing / not found / network / branch), with the
 * raw git output kept for a "Details" disclosure. `asked` is the repository text the person typed.
 */
export function brainAddProblem(error, asked = '') {
  const raw = String((error && error.message) || 'Unknown error.').replace(/^Refused: /, '').trim();
  const code = String((error && (error.code || (error.detail && error.detail.error && error.detail.error.code))) || '');
  const repo = String(asked || '').trim().replace(/^https?:\/\/(www\.)?github\.com\//i, '').replace(/\.git$/, '') || 'this repository';
  const text = raw.toLowerCase();
  if (code === 'exists' || /already (registered|exists)/.test(text)) return { kind: 'exists', title: 'Already added', body: raw, raw: null };
  if (code === 'ref_missing' || /no branch or tag named/.test(text)) return { kind: 'ref', title: 'That branch does not exist', body: `${repo} has no branch or tag with that name. Leave the branch empty to use its default one.`, raw };
  if (code === 'repo_network' || /could not resolve host|failed to connect|unable to access|network|timed out|took too long/.test(text)) {
    return { kind: 'network', title: 'GitHub cannot be reached', body: 'This computer could not reach the repository host. Check the internet connection (or the proxy), then try again.', raw };
  }
  if (code === 'repo_auth' || /could not read username|authentication failed|terminal prompts disabled|permission denied|sign in|sign-in/.test(text)) {
    return { kind: 'auth', title: `Cairn cannot open ${repo}`, body: 'It does not exist, or this computer is not signed in to GitHub with an account that can read it.',
      help: { label: 'How to sign in', cmd: 'gh auth login', text: 'Sign git in once (GitHub CLI, or Git Credential Manager on Windows), then check again. Already signed in to the GitHub CLI? Run gh auth setup-git once, so that git uses that sign-in. Cairn never asks for a password or keeps one.' }, raw };
  }
  if (/not found|does not exist|repository .* not/.test(text)) return { kind: 'missing', title: `Cairn cannot find ${repo}`, body: 'Check the owner and the name (owner/name, as in the address on GitHub).', raw };
  if (/not a repository|give owner\/name/.test(text)) return { kind: 'input', title: 'That is not a repository address', body: raw, raw: null };
  return { kind: 'other', title: 'This brain cannot be added yet', body: raw, raw: null };
}

/* ---------- Decisions tab: GET /api/brain/timeline as a vertical trail ---------- */

const TIMELINE_KIND = { decision: { word: 'Decision', mark: 'info' }, release: { word: 'Release', mark: 'ok' }, milestone: { word: 'Milestone', mark: 'ok' } };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * timelineModel(env, { kind = 'all' }) -> { total, counts: {all, decision, release, milestone}, groups: [{ key, label, items }], hidden, undated, cut, empty }
 * Newest first (a history is read from today back), grouped by month. Each item: date, day, kind, word, mark,
 * title, path, retired, status, replaced [titles], replacedBy (title|null). Counts never include what is hidden.
 */
export function timelineModel(env, { kind = 'all' } = {}) {
  const d = (env && env.data) || {};
  const all = Array.isArray(d.entries) ? d.entries : [];
  const counts = { all: all.length, decision: 0, release: 0, milestone: 0 };
  for (const e of all) if (counts[e.kind] !== undefined) counts[e.kind] += 1;
  const shown = all.filter((e) => kind === 'all' || e.kind === kind).slice().sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(a.title).localeCompare(String(b.title)));
  const groups = [];
  for (const e of shown) {
    const key = String(e.date).slice(0, 7);
    const [y, m] = key.split('-').map(Number);
    let g = groups.at(-1);
    if (!g || g.key !== key) { g = { key, label: `${MONTHS[m - 1] || key} ${y}`, items: [] }; groups.push(g); }
    const meta = TIMELINE_KIND[e.kind] || { word: e.kind, mark: 'info' };
    g.items.push({
      date: e.date, day: Number(String(e.date).slice(8, 10)) || null, kind: e.kind, word: meta.word, mark: e.retired ? 'pending' : meta.mark,
      title: e.title, path: e.path || null, retired: Boolean(e.retired), status: e.status || null,
      replaced: (e.replaced || []).map((r) => r.title), replacedBy: e.replacedBy ? e.replacedBy.title : null,
    });
  }
  const skipped = d.skipped || {};
  return {
    total: all.length, counts, groups,
    hidden: Number(skipped.hiddenByClassification) || 0,
    undated: Array.isArray(skipped.undated) ? skipped.undated.length : 0,
    cut: (d.cut && d.cut.count) || 0,
    empty: all.length === 0,
  };
}
