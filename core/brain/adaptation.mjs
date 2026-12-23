// The adaptation card of a foreign brain (`cairn.brain-adaptation/1`): how Cairn reads a folder of notes that
// does not follow its format, measured from the folder itself. No model, no network, no token.
//
// It answers three questions a person has when connecting somebody else's notes:
//   what is it       the format, recognised by the files each tool leaves behind (never guessed from prose);
//   what is read     for each thing Cairn needs (title, summary, type, tags, date), which front matter field of
//                    the brain holds it, and on how many pages Cairn really finds it;
//   what is lost     pages, files, properties and privacy words Cairn does not read, said in plain words.
//
// Rules that keep it safe on any folder:
//   - it never writes into the brain: the field map lives in the brains registry (foreign.mjs applies it);
//   - it never throws: a file that cannot be read is counted, and an unknown layout is plain Markdown;
//   - a field is proposed only on evidence (how many pages have it, what its values look like); without enough,
//     nothing is proposed and the page is read as before, so a wrong guess cannot make reading worse than none;
//   - a privacy label is never mapped, only reported: the brain's declared floor stays the only authority;
//   - the owner's own choice always wins over the measure and survives a new one.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { normalizeCard, suggestCard } from './cards.mjs';
import { parseNote } from './frontmatter.mjs';
import {
  ADAPTATION_SCHEMA, ADAPTED_ROLES, FIELD_NAME, FOREIGN_DEFAULTS, foreignProfile, foreignProps, listForeignNotes, MAX_FOREIGN_FILES, normalizeAdaptation,
} from './foreign.mjs';
import { LABEL_KEYS } from './labels.mjs';

export const MAX_SAMPLED_PAGES = 2000;
const MAX_WALKED = 60000;
const MAX_FIELDS = 400;
const MAX_OFFERED = 60;

// The usual names of each role, read without any map (foreignProps), then the other names it is looked for
// under, most specific first. English, French, Spanish, German and Italian, as front matter is written.
const USUAL = Object.freeze({
  title: ['title'], summary: ['summary', 'description', 'abstract'], type: ['type'],
  tags: ['tags', 'keywords', 'labels', 'categories'], updated: ['updated'],
});
const ALIASES = Object.freeze({
  title: ['name', 'titre', 'titulo', 'titel', 'titolo', 'heading', 'subject', 'page_title'],
  summary: ['resume', 'tldr', 'tl_dr', 'synopsis', 'excerpt', 'overview', 'resumen', 'zusammenfassung', 'riassunto', 'desc', 'subtitle'],
  type: ['note_type', 'notetype', 'doc_type', 'doctype', 'document_type', 'content_type', 'page_type', 'kind', 'category', 'categorie', 'class'],
  tags: ['topics', 'topic', 'tag', 'mots_cles', 'mots-cles', 'motscles', 'themes', 'theme', 'subjects', 'etiquetas', 'schlagworte'],
  updated: ['last_updated', 'updated_at', 'last_modified', 'lastmodified', 'date_modified', 'modified', 'lastmod', 'last-modified', 'mise_a_jour', 'date'],
});
// Words other tools use for who may read a page. Cairn does not read them, so a page that has one is reported.
const LABEL_WORDS = /^(confidentiality|confidential|confidentialite|sensitivity|sensitive|security|security_level|access|access_level|visibility|audience|secret|private|restricted|public)$/i;

// Each format by the marks its tool leaves. `file` is a file or folder at the top of the brain. The first
// match wins; the order goes from the most specific mark to the most common one.
const FORMATS = Object.freeze([
  { id: 'okf', name: 'Open Knowledge Format', okf: true },
  { id: 'logseq', name: 'Logseq', file: ['logseq'] },
  { id: 'dendron', name: 'Dendron', file: ['dendron.yml'] },
  { id: 'foam', name: 'Foam', file: ['.foam'] },
  { id: 'docusaurus', name: 'Docusaurus', file: ['docusaurus.config.js', 'docusaurus.config.ts', 'docusaurus.config.mjs'] },
  { id: 'mkdocs', name: 'MkDocs', file: ['mkdocs.yml', 'mkdocs.yaml'] },
  { id: 'hugo', name: 'Hugo', file: ['hugo.toml', 'hugo.yaml', 'hugo.yml', 'hugo.json'] },
  { id: 'jekyll', name: 'Jekyll', file: ['_config.yml', '_config.yaml'] },
  { id: 'gitbook', name: 'GitBook', file: ['SUMMARY.md', '.gitbook.yaml'] },
  { id: 'obsidian', name: 'Obsidian', file: ['.obsidian'] },
]);
export const FORMAT_NAMES = Object.freeze({ ...Object.fromEntries(FORMATS.map(({ id, name }) => [id, name])), notion: 'Notion export', markdown: 'plain Markdown' });

// Files that hold knowledge Cairn does not read as pages.
const DOCUMENTS = new Set(['.mdx', '.html', '.htm', '.org', '.rst', '.adoc', '.asciidoc', '.txt', '.docx', '.doc', '.odt', '.pdf', '.pptx', '.ipynb', '.canvas', '.one']);
const NOTION_NAME = / [0-9a-f]{32}\.(md|markdown)$/i;

const share = (part, whole) => (whole ? part / whole : 0);
const isText = (value) => typeof value === 'string' && value.trim() !== '';
const DATE = /^\d{4}-\d{2}-\d{2}([T ].*)?$/;

function at(root, name) {
  try { statSync(join(root, name)); return true; } catch { return false; }
}

function detectFormat(root, files) {
  for (const format of FORMATS) {
    if (format.okf) {
      try {
        if (parseNote(readFileSync(join(root, 'index.md'), 'utf8')).props.okf_version !== undefined) return { id: format.id, evidence: 'index.md names an okf_version' };
      } catch { /* no index page */ }
      continue;
    }
    const mark = format.file.find((name) => at(root, name));
    if (mark) return { id: format.id, evidence: `it has ${mark}` };
  }
  const notion = files.filter((file) => NOTION_NAME.test(file)).length;
  if (notion >= 2 && share(notion, files.length) >= 0.5) return { id: 'notion', evidence: `${notion} of ${files.length} pages are named the way Notion exports them` };
  return { id: 'markdown', evidence: 'no known tool left a mark here' };
}

/** Files that are not Markdown pages but hold text a person would expect Cairn to read, counted by extension. */
function otherDocuments(root) {
  const counts = new Map();
  let walked = 0;
  const queue = [root];
  while (queue.length && walked < MAX_WALKED) {
    const directory = queue.pop();
    let entries;
    try { entries = readdirSync(directory, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      walked += 1;
      if (entry.name.startsWith('.') || entry.isSymbolicLink() || entry.name === 'node_modules' || entry.name === '_brain') continue;
      if (entry.isDirectory()) queue.push(join(directory, entry.name));
      else if (entry.isFile()) {
        const extension = extname(entry.name).toLowerCase();
        if (DOCUMENTS.has(extension)) counts.set(extension, (counts.get(extension) ?? 0) + 1);
      }
    }
  }
  return Object.fromEntries([...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
}

// Do the values of a field look like the role? Each check is about shape, never about meaning.
function fits(role, field, pagesWithMatter) {
  const { count, texts, lists, distinct, short, dates } = field;
  if (role === 'tags') return texts + lists >= count * 0.8;
  if (role === 'updated') return dates >= count * 0.8;
  if (texts < count * 0.8) return false;
  // A type repeats: few different words, each short. A title does not: nearly one per page.
  if (role === 'type') return short >= texts * 0.9 && distinct.size <= Math.max(2, Math.min(40, count / 2));
  if (role === 'title') return distinct.size >= Math.min(count, 200) * 0.8;
  return pagesWithMatter > 0;
}

// The field to read for a role, or null. A field is proposed when at least a fifth of the pages with front
// matter have it, when it is on more pages than the usual names, and when its values have the right shape.
function propose(role, fields, withMatter) {
  const usual = Math.max(0, ...USUAL[role].map((name) => fields.get(name)?.count ?? 0));
  for (const alias of ALIASES[role]) {
    const found = [...fields].filter(([name]) => name.toLowerCase() === alias).sort((a, b) => b[1].count - a[1].count)[0];
    if (!found) continue;
    const [name, field] = found;
    if (field.count < Math.min(3, withMatter) || share(field.count, withMatter) < 0.2 || field.count <= usual) continue;
    if (fits(role, field, withMatter)) return { field: name, pages: field.count };
  }
  return null;
}

function linkStyle({ wiki, markdown }) {
  if (!wiki && !markdown) return 'none';
  if (!wiki || !markdown) return wiki ? 'wiki' : 'markdown';
  return wiki >= markdown * 4 ? 'wiki' : markdown >= wiki * 4 ? 'markdown' : 'mixed';
}

/**
 * Measure the brain at `root`. `stored` is its adaptation in the registry, whose owner-set fields are kept;
 * `map` holds fields the owner names now ({ role: field name, or null to go back to the measure }).
 * Always returns a card, whatever the folder holds; `level` says how well Cairn reads it:
 *   good      nearly every page has its own title and Cairn sees nothing it cannot read;
 *   partial   it is searchable, and something listed in `limits` is not read;
 *   poor      little or nothing can be read as pages.
 */
export function measureAdaptation(root, { stored = null, map = {}, sample = MAX_SAMPLED_PAGES } = {}) {
  const base = resolve(root);
  const files = [...listForeignNotes(base)];
  // An even stride over the sorted list: every folder is represented, and the same brain gives the same card.
  const step = Math.max(1, files.length / sample);
  const picked = files.length <= sample ? files : Array.from({ length: sample }, (_, index) => files[Math.floor(index * step)]);

  const pages = [];
  const fields = new Map();
  const labels = new Map();
  const links = { wiki: 0, markdown: 0 };
  const lost = { unreadable: 0, partlyRead: 0, toml: 0, inlineProperties: 0 };
  let withMatter = 0;
  for (const file of picked) {
    let parsed;
    try {
      parsed = parseNote(readFileSync(file, 'utf8'));
    } catch {
      lost.unreadable += 1;
      continue;
    }
    pages.push({ path: relative(base, file).replaceAll('\\', '/'), parsed });
    if (parsed.hasFm) withMatter += 1;
    if (parsed.errors?.some((error) => error === 'UNPARSEABLE_FRONTMATTER' || error === 'MULTILINE_YAML')) lost.partlyRead += 1;
    const body = parsed.body.slice(0, 20000);
    if (/^\+\+\+\s*\n/.test(body)) lost.toml += 1;
    if (/^[ \t]*(?:- )?[A-Za-z][\w-]{0,40}:: \S/m.test(body)) lost.inlineProperties += 1;
    if (/\[\[[^\]\n]{1,300}\]\]/.test(body)) links.wiki += 1;
    if (/\]\((?![a-z][a-z0-9+.-]*:|#)[^)\n]{1,300}\.(?:md|markdown)(?:#[^)\n]{0,200})?\)/i.test(body)) links.markdown += 1;
    for (const [name, value] of Object.entries(parsed.props)) {
      if (LABEL_WORDS.test(name) && !Object.hasOwn(LABEL_KEYS, name)) labels.set(name, (labels.get(name) ?? 0) + 1);
      if (!FIELD_NAME.test(name) || Object.hasOwn(LABEL_KEYS, name)) continue;
      if (!fields.has(name) && fields.size >= MAX_FIELDS) continue;
      const field = fields.get(name) ?? { count: 0, texts: 0, lists: 0, short: 0, dates: 0, distinct: new Set() };
      if (Array.isArray(value) ? value.length : isText(value)) {
        field.count += 1;
        if (Array.isArray(value)) field.lists += 1;
        else {
          field.texts += 1;
          if (value.length <= 40) field.short += 1;
          if (DATE.test(value.trim())) field.dates += 1;
          if (field.distinct.size < 1000) field.distinct.add(value.trim().toLowerCase());
        }
      }
      fields.set(name, field);
    }
  }

  const kept = normalizeAdaptation(stored);
  const chosen = {};
  const mapped = {};
  const owner = [];
  for (const role of ADAPTED_ROLES) {
    const asked = Object.hasOwn(map, role);
    const own = asked ? map[role] : kept?.owner?.includes(role) ? kept.fields[role] ?? null : null;
    if (own) {
      chosen[role] = own;
      owner.push(role);
      mapped[role] = { field: own, pages: fields.get(own)?.count ?? 0, by: 'you' };
      continue;
    }
    const found = propose(role, fields, withMatter);
    if (found) {
      chosen[role] = found.field;
      mapped[role] = { ...found, by: 'measured' };
    }
  }

  // What Cairn really gets with this map, counted by the very code that reads the pages.
  const profile = { ...FOREIGN_DEFAULTS, fields: chosen };
  const read = { title: 0, summary: 0, type: 0, tags: 0, updated: 0 };
  for (const { path, parsed } of pages) {
    const props = foreignProps(path, parsed, profile);
    if ((chosen.title && isText(parsed.props[chosen.title])) || parsed.props.title || /^#\s+.+$/m.test(parsed.body)) read.title += 1;
    if (props.summary.trim()) read.summary += 1;
    if (props.type !== 'page') read.type += 1;
    if (props.tags.length) read.tags += 1;
    if (props.updated) read.updated += 1;
  }

  const format = detectFormat(base, files);
  const documents = otherDocuments(base);
  const otherFiles = Object.values(documents).reduce((sum, count) => sum + count, 0);
  const limits = [];
  const say = (id, text) => limits.push({ id, text });
  const many = (count, one, more = `${one}s`) => `${count} ${count === 1 ? one : more}`;
  if (!files.length) say('no-pages', 'No Markdown page was found: there is nothing Cairn can read here.');
  if (files.length >= MAX_FOREIGN_FILES) say('too-many', `Only the first ${MAX_FOREIGN_FILES} pages are read.`);
  if (otherFiles) say('other-files', `${many(otherFiles, 'file')} in other formats (${Object.keys(documents).slice(0, 5).join(', ')}) ${otherFiles === 1 ? 'is' : 'are'} not read.`);
  if (lost.unreadable) say('unreadable', `${many(lost.unreadable, 'page')} could not be opened.`);
  if (lost.toml) say('toml', `${many(lost.toml, 'page')} ${lost.toml === 1 ? 'starts' : 'start'} with TOML front matter (+++): its fields are not read, the text is.`);
  if (lost.partlyRead) say('front-matter', `${many(lost.partlyRead, 'page')} ${lost.partlyRead === 1 ? 'has' : 'have'} front matter Cairn reads only in part (nested values, texts over several lines or names with accents).`);
  if (lost.inlineProperties) say('inline-properties', `${many(lost.inlineProperties, 'page')} ${lost.inlineProperties === 1 ? 'writes' : 'write'} properties in the text (name:: value): they are searched as text, not read as fields.`);
  if (labels.size) say('labels', `${[...labels.keys()].sort().slice(0, 5).join(', ')} may say who can read a page. Cairn does not read ${labels.size === 1 ? 'it' : 'them'}: set the privacy of the whole brain for its most private page.`);
  for (const role of owner) if (!mapped[role].pages) say(`empty-${role}`, `You chose ${mapped[role].field} for ${role}, and no page has it.`);

  const titled = share(read.title, pages.length);
  const missed = share(lost.unreadable + lost.toml + lost.partlyRead, picked.length);
  const level = !pages.length || otherFiles > files.length * 4 ? 'poor'
    : titled >= 0.8 && missed <= 0.1 && otherFiles <= files.length * 0.25 && !labels.size && files.length < MAX_FOREIGN_FILES ? 'good' : 'partial';

  return {
    schema: ADAPTATION_SCHEMA,
    format: format.id,
    formatName: FORMAT_NAMES[format.id],
    evidence: format.evidence,
    level,
    pages: { total: files.length, measured: pages.length, withFrontMatter: withMatter },
    fields: mapped,
    read,
    links: linkStyle(links),
    // The fields somebody may choose from, most common first (labels about who may read a page are never offered).
    available: [...fields].filter(([name, { count }]) => count && !LABEL_WORDS.test(name)).map(([name, { count }]) => ({ name, pages: count }))
      .sort((a, b) => b.pages - a.pages || a.name.localeCompare(b.name)).slice(0, MAX_OFFERED),
    folders: new Set(files.map((file) => relative(base, file).replaceAll('\\', '/')).filter((path) => path.includes('/')).map((path) => path.split('/')[0])).size,
    otherFiles: documents,
    limits,
    stored: normalizeAdaptation({ schema: ADAPTATION_SCHEMA, format: format.id, level, fields: chosen, owner }),
  };
}

/** The same measure for a registration, where nothing may stop it: null when the folder cannot be measured. */
export function adaptationFor(root, options = {}) {
  try {
    return measureAdaptation(root, options);
  } catch {
    return null;
  }
}

const LEVEL_TEXT = Object.freeze({
  good: 'Cairn reads it well',
  partial: 'Cairn reads it in part',
  poor: 'Cairn can read little of it',
});
const ROLE_TEXT = Object.freeze({ title: 'title', summary: 'summary', type: 'type', tags: 'tags', updated: 'date' });

/** The card as lines of text. `id` names a registered brain; without it the folder is only previewed. */
export function formatAdaptation(card, { id = null, changed = false } = {}) {
  const { measured, total } = card.pages;
  const lines = [
    `${id ?? 'This folder'}: ${card.formatName} (${card.evidence}). ${LEVEL_TEXT[card.level]}.`,
    `${total} page${total === 1 ? '' : 's'}${measured < total ? `, ${measured} measured` : ''}. Links: ${card.links}.`,
  ];
  if (measured) {
    lines.push('', 'What Cairn finds on each page:');
    for (const role of ADAPTED_ROLES) {
      const from = card.fields[role];
      lines.push(`  ${ROLE_TEXT[role].padEnd(8)} ${String(Math.round(share(card.read[role], measured) * 100)).padStart(3)} %${from ? `  from its field ${from.field}${from.by === 'you' ? ' (your choice)' : ''}` : ''}`);
    }
  }
  if (card.limits.length) lines.push('', 'What is not read:', ...card.limits.map(({ text }) => `  - ${text}`));
  if (changed) lines.push('', `Not used yet. Use it: cairn brain adaptation ${id} --write`);
  return lines;
}

/** The card Cairn suggests for a registered foreign brain, as the registry keeps it. */
export function suggestedCard(entry) {
  return normalizeCard(suggestCard(entry.path, { foreign: foreignProfile(entry), name: entry.id }).card).card;
}

/**
 * Fill in what the registry keeps about a foreign brain: its adaptation, then the card suggested with it, so
 * the card's words come from the right fields. `entry` is changed in place; `adapt: false` (the early feature is
 * off) only suggests the card, as before. Returns the measured card, or null.
 */
export function describeForeignBrain(entry, { adapt = false, keepCard = false } = {}) {
  const measured = adapt ? adaptationFor(entry.path, { stored: entry.adaptation }) : null;
  if (measured) entry.adaptation = measured.stored;
  if (!keepCard || !entry.card) entry.card = suggestedCard(entry);
  return measured;
}

/** One sentence for the place where a foreign brain is added: what it is and what is not read. */
export function adaptationSentence(card) {
  const from = ADAPTED_ROLES.filter((role) => card.fields[role]).map((role) => `${ROLE_TEXT[role]} from ${card.fields[role].field}`);
  return `It looks like ${card.formatName}. ${LEVEL_TEXT[card.level]}${from.length ? ` (${from.join(', ')})` : ''}.${card.limits.length ? ` ${card.limits.map(({ text }) => text).join(' ')}` : ''}`;
}
