// View models of the Workspace's wide views: every session at once, the questions waiting for the person,
// projects (one meaning: a folder and everything your sessions did in it) and creations. Pure functions.
import { filterSessions, sessionName, stateMeta, toolName } from './model-workspace.mjs';
import { COMPARISON_ID } from './model-ws-compare.mjs';
import { fmtInt, plural, relTime } from './format.mjs';

/** The wide views share the route of a session: "#/workspace/all", "/creations", "/pr-<id>"; a session is "/ws-<id>". */
export function workspaceView(param) {
  if (param === 'all') return { view: 'all' };
  if (param === 'creations') return { view: 'creations' };
  if (param === 'comparisons') return { view: 'comparisons' };
  if (COMPARISON_ID.test(param || '')) return { view: 'comparison', comparison: param };
  if (/^pr-[a-f0-9]{12}$/.test(param || '')) return { view: 'project', project: param };
  if (!param || param === 'new') return { view: 'home' };
  return { view: 'session', session: param };
}

export const PROJECT_MEANING = 'A project is a folder, and everything your sessions did in it.';
export const NO_PROJECT = Object.freeze({ id: null, name: 'Chats', color: 'none', folder: null });

const ACTIVE = new Set(['needs-you', 'working', 'starting', 'ready']);
/** A session whose tool still runs. One left over from before a restart is not, whatever its last state was. */
export const isActive = (s) => ACTIVE.has(s.status) && s.live !== false;
const at = (s) => String(s.updatedAt || s.startedAt || '');
const newest = (a, b) => at(b).localeCompare(at(a));
const RANK = { 'needs-you': 0, ready: 1, working: 2, starting: 2 };

/**
 * Every session, by project or by state. In each group the open ones are cards (what needs you first, then the
 * newest) and the earlier ones are rows.
 * @returns {{ groups: Array<{ id, project, label, active, earlier }>, total, active, projects, shown }}
 */
export function overviewModel(sessions = [], projects = [], { groupBy = 'project', query = '' } = {}) {
  const shown = filterSessions(sessions, query);
  const groups = [];
  const make = (id, project, label, rows) => groups.push({
    id, project, label,
    active: rows.filter(isActive).sort((a, b) => (RANK[a.status] ?? 3) - (RANK[b.status] ?? 3) || newest(a, b)),
    earlier: rows.filter((s) => !isActive(s)).sort(newest),
  });
  if (groupBy === 'state') {
    for (const [id, label, test] of [['needs', 'Needs you', (s) => s.status === 'needs-you'], ['ready', 'Your turn', (s) => s.status === 'ready'], ['working', 'Working', (s) => s.status === 'working' || s.status === 'starting']]) {
      const rows = shown.filter((s) => isActive(s) && test(s));
      if (rows.length) make(id, null, label, rows);
    }
    const rest = shown.filter((s) => !isActive(s));
    if (rest.length) make('earlier', null, 'Earlier', rest);
  } else {
    const by = new Map();
    for (const s of shown) by.set(s.project ?? null, [...(by.get(s.project ?? null) ?? []), s]);
    for (const project of projects) {
      const rows = by.get(project.id);
      if (rows || !query) make(project.id, project, project.name, rows ?? []);
    }
    const loose = sessionsOutside(shown, projects);
    if (loose.length) make('none', NO_PROJECT, NO_PROJECT.name, loose);
  }
  return { groups, total: sessions.length, active: sessions.filter(isActive).length, projects: projects.length, shown: shown.length };
}

const sessionsOutside = (sessions, projects) => { const known = new Set(projects.map((p) => p.id)); return sessions.filter((s) => !known.has(s.project)); };

export const projectOf = (projects = [], id = null) => projects.find((p) => p.id === id) ?? NO_PROJECT;

/** The one line under a session's name: what it waits for, does, or last said. */
export function nowLine(s) {
  if (s.status === 'needs-you') return s.question || s.asks?.[0]?.title || 'It waits for your answer.';
  if (s.status === 'working') return s.doing || 'Thinking.';
  if (s.status === 'starting') return 'Getting ready.';
  const last = String(s.last || '').trim();
  return last || (s.status === 'ready' ? 'It waits for your next message.' : `${stateMeta(s.status).word}.`);
}

/** Where a conversation came from or went on to, so two linked sessions do not read as a double. */
export function linkLine(s) {
  if (s.to) return { text: `Went on in ${toolName(s.to.tool)}`, id: s.to.id };
  if (s.from) return { text: `Carried on from ${toolName(s.from.tool)}`, id: s.from.id };
  return null;
}

/** The session acts alone for a limited time (`trustUntil`): until when, or null once that has passed. */
export const trustedUntil = (s, now = new Date()) => (s.trustUntil && Date.parse(s.trustUntil) > now.getTime() ? s.trustUntil : null);

export function projectLine(p, now) {
  if (!p.sessions) return 'No session yet';
  return [plural(p.sessions, 'session'), p.live ? `${fmtInt(p.live)} open` : null, p.lastAt ? `last used ${relTime(p.lastAt, now)}` : null].filter(Boolean).join(', ');
}

// ---------- Questions ----------

export const askKey = (sessionId, ask) => `${sessionId}:${ask.requestId}`;

/** Every open question, oldest first: { key, session, ask }. */
export function openQuestions(sessions = [], { project = undefined } = {}) {
  return sessions.filter((s) => project === undefined || (s.project ?? null) === project)
    .flatMap((session) => (session.asks ?? []).map((ask) => ({ key: askKey(session.id, ask), session, ask })))
    .sort((a, b) => String(a.ask.at ?? '').localeCompare(String(b.ask.at ?? '')));
}

/**
 * The questions as the page keeps them. A card never moves under the pointer: an answered or withdrawn one stays in
 * its place, without its buttons, and new ones join at the end. `sweep` takes the finished ones off; the page does
 * it only while the pointer is elsewhere, so a second click cannot land on the next question's Allow.
 */
export function keepQuestions(kept = [], open = [], { answers = new Map(), sweep = false } = {}) {
  const now = new Map(open.map((q) => [q.key, q]));
  const out = [];
  for (const old of kept) {
    const fresh = now.get(old.key);
    now.delete(old.key);
    const answer = answers.get(old.key) ?? old.answer ?? null;
    if (fresh && !answer) out.push({ ...fresh, state: 'open', answer: null });
    else if (!sweep) out.push({ ...old, state: answer ? 'answered' : 'withdrawn', answer });
  }
  for (const q of now.values()) if (!answers.has(q.key)) out.push({ ...q, state: 'open', answer: null });
  return out;
}

/** What the conversation's own question card reads of a session. */
export const askerState = ({ session, ask }) => ({
  tool: session.tool, cwd: session.cwd,
  agents: [{ id: 'main', name: session.agentName && session.agentActive !== false ? session.agentName : 'Main agent' }, ...(ask.agent ? [{ id: ask.agent, name: ask.agentName || 'Sub-agent' }] : [])],
});

// ---------- Creations ----------

export const CREATION_WORDS = {
  document: { one: 'Document', many: 'Documents' },
  page: { one: 'Page', many: 'Pages' },
  table: { one: 'Table', many: 'Tables' },
  picture: { one: 'Picture', many: 'Pictures' },
  diagram: { one: 'Diagram', many: 'Diagrams' },
  slides: { one: 'Slides', many: 'Slides' },
  code: { one: 'Code changes', many: 'Code changes' },
};

export function creationFilters(counts = {}) {
  const kinds = Object.keys(CREATION_WORDS).filter((kind) => counts[kind]);
  if (kinds.length < 2) return [];
  return [{ value: '', label: 'All', count: kinds.reduce((sum, kind) => sum + counts[kind], 0) }, ...kinds.map((kind) => ({ value: kind, label: CREATION_WORDS[kind].many, count: counts[kind] }))];
}

/** A file name as a title: "export-plan.md" reads "Export plan". The real name stays beside it. */
export function creationTitle(c) {
  if (c.kind === 'code') return `Code changes: ${c.name}`;
  const heading = c.kind === 'document' && /\.(md|markdown)$/i.test(c.name) ? /^\s*(?:---[\s\S]*?\n---\s*)?#\s+(.+)$/m.exec(c.excerpt || '')?.[1]?.trim() : null;
  if (heading) return heading.replace(/[*_`]/g, '').slice(0, 90);
  const words = c.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : c.name;
}

export function creationSource(c) {
  const [first, ...more] = c.sessions || [];
  if (!first) return '';
  return `${c.isNew ? 'Made in' : 'Changed in'} ${first.name}${more.length ? ` and ${plural(more.length, 'more session')}` : ''}`;
}

export const fileSize = (n) => (!Number.isFinite(n) ? null : n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

export const WHY_NOT_SHOWN = {
  missing: 'The file is no longer in its folder: it was moved, renamed or deleted since.',
  large: 'This picture is too large to show here. Open it in its own app.',
  format: 'Cairn does not show this kind of file. Open it in its own app.',
};

/** Rows of a CSV or TSV text, quotes understood, at most `max` rows of 40 columns. */
export function parseTable(text = '', separator = ',', max = 200) {
  const rows = [];
  let row = []; let cell = ''; let quoted = false; let more = false;
  const source = String(text).replace(/^\uFEFF/, '');
  // Spreadsheets in many countries write CSV with semicolons.
  const head = source.split(/\r?\n/, 1)[0];
  const sep = separator === ',' && !head.includes(',') && head.includes(';') ? ';' : separator;
  const endRow = () => { row.push(cell); cell = ''; if (row.length > 1 || row[0] !== '') rows.push(row.slice(0, 40)); row = []; };
  for (let i = 0; i < source.length; i += 1) {
    if (rows.length >= max) { more = true; break; }
    const c = source[i];
    if (quoted) { if (c === '"') { if (source[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false; } else cell += c; continue; }
    if (c === '"' && cell === '') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n') endRow();
    else if (c !== '\r') cell += c;
  }
  if (!more && (cell !== '' || row.length)) endRow();
  return { head: rows[0] ?? [], rows: rows.slice(1), more };
}

/** The first lines of a document as its thumbnail shows them: no front matter, no Markdown signs. */
export function excerptLines(text = '', max = 7) {
  return String(text).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').split(/\r?\n/).map((line) => {
    const heading = /^#{1,6}\s/.test(line);
    return { heading, text: line.replace(/^#{1,6}\s+/, '').replace(/^\s*[-*>]\s+/, '').replace(/[*_`]/g, '').trim() };
  }).filter((line) => line.text && !/^[-|:\s=]+$/.test(line.text)).slice(0, max);
}

/** Changes when a listing of creations may have changed: files or states moved, not on every word an agent writes. */
export const creationsKey = (sessions = []) => sessions.map((s) => `${s.id}:${s.files ?? 0}:${s.turns ?? 0}:${s.status}`).join('|');

export { sessionName };
