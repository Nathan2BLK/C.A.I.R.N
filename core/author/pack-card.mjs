// The part of a pack's card its author writes (`card.json`, core/pack-source/card.mjs), as a creation:
// who the pack is for, how sensitive its data is, which hosts it contacts and what it needs. The draft is
// plain text a person can fill: one need per line, "Name [app]: why the pack needs it (https://…)". The
// checks are the card's own: the file is written to a scratch folder and read by the code that shows it.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findSecretCategory } from '../brain/secrets.mjs';
import { placeholderIn } from '../lint/definitions.mjs';
import { buildPackCard, CARD_FILE, DATA_LEVELS, DECLARED_SCHEMA, programOf } from '../pack-source/card.mjs';
import { listOf } from './build.mjs';

export { CARD_FILE };
export const CARD_FIELDS = Object.freeze(['audience', 'data', 'network', 'technologies']);
export const NEED_WORDS = Object.freeze(['program', 'service', 'app', 'account']);
export const DATA_INFO = Object.freeze({
  public: 'Nothing private goes through it.',
  internal: 'It works on your team\'s own files and notes.',
  restricted: 'It handles private or confidential data.',
});
if (DATA_LEVELS.some((level) => !DATA_INFO[level])) throw new Error('author/pack-card: a data level has no explanation');

const text = (value) => (typeof value === 'string' ? value.trim() : '');
const oneLine = (value) => text(value).replace(/\s*\r?\n\s*/g, ' ');
// "Name <id> [kind, optional]: why (https://…)". The id is only written when it is not the one the name gives.
const NEED_LINE = /^([^:<>[\]]+?)\s*(?:<([^<>]*)>)?\s*(?:\[([^\]]*)\])?\s*:\s+(.*?)\s*(?:\((https?:\/\/[^\s()]+)\))?\s*$/;

/** The id a need gets from its name: the one Cairn measures for a program it knows (Node.js is `node`), else its words. */
function needId(name, kind) {
  const lower = name.toLowerCase();
  if (kind === 'program' && /^[\w.+-]+$/.test(lower)) {
    const known = programOf(lower.replace(/\.js$/, ''));
    if (known) return known.id;
  }
  return lower.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9.]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 40);
}

/** Lines to `technologies` entries; `problems` name the lines that cannot be read. */
export function parseNeeds(value) {
  const technologies = [];
  const problems = [];
  for (const line of listOf(value)) {
    const match = NEED_LINE.exec(line);
    if (!match || !match[4]) { problems.push(`"${line}" is not "Name [${NEED_WORDS.join(' | ')}]: why the pack needs it".`); continue; }
    const words = (match[3] ?? '').split(',').map((word) => word.trim().toLowerCase()).filter(Boolean);
    const kinds = words.filter((word) => word !== 'optional');
    if (kinds.length > 1 || (kinds[0] && !NEED_WORDS.includes(kinds[0]))) { problems.push(`${match[1]}: [${match[3]}] is not one of ${NEED_WORDS.map((word) => `[${word}]`).join(', ')}, with ", optional" when the pack works without it.`); continue; }
    const kind = kinds[0] ?? 'app';
    const name = match[1].trim();
    technologies.push({ id: text(match[2]) || needId(name, kind), name, kind, why: match[4], ...(words.includes('optional') ? { optional: true } : {}), ...(match[5] ? { url: match[5] } : {}) });
  }
  return { technologies, problems };
}

/** `technologies` back to lines, the way the form shows them. */
export function needLines(technologies) {
  return (Array.isArray(technologies) ? technologies : []).filter((item) => item && typeof item.name === 'string').map((item) => {
    const kind = item.kind ?? 'app';
    const own = item.id && item.id !== needId(item.name, kind) ? ` <${item.id}>` : '';
    return `${item.name}${own} [${kind}${item.optional === true ? ', optional' : ''}]: ${item.why || 'say why'}${item.url ? ` (${item.url})` : ''}`;
  });
}

/**
 * The card.json a draft becomes, or null when it says nothing. `before`: the card.json being changed; what
 * the form does not ask (a summary, `x-` fields) is kept.
 */
export function declaredCard(draft = {}, before = null) {
  const kept = Object.fromEntries(Object.entries(before && typeof before === 'object' && !Array.isArray(before) ? before : {}).filter(([key]) => key !== 'schema' && !CARD_FIELDS.includes(key)));
  const hosts = listOf(draft.network).map((host) => host.toLowerCase());
  const { technologies } = parseNeeds(draft.technologies);
  const card = {
    ...kept,
    ...(oneLine(draft.audience) ? { audience: oneLine(draft.audience) } : {}),
    ...(text(draft.data) ? { data: text(draft.data) } : {}),
    ...(hosts.length ? { network: hosts.length === 1 && hosts[0] === 'none' ? 'none' : hosts } : {}),
    ...(technologies.length ? { technologies } : {}),
  };
  return Object.keys(card).length ? { schema: DECLARED_SCHEMA, ...card } : null;
}

/** A card.json back to the fields of the form. */
export function cardDraft(card) {
  if (!card || typeof card !== 'object' || Array.isArray(card)) return {};
  return {
    audience: text(card.audience), data: text(card.data),
    network: card.network === 'none' ? ['none'] : Array.isArray(card.network) ? card.network.map(String) : [],
    technologies: needLines(card.technologies),
  };
}

const FIELD_OF = [[/"audience"/, 'audience'], [/"data"/, 'data'], [/"network"|contacts/, 'network']];

/**
 * The checks of the card, and the card itself as people will see it. `existing`: what the pack holds already
 * ({ manifest, requires, artifacts, card }), so what the author says is compared with what Cairn measures.
 * Returns { findings: [{ severity, rule, field, message }], rows: [{ label, value }] }.
 */
export function packCardFindings(draft, { existing = null } = {}) {
  const findings = [];
  const add = (severity, rule, field, message) => findings.push({ severity, rule, field, message });
  for (const problem of parseNeeds(draft.technologies).problems) add('error', 'card-need-line', 'technologies', problem);
  if (listOf(draft.network).length > 1 && listOf(draft.network).some((host) => host.toLowerCase() === 'none')) add('error', 'card-shape', 'network', 'Write "none" alone, or the hosts.');
  for (const field of CARD_FIELDS) {
    const said = Array.isArray(draft[field]) ? draft[field].join('\n') : text(draft[field]);
    const secret = said && findSecretCategory(said);
    if (secret) add('error', 'card-secret', field, `This looks like it contains a ${secret}. The card is shared with the pack.`);
    const left = said && placeholderIn(said);
    if (left) add('warn', 'placeholder-left', field, `Still has template text ("${left}"); write your own.`);
  }
  const declared = declaredCard(draft, existing?.card);
  const scratch = mkdtempSync(join(tmpdir(), 'cairn-author-card-'));
  let card;
  try {
    if (declared) writeFileSync(join(scratch, CARD_FILE), JSON.stringify(declared));
    const built = buildPackCard(scratch, {
      manifest: { ...(existing?.manifest ?? {}), name: text(draft.id), title: text(draft.title) || null, description: text(draft.description) || null },
      requires: existing?.requires ?? {}, artifacts: existing?.artifacts ?? {},
    });
    card = built.card;
    // A field the card refuses would be dropped without a word: here it is an error, on the field to fix.
    for (const item of built.findings) {
      const shape = item.rule === 'card-shape';
      add(shape ? 'error' : item.severity, item.rule, FIELD_OF.find(([sign]) => sign.test(item.message))?.[1] ?? 'technologies', item.message);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  const missing = [['audience', 'who the pack is for'], ['data', 'how private its data is']].filter(([field]) => !text(draft[field]));
  if (missing.length) add('info', 'card-incomplete', missing[0][0], `Say ${missing.map(([, what]) => what).join(' and ')}: people read this card before they turn the pack on.`);
  const { counts, loadedWords, hosts, needs } = card.measured;
  const said = card.declared;
  const held = [['agent', counts.agents], ['skill', counts.skills], ['mode', counts.modes], ['MCP server', counts.mcp], ['recipe', counts.recipes]].filter(([, count]) => count).map(([word, count]) => `${count} ${word}${count > 1 ? 's' : ''}`);
  const contacts = [...new Set([...(said?.network ?? []), ...hosts])];
  const rows = [
    { label: 'For', value: said?.audience || 'not said' },
    { label: 'Data', value: said?.data ? `${said.data}: ${DATA_INFO[said.data]}` : 'not said' },
    { label: 'Contacts', value: contacts.length ? contacts.join(', ') : said?.network ? 'no host' : 'not said' },
    { label: 'Holds', value: held.length ? held.join(', ') : 'nothing yet' },
    { label: 'Loaded every turn', value: `about ${loadedWords.total} words` },
    ...needs.map((need) => ({ label: 'Needs', value: `${need.name}${need.range && need.range !== '*' ? ` ${need.range}` : ''} (${need.kind}${need.optional ? ', optional' : ''})${need.why ? `: ${need.why}` : need.from.some((from) => from !== CARD_FILE) ? `, for ${need.from.filter((from) => from !== CARD_FILE).join(', ')}` : ''}` })),
  ];
  return { findings, rows };
}
