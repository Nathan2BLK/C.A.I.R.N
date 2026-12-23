// Notes that may no longer be true, found by fixed rules: no model, no network, nothing written.
//
// Age says little: in a brain that moves fast a note is wrong after a week, and a sound one holds for years.
// What does say something is a sentence that announces its own end ("not merged yet", "still pending",
// "en attente"): it was true the day it was written and someone had to come back to it. So the rule looks for
// such a sentence in a note nobody checked for a while, then for a NEWER note about the same thing.
//   open-claim  the sentence is old and a newer note covers its subject (or the pull request it names, now
//               merged): most likely settled since. Without a newer note it is only listed as old.
// Tried and left out (measured on the 345 notes of Cairn's own development brain): pairs of sentences with the
// same words and different numbers (18 pairs, none a contradiction), and files named in a note but gone from
// the repository (0 of 327).
import { readFileSync } from 'node:fs';
import { basename, extname, relative } from 'node:path';

import { parseNote } from './frontmatter.mjs';
import { isRed } from './labels.mjs';
import { classificationAllowed, isEligibleNote, isRetired } from './retrieval.mjs';
import { fold, isStopword, stem } from './text.mjs';
import { listNotes } from './vault.mjs';

const DAY_MS = 86_400_000;
export const DEFAULT_OPEN_CLAIM_DAYS = 7;
/** Share of a claim's distinctive words a newer note must cover (title and summary count full, body a quarter). */
export const NEWER_NOTE_THRESHOLD = 0.45;
const BODY_WEIGHT = 0.25;
const MIN_WORDS = 4;
const MAX_BODY = 40_000;
const MAX_QUOTE = 200;

// A state that ends: the words of a thing begun or awaited. "Not" alone is not enough ("does not run on
// drafts" is a rule, not a state), so every form carries "yet", "still", a wait, or a participle of delivery.
const OPEN_CLAIM = [
  /(?<!\bare )\bnot (?:yet )?(?:merged|released|published|shipped|wired|implemented|deployed|started|decided|verified|built)(?: yet)?\b(?! (?:on|with|into|as|for|until|unless)\b(?! (?:19|20)\d\d))/i,
  /\bnot yet\b/i,
  /\b(?:still|remains?) (?:open|pending|draft|in draft|missing|waiting|to (?:do|decide|be done|be decided)|not)\b(?! (?:are|is)\b)/i,
  /^(?:[-*+]\s+)?(?:still )?(?:open|to do|todo|à faire|ouvert|reste)\s*:/i,
  /(?:^|[-*:(]\s*)pending\b/i,
  /\bpending[.;)]?$/i,
  /\bwaiting (?:for|on)\b/i,
  /\bto be (?:decided|confirmed|merged|released)\b/i,
  /\b(?:work )?in progress\b/i,
  /\b(?:pas|toujours pas) encore\b/i,
  /\ben attente\b/i,
  /\breste (?:a|à) (?:faire|decider|décider|verifier|vérifier)\b/i,
  /\btoujours (?:ouvert|bloqu|en cours)/i,
  /\ben cours (?:de|d')\b/i,
];
// Written to stay as they are: a release says what was true that day, a journal too.
const RECORD_TYPES = new Set(['daily', 'source']);
// Made of open points: one is worth a word only when something newer seems to settle it.
const WORK_TYPES = new Set(['work-item', 'workstream']);
const RECORD_PATH = /^(?:journal|templates)\//i;
const SETTLED = /\b(?:merged|shipped|released|published|done|fixed|closed|fusionn|livr|publi|corrig)/i;
const PULL_REQUEST = /(?:\bPRs?\s?#?|#)(\d{1,6})\b/g;
// "three PRs were open (117, 118, 119)": once a sentence speaks of pull requests, its bare numbers are some.
const SAYS_PULL_REQUEST = /\b(?:PRs?|pull requests?)\b/i;
const requestsIn = (text) => new Set([...text.matchAll(SAYS_PULL_REQUEST.test(text) ? /(?<![\d.v])(\d{1,6})\b(?![\d.%])/g : PULL_REQUEST)].map((match) => match[1]));
const WORD = /[\p{L}\p{N}]+/gu;

function day(value) {
  const match = String(value ?? '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const time = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(time) ? null : time;
}

const isoDay = (time) => new Date(time).toISOString().slice(0, 10);

/** The day a note was last written or checked: the latest of reviewed, verified and updated, else created. */
export function checkedDay(props) {
  const dates = ['reviewed', 'verified', 'updated'].map((key) => day(props[key])).filter((time) => time !== null);
  return dates.length ? Math.max(...dates) : day(props.created);
}

/** The day its text was last written. A check (`verified`) confirms a text, it does not bring news. */
function writtenDay(props) {
  return day(props.updated) ?? day(props.created);
}

function terms(value) {
  return new Set((fold(value).match(WORD) ?? [])
    .filter((word) => word.length > 2 && !isStopword(word) && !/^\d+$/.test(word)).map(stem));
}

const linkNames = (text) => [...text.matchAll(/\[\[([^\]|#\\]+)/g)].map((match) => fold(match[1].split('/').at(-1)).trim());

function sentences(body) {
  return body.replace(/^(```|~~~)[\s\S]*?^\1\s*$/gm, '')
    .split(/\n+|(?<=[.;!?])\s+/).map((part) => part.trim()).filter((part) => part && !part.startsWith('#'));
}

/** The sentences of a note that say something is not finished, as written (list mark removed). */
export function openClaims(body) {
  return sentences(body).filter((text) => OPEN_CLAIM.some((pattern) => pattern.test(text)))
    .map((text) => text.replace(/^(?:[-*+]|\d+[.)])\s+/, ''));
}

export function isRecord({ path, type, props }) {
  return RECORD_PATH.test(path) || RECORD_TYPES.has(type) || String(props.kind ?? '').toLowerCase() === 'release' || Boolean(props.released);
}

function clip(text, limit) {
  return text.length <= limit ? text : `${text.slice(0, limit - 1).trimEnd()}…`;
}

/** What the search for a newer note needs to know about every note, computed once. */
function evidenceIndex(notes) {
  const frequency = new Map();
  const entries = [];
  for (const note of notes) {
    const head = terms(`${note.title} ${note.summary}`);
    const body = terms(note.body.slice(0, MAX_BODY));
    for (const word of new Set([...head, ...body])) frequency.set(word, (frequency.get(word) ?? 0) + 1);
    entries.push({ note, head, body, written: writtenDay(note.props), names: [fold(note.title).trim(), fold(basename(note.path, extname(note.path))).trim()] });
  }
  const weight = (word) => Math.log((notes.length + 1) / (frequency.get(word) ?? 1));
  return { entries, weight };
}

function newerNote(claim, source, index) {
  const words = terms(claim);
  const linked = new Set(linkNames(claim));
  const requests = requestsIn(claim);
  let total = 0;
  for (const word of words) total += index.weight(word);
  let best = null;
  for (const { note, head, body, written, names } of index.entries) {
    if (note === source || note.retired || written === null || written <= source.checked) continue;
    if (requests.size) {
      const settled = sentences(note.body).some((text) => SETTLED.test(text) && !OPEN_CLAIM.some((pattern) => pattern.test(text))
        && [...requestsIn(text)].some((number) => requests.has(number)));
      if (settled) return { note, written, score: 1, by: 'pull-request' };
    }
    // The note the sentence itself points to is where the open point is kept, not news about it.
    if (words.size < MIN_WORDS || total <= 0 || names.some((name) => linked.has(name))) continue;
    let covered = 0;
    for (const word of words) {
      if (head.has(word)) covered += index.weight(word);
      else if (body.has(word)) covered += BODY_WEIGHT * index.weight(word);
    }
    const score = covered / total;
    if (score >= NEWER_NOTE_THRESHOLD && (!best || score > best.score)) best = { note, written, score, by: 'subject' };
  }
  return best;
}

/**
 * The doubts on `notes` ({ path, props, body, type, title, summary, retired }), limited to `only` (paths) when
 * given: `{ path, quote, since, ageDays, newer: { path, title, date, by, score } | null }`, those with a newer note first.
 */
export function findOpenClaims(notes, { now = new Date(), days = DEFAULT_OPEN_CLAIM_DAYS, only = null } = {}) {
  const today = day(now.toISOString());
  const found = [];
  let index = null;
  for (const note of notes) {
    if ((only && !only.has(note.path)) || note.retired || isRecord(note)) continue;
    const checked = checkedDay(note.props);
    if (checked === null || (today - checked) / DAY_MS < days) continue;
    for (const quote of openClaims(note.body)) {
      index ??= evidenceIndex(notes);
      const newer = newerNote(quote, Object.assign(note, { checked }), index);
      if (!newer && WORK_TYPES.has(note.type)) continue;
      found.push({
        path: note.path, quote: clip(quote, MAX_QUOTE), since: isoDay(checked), ageDays: Math.round((today - checked) / DAY_MS),
        newer: newer ? { path: newer.note.path, title: newer.note.title, date: isoDay(newer.written), by: newer.by, score: Number(newer.score.toFixed(2)) } : null,
      });
    }
  }
  return found.sort((a, b) => Number(Boolean(b.newer)) - Number(Boolean(a.newer)) || b.ageDays - a.ageDays || a.path.localeCompare(b.path));
}

function readCorpus(vault, { mcp, audience }) {
  const notes = [];
  for (const file of listNotes(vault)) {
    const path = relative(vault, file).replaceAll('\\', '/');
    let parsed;
    try { parsed = parseNote(readFileSync(file, 'utf8')); } catch { continue; }
    const { props, body } = parsed;
    // The same walls as an answer: a newer note this reader may not see is not named to it either.
    if (!isEligibleNote(path, props) || (mcp && isRed(props)) || (audience && !classificationAllowed(props.classification, audience))) continue;
    notes.push({
      path, props, body, type: String(props.type), retired: isRetired(props.status),
      title: String(props.title ?? body.match(/^#\s+(.+)$/m)?.[1] ?? basename(path, extname(path))).trim(),
      summary: typeof props.summary === 'string' ? props.summary : '',
    });
  }
  return notes;
}

/** Every note of a brain that a newer one seems to have overtaken, for a screen: private notes left out. */
export function staleNotes(vault, { now = new Date(), days = DEFAULT_OPEN_CLAIM_DAYS } = {}) {
  if (!days) return [];
  const notes = readCorpus(vault, { mcp: true, audience: null });
  const titles = new Map(notes.map(({ path, title }) => [path, title]));
  const seen = new Set();
  return findOpenClaims(notes, { now, days }).filter(({ path, newer }) => newer && !seen.has(path) && seen.add(path))
    .map((doubt) => ({ ...doubt, title: titles.get(doubt.path) }));
}

/** Above this many notes an answer is not held back to look for doubts; `brain garden` still does. */
export const MAX_LIVE_NOTES = 3_000;
const CORPUS_MS = 10 * 60_000;
const corpora = new Map();

/**
 * For an answer about to be sent: the doubts with a newer note on `texts` (path -> the note's text shown). The
 * brain is read only when one of those texts holds an open claim, and kept ten minutes by a long-lived server.
 * Never throws: an answer must not fail because its check did.
 */
export function doubtsOnAnswer(vault, texts, { mcp = false, audience = null, now = new Date() } = {}) {
  try {
    const wanted = new Set([...texts].filter(([, text]) => openClaims(text).length).map(([path]) => path));
    if (!wanted.size) return new Map();
    const key = `${vault}\0${mcp}\0${audience ?? ''}`;
    let corpus = corpora.get(key);
    if (!corpus || Date.now() - corpus.at > CORPUS_MS) {
      let count = 0;
      for (const _file of listNotes(vault)) if ((count += 1) > MAX_LIVE_NOTES) return new Map();
      corpus = { at: Date.now(), notes: readCorpus(vault, { mcp, audience }) };
      corpora.set(key, corpus);
    }
    const doubts = new Map();
    for (const doubt of findOpenClaims(corpus.notes, { now, only: wanted })) {
      if (!doubt.newer || doubts.has(doubt.path)) continue;
      if (texts.get(doubt.path).includes(doubt.quote.slice(0, 60).replace(/…$/, ''))) doubts.set(doubt.path, doubt);
    }
    return doubts;
  } catch {
    return new Map();
  }
}

/** The one line an agent reads next to a passage that may be out of date. */
export function doubtLine({ quote, since, newer }) {
  return `May be out of date: "${clip(quote, 90)}" dates from ${since}; ${newer.path} is newer (${newer.date}). Check it before relying on this.`;
}
