// Finding a note on the brain map: the names, topics and summaries already on screen answer at once, then the
// brain's own search (GET /api/brain/search?brain=) adds the notes whose text says it. Pure: `node --test` runs it.
import { foldText } from './model-graph.mjs';

export const MAP_RESULTS = 12;
export const TEXT_MIN = 3; // characters before the text of the notes is searched

export const searchTerms = (query) => foldText(query).split(/[\s,;]+/).filter(Boolean).slice(0, 8);

const starts = (text, term) => text.startsWith(term) || text.includes(` ${term}`) || text.includes(`-${term}`) || text.includes(`/${term}`);

/** How well one note answers, and where: 0 = not at all. Every word must be found somewhere. */
export function scoreNote(n, terms) {
  const title = n.key ? n.key.title : foldText(n.title);
  const topics = n.key ? n.key.topics : foldText((n.topics || []).join(' · '));
  const summary = n.key ? n.key.summary : foldText(n.summary);
  const path = n.key ? n.key.path : foldText(n.wanted ? '' : n.id);
  let score = 0;
  let where = 'title';
  for (const t of terms) {
    if (title.includes(t)) score += starts(title, t) ? 12 : 7;
    else if (topics.includes(t)) { score += 5; if (where === 'title') where = 'topic'; }
    else if (summary.includes(t)) { score += 3; where = 'summary'; }
    else if (path.includes(t)) { score += 2; if (where === 'title') where = 'folder'; }
    else return { score: 0, where: null };
  }
  const whole = terms.join(' ');
  if (title === whole) score += 60; else if (title.startsWith(whole)) score += 25; else if (terms.length > 1 && title.includes(whole)) score += 12;
  return { score: score + Math.min(4, Math.sqrt(n.degree || 0) * 0.6), where };
}

/**
 * Ranked answers: names first, then what only the text says, in the order the brain's search gave.
 * @param {object} base graphBase()
 * @param {string} query
 * @param {Array<{path: string, title: string, type?: string, summary?: string}>|null} textHits results of the brain's search
 * @returns {{hits: Array<{i: number, where: string}>, off: object[], terms: string[]}} `off`: found, but not on this map
 */
export function searchMap(base, query, textHits = null) {
  const terms = searchTerms(query);
  if (!terms.length) return { hits: [], off: [], terms };
  const hits = [];
  base.nodes.forEach((n, i) => { const { score, where } = scoreNote(n, terms); if (score) hits.push({ i, where, score }); });
  hits.sort((a, b) => b.score - a.score || base.nodes[a.i].title.localeCompare(base.nodes[b.i].title));
  const seen = new Set(hits.map((h) => h.i));
  const off = [];
  for (const r of textHits || []) {
    const i = base.index.get(r.path);
    if (i === undefined) off.push(r);
    else if (!seen.has(i)) { seen.add(i); hits.push({ i, where: 'text', score: 0 }); }
  }
  return { hits, off, terms };
}

/** A text cut into plain and matching parts, accents and case aside: [{ text, hit }]. */
export function markParts(text, terms) {
  const src = String(text || '');
  const folded = [...src].map((c) => foldText(c) || ' ');
  // Folding can turn one character into several (ﬁ -> fi): keep where each one came from.
  let flat = ''; const from = [];
  folded.forEach((f, i) => { for (const c of f) { flat += c; from.push(i); } });
  const chars = [...src];
  const on = new Uint8Array(chars.length);
  for (const t of terms) for (let at = flat.indexOf(t); at !== -1; at = flat.indexOf(t, at + t.length)) for (let j = at; j < at + t.length; j++) on[from[j]] = 1;
  const out = [];
  chars.forEach((c, i) => { const hit = on[i] === 1; if (out.length && out[out.length - 1].hit === hit) out[out.length - 1].text += c; else out.push({ text: c, hit }); });
  return out;
}

export const WHERE_WORD = { title: null, topic: 'in its topics', summary: 'in its summary', folder: 'in its folder', text: 'in its text' };
