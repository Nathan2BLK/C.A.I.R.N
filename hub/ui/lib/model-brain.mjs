// View models for the Brain screen: /api/brain/context, /search, /note and /health (docs/hub/API.md).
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

const HIDDEN_RE = /(\d+) restricted (?:note|result)\(s\) \(privacy: red\) hidden/;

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
 */
export function parseMarkdown(src = '') {
  const lines = String(src).replace(/\r\n?/g, '\n').split('\n');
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
      blocks.push({ t: 'quote', blocks: parseMarkdown(body.join('\n')) });
      continue;
    }
    const item = ITEM.exec(line);
    if (item) { const r = parseList(lines, i); blocks.push(r.block); i = r.next; continue; }
    const para = [line.trim()];
    i += 1;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i]) && !(lines[i].trim().startsWith('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]))) { para.push(lines[i].trim()); i += 1; }
    blocks.push({ t: 'p', text: para.join(' ') });
  }
  return blocks;
}

function parseList(lines, start) {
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
        return { task: task ? (task[1] === ' ' ? 'todo' : 'done') : null, blocks: parseMarkdown(it.body.join('\n')) };
      }),
    },
  };
}

const INLINE = /(`+)([\s\S]*?[^`])\1(?!`)|!\[\[([^\]]+)\]\]|!\[([^\]]*)\]\([^)]*\)|\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]|\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|\*\*(?=\S)([\s\S]*?\S)\*\*|__(?=\S)([\s\S]*?\S)__|(?<![\w*])\*(?=\S)([^*]*?\S)\*(?![\w*])|(?<![\w_])_(?=\S)([^_]*?\S)_(?![\w_])/g;

/**
 * parseInline(text) -> [{t:'text', text} | {t:'code', text} | {t:'strong'|'em', children} | {t:'wiki', target, text}
 *   | {t:'link', href, text} | {t:'embed', text}]
 * Links keep only http(s) and mailto targets; anything else becomes plain text.
 */
export function parseInline(text = '') {
  const out = [];
  const s = String(text);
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
      if (/^(https?:|mailto:)/i.test(href)) out.push({ t: 'link', href, text: m[7] });
      else out.push({ t: 'text', text: m[7] });
    } else if (m[9] !== undefined || m[10] !== undefined) out.push({ t: 'strong', children: parseInline(m[9] ?? m[10]) });
    else out.push({ t: 'em', children: parseInline(m[11] ?? m[12]) });
    last = re.lastIndex;
  }
  if (last < s.length) out.push({ t: 'text', text: s.slice(last) });
  return out;
}
