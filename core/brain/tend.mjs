// `cairn brain tend`: what to look at today, three notes at most. The garden lists everything a brain needs; read
// whole it is a wall, and in a brain of several people everyone would start with the same first line. Here each note
// to tend belongs to one person, by a rule every computer computes alike from the brain and its git history: no
// server, no assignment file, nothing written, no model.
//
//   who         the people who committed to the brain in the last 60 days, and you (a shared brain; else you alone)
//   whose note  the person with the highest hash of (week, note, person): the same all week, another draw next week,
//               so the share of someone away is not left for good. Leaving or joining moves only that person's notes.
//   today       within your share, a wrong fact before a chore before a hint; among equals a draw of the day, so
//               that a note you skipped does not come first every morning
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { collaborationOf } from './collaboration.mjs';
import { parseNote } from './frontmatter.mjs';
import { gardenBrain } from './garden.mjs';
import { isRed } from './labels.mjs';
import { git as safeGit } from '../security/git.mjs';

export const PER_DAY = 3;
const ACTIVE_DAYS = 60;
const DAY_MS = 86_400_000;
// A reader is told something false: before a note that only needs care.
const WRONG_FACT = new Set(['out-of-date', 'replaced-current', 'superseded-linked']);
// Reading the note again and finding it true settles these: `verified` is then the whole fix.
export const CHECKABLE = Object.freeze(['stale', 'stale-undated', 'out-of-date', 'open-claim']);

const hash = (...parts) => createHash('sha256').update(parts.join('\0')).digest('hex');
const tierOf = ({ rule, severity }) => (WRONG_FACT.has(rule) ? 0 : severity === 'warn' ? 1 : 2);
/** The week of a day, Monday to Sunday, as a number (1970-01-01 was a Thursday). */
const weekOf = (date) => Math.floor((Date.parse(`${date}T00:00:00Z`) / DAY_MS + 3) / 7);
const cleanName = (name) => String(name ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 60);

/** Your share of `findings` on `date`, as { items (PER_DAY at most), mine (notes in your share) }. */
export function shareOut(findings, { people, me, date }) {
  const week = weekOf(date);
  const ownerOf = (path) => people.map((name) => [hash(week, path, name), name]).sort().at(-1)[1];
  const byNote = new Map();
  for (const item of findings) byNote.set(item.path, [...(byNote.get(item.path) ?? []), item]);
  const mine = [...byNote].filter(([path]) => people.length < 2 || ownerOf(path) === me).map(([path, list]) => {
    const [first, ...others] = list.sort((a, b) => tierOf(a) - tierOf(b) || a.rule.localeCompare(b.rule));
    return { ...first, path, others: others.length, canCheck: CHECKABLE.includes(first.rule) };
  });
  mine.sort((a, b) => tierOf(a) - tierOf(b) || (hash(date, a.path) < hash(date, b.path) ? -1 : 1));
  return { items: mine.slice(0, PER_DAY), mine: mine.length };
}

/** Who tends this brain: { people: [name], me }. Names come from git and stay on this computer. */
export function brainPeople(vault, { now = new Date() } = {}) {
  const ask = (args) => { try { return String(safeGit(vault, args)).trim(); } catch { return ''; } };
  const mine = { name: cleanName(ask(['config', '--get', 'user.name'])) || 'me', email: ask(['config', '--get', 'user.email']).toLowerCase() };
  if (collaborationOf(vault) !== 'shared') return { people: [mine.name], me: mine.name };
  const names = new Map(); // the name in lower case -> as first seen
  let me = null;
  const since = new Date(now.getTime() - ACTIVE_DAYS * DAY_MS).toISOString();
  for (const line of ask(['log', `--since=${since}`, '--format=%aN%x00%aE', '--', '.']).split('\n')) {
    const [author, email = ''] = line.split('\0');
    const name = cleanName(author);
    if (!name || /\[bot\]$/i.test(name)) continue;
    if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
    if (mine.email && email.toLowerCase() === mine.email) me ??= names.get(name.toLowerCase());
  }
  me = names.get(mine.name.toLowerCase()) ?? me ?? mine.name;
  names.set(me.toLowerCase(), me);
  return { people: [...names.values()].sort(), me };
}

/** The garden's report, with the lines that name a privacy-red note left out unless `showPrivate`. */
function readGarden(vault, { now, audience, brainId, showPrivate }) {
  const report = gardenBrain(vault, { now, audience, brainId });
  const red = new Map();
  const isPrivate = (path) => {
    if (typeof path !== 'string' || !path.endsWith('.md') || !existsSync(join(vault, path))) return false;
    if (!red.has(path)) { try { red.set(path, isRed(parseNote(readFileSync(join(vault, path), 'utf8')).props)); } catch { red.set(path, true); } }
    return red.get(path);
  };
  const findings = showPrivate ? report.findings : report.findings.filter((item) => ![item.path, item.target, item.newer?.path, ...(item.paths ?? [])].some(isPrivate));
  return { ...report, findings, hidden: [...red.values()].filter(Boolean).length };
}

/**
 * Today's list: { date, people (how many share the brain), items: [{ path, title, rule, severity, why, action,
 * command, canCheck, others }], mine, total, hidden }. `showPrivate: false` leaves out every line that names a
 * privacy-red note (`hidden` counts those notes). `audience` is the garden's.
 */
export function tendBrain(vault, { now = new Date(), audience = null, brainId = null, showPrivate = true } = {}) {
  const report = readGarden(vault, { now, audience, brainId, showPrivate });
  const { people, me } = brainPeople(vault, { now });
  const { items, mine } = shareOut(report.findings, { people, me, date: report.date });
  return {
    schemaVersion: 1, brain: report.brain, date: report.date, people: people.length, mine,
    total: new Set(report.findings.map(({ path }) => path)).size, hidden: report.hidden,
    items: items.map(({ path, rule, severity, why, action, command, canCheck, others }) => ({ path, title: titleOf(vault, path), rule, severity, why, action, command, canCheck, others })),
  };
}

/**
 * What "still true" writes for `path`: { path, title, set: 'verified=<today>', command }, or null when the garden
 * does not say that reading this note again settles something. Only such a note can be marked, by its exact path.
 */
export function checkedPlan(vault, path, { now = new Date(), audience = null, showPrivate = true } = {}) {
  const report = readGarden(vault, { now, audience, brainId: null, showPrivate });
  if (!report.findings.some((item) => item.path === path && CHECKABLE.includes(item.rule))) return null;
  const set = `verified=${report.date}`;
  return { path, title: titleOf(vault, path), set, command: `cairn brain set "${path}" ${set}` };
}

function titleOf(vault, path) {
  try {
    const { props, body } = parseNote(readFileSync(join(vault, path), 'utf8'));
    return String(props.title ?? /^#\s+(.+)$/m.exec(body)?.[1] ?? basename(path, '.md')).slice(0, 200);
  } catch { return basename(path, '.md'); }
}
