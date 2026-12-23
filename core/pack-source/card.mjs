// The card of a pack (`cairn.pack-card/1`): what a person needs to know before plugging a pack into Cairn,
// in one place, with two halves that cannot drift apart.
//
//   measured   Computed by Cairn from the pack folder: counts, the words every turn loads, MCP commands and
//              hosts, capabilities, the dependencies Cairn can see, the pinned content hash. The author cannot edit it.
//   declared   Written by the author in `card.json` (optional): who the pack is for, the technologies and accounts
//              it needs and why, which hosts it contacts, how sensitive its data is. A declaration that the
//              measure contradicts is a finding (`card-*`, warn), so the card explains the pack without flattering it.
//
// Pure and total: it reads files only, never runs anything from the pack, and never throws. Anything it cannot
// read becomes a named `problems` entry and a finding, so a card is always produced.
import { join } from 'node:path';
import { parseJson, readFileWithStat } from '../fs/json.mjs';
import { modulePart, readModules, readProfiles } from '../pack-modules.mjs';
import { capabilitiesOf } from './capabilities.mjs';
import { loadedWords } from './loaded-words.mjs';

export const CARD_SCHEMA = 'cairn.pack-card/1';
export const CARD_FILE = 'card.json';
export const DECLARED_SCHEMA = 'cairn.pack-card-declared/1';
export const MAX_CARD_BYTES = 16 * 1024;
export const NEED_KINDS = Object.freeze(['pack', 'engine', 'program', 'service', 'app', 'account']);
export const DATA_LEVELS = Object.freeze(['public', 'internal', 'restricted']);
const DECLARED_FIELDS = new Set(['schema', 'summary', 'audience', 'technologies', 'network', 'data']);
const TECH_KINDS = ['program', 'service', 'app', 'account'];
const TECH_FIELDS = new Set(['id', 'name', 'kind', 'why', 'optional', 'url']);
const MAX_TECHNOLOGIES = 40;

const clip = (text, max) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const SLUG = /^[a-z0-9]+(?:[-.][a-z0-9]+)*$/;

/** The host of an http(s) URL, or null. */
export function hostOf(url) {
  try {
    const parsed = new URL(String(url));
    return /^https?:$/.test(parsed.protocol) ? parsed.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

// Which program a managed MCP server's command starts: the dependency the user must have. Only the first
// word of the command is read, and only the well-known launchers are named; any other command is a plain program.
const LAUNCHERS = Object.freeze({
  npx: { id: 'node', name: 'Node.js (npx)' }, node: { id: 'node', name: 'Node.js' }, npm: { id: 'node', name: 'Node.js (npm)' },
  uvx: { id: 'uv', name: 'uv (uvx)' }, uv: { id: 'uv', name: 'uv' },
  python: { id: 'python', name: 'Python' }, python3: { id: 'python', name: 'Python' }, py: { id: 'python', name: 'Python' },
  docker: { id: 'docker', name: 'Docker' }, deno: { id: 'deno', name: 'Deno' }, bunx: { id: 'bun', name: 'Bun (bunx)' },
});
export function programOf(command) {
  const first = String(command ?? '').trim().split(/\s+/)[0]?.replace(/\.(cmd|exe|bat)$/i, '').split(/[\\/]/).pop().toLowerCase();
  if (!first) return null;
  return LAUNCHERS[first] ?? { id: first.replace(/[^a-z0-9._-]/g, '').slice(0, 40) || 'program', name: first.slice(0, 40) };
}

/**
 * Reads `card.json` of a pack folder. Returns { declared, findings, present }. A file that is missing is not a
 * problem (`present: false`); one that cannot be read, is too big or has the wrong shape is a finding, and the
 * parts that are valid are still returned.
 */
export function readDeclaredCard(dir) {
  const findings = [];
  const add = (rule, severity, message) => findings.push({ rule, severity, message, file: CARD_FILE });
  const file = join(dir, CARD_FILE);
  let raw;
  try {
    // One open handle: the checks are about the very file that is read, so nothing can change between them.
    const { stat, text } = readFileWithStat(file, { maxBytes: MAX_CARD_BYTES });
    if (text === null) {
      add('card-shape', 'error', stat.isFile() ? `card.json is ${stat.size} bytes; the limit is ${MAX_CARD_BYTES}.` : 'card.json must be a regular file.');
      return { present: true, declared: null, findings };
    }
    raw = parseJson(text);
  } catch (error) {
    if (error?.code === 'ENOENT') return { present: false, declared: null, findings };
    add('card-shape', 'error', `card.json cannot be read: ${String(error.message).slice(0, 160)}`);
    return { present: true, declared: null, findings };
  }
  if (!isObject(raw)) { add('card-shape', 'error', 'card.json must be a JSON object.'); return { present: true, declared: null, findings }; }
  if (raw.schema !== undefined && raw.schema !== DECLARED_SCHEMA) add('card-shape', 'warn', `"schema" should be ${DECLARED_SCHEMA}.`);
  for (const key of Object.keys(raw)) if (!DECLARED_FIELDS.has(key) && !key.startsWith('x-')) add('card-shape', 'warn', `Unknown field "${key}" in card.json is ignored.`);
  const declared = { schema: DECLARED_SCHEMA, summary: '', audience: '', technologies: [], network: null, data: null };
  for (const field of ['summary', 'audience']) {
    if (raw[field] === undefined) continue;
    if (typeof raw[field] === 'string' && raw[field].trim()) declared[field] = clip(raw[field], field === 'summary' ? 300 : 200);
    else add('card-shape', 'warn', `"${field}" must be a sentence.`);
  }
  if (raw.data !== undefined) {
    if (DATA_LEVELS.includes(raw.data)) declared.data = raw.data;
    else add('card-shape', 'warn', `"data" must be one of ${DATA_LEVELS.join(', ')}.`);
  }
  if (raw.network !== undefined) {
    if (raw.network === 'none') declared.network = [];
    else if (Array.isArray(raw.network) && raw.network.every((host) => typeof host === 'string' && /^[a-z0-9.-]+$/i.test(host))) declared.network = [...new Set(raw.network.map((host) => host.toLowerCase()))].slice(0, 50);
    else add('card-shape', 'warn', '"network" must be "none" or a list of host names.');
  }
  if (raw.technologies !== undefined) {
    if (!Array.isArray(raw.technologies)) add('card-shape', 'warn', '"technologies" must be a list.');
    else {
      if (raw.technologies.length > MAX_TECHNOLOGIES) add('card-shape', 'warn', `More than ${MAX_TECHNOLOGIES} technologies: the rest is ignored.`);
      const seen = new Set();
      for (const item of raw.technologies.slice(0, MAX_TECHNOLOGIES)) {
        if (!isObject(item) || typeof item.id !== 'string' || !SLUG.test(item.id) || item.id.length > 40 || typeof item.name !== 'string' || !item.name.trim()) {
          add('card-shape', 'warn', 'Each technology needs an "id" (lower case, digits, dashes) and a "name".');
          continue;
        }
        if (seen.has(item.id)) { add('card-shape', 'warn', `Technology "${item.id}" is listed twice.`); continue; }
        seen.add(item.id);
        const kind = TECH_KINDS.includes(item.kind) ? item.kind : 'app';
        if (item.kind !== undefined && !TECH_KINDS.includes(item.kind)) add('card-shape', 'warn', `Technology "${item.id}": "kind" must be one of ${TECH_KINDS.join(', ')}; app is used.`);
        for (const key of Object.keys(item)) if (!TECH_FIELDS.has(key)) add('card-shape', 'warn', `Technology "${item.id}": unknown field "${key}" is ignored.`);
        const url = typeof item.url === 'string' && hostOf(item.url) && item.url.startsWith('https://') ? item.url.slice(0, 200) : undefined;
        if (item.url !== undefined && !url) add('card-shape', 'warn', `Technology "${item.id}": "url" must be an https address; it is ignored.`);
        declared.technologies.push({
          id: item.id, name: clip(item.name, 60), kind, why: clip(item.why, 200), optional: item.optional === true, ...(url ? { url } : {}),
        });
      }
    }
  }
  return { present: true, declared, findings };
}

// The dependencies Cairn can see in the pack itself. Each names where it comes from, so the person knows why.
function measuredNeeds({ manifest, requires, servers }) {
  const needs = new Map();
  const put = (kind, id, name, from, extra = {}) => {
    const key = `${kind}:${id}`;
    const entry = needs.get(key) ?? { kind, id, name, from: [], optional: false, ...extra };
    for (const source of from) if (!entry.from.includes(source)) entry.from.push(source);
    needs.set(key, entry);
  };
  for (const [name, range] of Object.entries(requires ?? {})) put('pack', name, name, ['pack.json requires.packs'], { range: String(range) });
  for (const [id, value] of Object.entries(manifest?.requires?.engines ?? {})) {
    const optional = isObject(value) && value.optional === true;
    const range = typeof value === 'string' ? value : isObject(value) && typeof value.range === 'string' ? value.range : '*';
    put('engine', id, id, ['pack.json requires.engines'], { range, optional });
    needs.get(`engine:${id}`).optional = optional;
  }
  for (const server of servers ?? []) {
    const label = `MCP server ${server.name}`;
    if (server.url) {
      const host = hostOf(server.url);
      if (host) put('service', host, host, [label], { url: server.url });
    } else if (server.command) {
      const program = programOf(server.command);
      if (program) put('program', program.id, program.name, [label]);
    }
  }
  return [...needs.values()];
}

/**
 * The card of a validated pack.
 * @param {string} dir the pack folder
 * @param {{manifest: object, requires?: object, artifacts?: object, capabilities?: object, sha256?: string|null,
 *          files?: number, bytes?: number, contributes?: object}} input what `validatePack` already read
 * @returns {{card: object, findings: Array<{rule, severity, message, file?}>}}
 */
export function buildPackCard(dir, input = {}) {
  const { manifest = {}, requires = {}, artifacts = {}, capabilities = {} } = input;
  const problems = [];
  const safe = (label, fn, fallback) => {
    try { return fn(); } catch (error) { problems.push(`${label}: ${String(error.message).slice(0, 120)}`); return fallback; }
  };
  const agents = artifacts.agents ?? [];
  const modes = artifacts.modes ?? [];
  const servers = artifacts.servers ?? [];
  const skills = artifacts.skills ?? [];
  const recipes = artifacts.recipes ?? [];

  const loaded = safe('loaded words', () => loadedWords({ agents, modes, recipes }), { rosterWords: 0, modeWords: 0, recipeWords: 0, total: 0 });
  // The optional modules, each with what it brings and costs. The rest of the card is about the whole pack.
  const modules = safe('modules', () => readModules(manifest).map((module) => {
    const parts = modulePart(module, artifacts);
    return {
      id: module.id, title: module.title, description: module.description, default: module.default,
      counts: Object.fromEntries(Object.entries(module.parts).map(([kind, names]) => [kind, names.length])),
      loadedWords: loadedWords(parts).total, capabilities: capabilitiesOf(parts).facts,
    };
  }), []);
  const profiles = safe('profiles', () => readProfiles(manifest), []);
  const hosts = safe('hosts', () => [...new Set(servers.map((server) => hostOf(server.url)).filter(Boolean))].sort(), []);
  const needs = safe('needs', () => measuredNeeds({ manifest, requires, servers }), []);
  const { declared, findings: declaredFindings, present } = safe('card.json', () => readDeclaredCard(dir), { declared: null, findings: [], present: false });
  const findings = [...declaredFindings];

  // The declared half is compared with the measured one; a declaration the measure contradicts is a warning.
  if (declared) {
    if (declared.network !== null) {
      const extra = hosts.filter((host) => !declared.network.some((allowed) => host === allowed || host.endsWith(`.${allowed}`)));
      if (extra.length) findings.push({ rule: 'card-network-mismatch', severity: 'warn', file: CARD_FILE, message: `card.json says the pack ${declared.network.length ? `contacts ${declared.network.join(', ')}` : 'contacts no host'}, but its MCP servers connect to ${extra.join(', ')}.` });
    }
    const declaredIds = new Set(declared.technologies.map(({ id }) => id));
    for (const need of needs.filter(({ kind }) => kind === 'program' || kind === 'service')) {
      if (declared.technologies.length && !declaredIds.has(need.id)) {
        findings.push({ rule: 'card-technology-missing', severity: 'info', file: CARD_FILE, message: `${need.name} is needed by ${need.from.join(', ')} but card.json does not list it among its technologies.` });
      }
    }
  } else if (!present && (needs.some(({ kind }) => kind === 'program' || kind === 'service') || hosts.length)) {
    findings.push({ rule: 'card-undeclared', severity: 'info', file: CARD_FILE, message: 'The pack needs programs or services but has no card.json to say what they are for. Add one so people know before they enable it.' });
  }

  // Needs the author declared that Cairn cannot see (an app, an account) join the measured ones.
  const known = new Set(needs.map(({ kind, id }) => `${kind}:${id}`));
  const declaredNeeds = (declared?.technologies ?? [])
    .filter((tech) => !known.has(`${tech.kind}:${tech.id}`))
    .map((tech) => ({ kind: tech.kind, id: tech.id, name: tech.name, from: ['card.json'], optional: tech.optional, why: tech.why, ...(tech.url ? { url: tech.url } : {}) }));
  const why = new Map((declared?.technologies ?? []).map((tech) => [tech.id, tech]));
  const allNeeds = [...needs.map((need) => (why.has(need.id) ? { ...need, why: why.get(need.id).why || undefined, ...(why.get(need.id).url ? { url: why.get(need.id).url } : {}) } : need)), ...declaredNeeds]
    .sort((a, b) => NEED_KINDS.indexOf(a.kind) - NEED_KINDS.indexOf(b.kind) || a.id.localeCompare(b.id));

  const card = {
    schema: CARD_SCHEMA,
    pack: { id: manifest.name ?? null, version: manifest.version ?? null, title: manifest.title ?? null, description: manifest.description ?? null, cairn: manifest.cairn ?? null },
    declared,
    measured: {
      sha256: input.sha256 ?? null,
      files: input.files ?? null,
      bytes: input.bytes ?? null,
      contributes: Object.keys(input.contributes ?? {}).sort(),
      counts: { agents: agents.length, skills: skills.length, modes: modes.length, mcp: servers.length, managedMcp: servers.filter((server) => server.managed).length, recipes: recipes.length },
      loadedWords: loaded,
      ...(modules.length ? { modules, profiles } : {}),
      hosts,
      capabilities: capabilities.facts ?? [],
      needs: allNeeds,
    },
    problems,
  };
  return { card, findings };
}

/** One line per need, for the text views: what, from where, why. */
export function describeNeed(need) {
  const range = need.range && need.range !== '*' ? ` ${need.range}` : '';
  const optional = need.optional ? ' (optional)' : '';
  const reason = need.why ? ` — ${need.why}` : '';
  return `${need.name}${range}${optional}, a ${need.kind}, needed by ${need.from.join(', ')}${reason}`;
}
