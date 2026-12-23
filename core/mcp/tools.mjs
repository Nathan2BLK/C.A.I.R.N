import { DATA_NOTICE, instructionSignals } from '../brain/injection.mjs';
import { redactSecrets } from '../security/secrets.mjs';
import { BRAIN_ID_PATTERN, resolveRegisteredBrain } from '../brain/brains.mjs';
import {
  brainDigest, DEFAULT_DIGEST_DAYS, fitDigest, localDay, parseSince, sinceDays,
} from '../brain/digest.mjs';
import { doubtLine, doubtsOnAnswer } from '../brain/doubts.mjs';
import { foreignProfile } from '../brain/foreign.mjs';
import { READ_ONLY_BRAIN_TOOLS } from './declarations.mjs';
import { buildContextPack, buildRoutedPack } from '../brain/pack.mjs';
import {
  brainContext,
  CROSS_BRAIN_AUDIENCE,
  getBrainNote,
  indexFreshnessNote,
  searchBrainDetailed,
} from '../brain/retrieval.mjs';
import { recordRetrieval, sourceSizes } from '../brain/retrieval-usage.mjs';
import { captureBrainNote } from '../brain/capture.mjs';
import { latestHandoff, writeHandoff } from '../brain/handoff.mjs';
import {
  appendBrainNote,
  createBrainNote,
  linkBrainNotes,
  logBrainMessage,
} from '../brain/write.mjs';
import { refuseUnknownArguments } from './arguments.mjs';

const MAX_SECTION_LENGTH = 4_000;
const MAX_TEXT_LENGTH = 600;

// Redacted before it is cut, so a secret at the cut is never sent in part.
function string(value, maximum = MAX_TEXT_LENGTH) {
  return redactSecrets(String(value ?? '')).text.slice(0, maximum);
}

/**
 * The one output boundary of the MCP tools (M6): every string of every answer goes through the shared
 * secret redaction (core/security/secrets.mjs), whatever tool built it. A secret can reach the brain
 * without the write guard (an edit in Obsidian, a foreign or pod brain, an import), and must not reach
 * the model from there.
 */
export function redactOutput(value) {
  if (typeof value === 'string') return redactSecrets(value).text;
  if (Array.isArray(value)) return value.map(redactOutput);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactOutput(item)]));
  }
  return value;
}

// The tools that only read the brain. MCP clients get `annotations.readOnlyHint` on them (MCP
// 2025-06-18 tool annotations), and the Kiro adapter lists them in the server's `autoApprove`, so a
// lookup never stops the agent on a permission prompt; every write still asks.
// The list itself lives with the MCP declarations (core/mcp/declarations.mjs), which decide what Kiro may
// auto-approve: one source for both.
export { READ_ONLY_BRAIN_TOOLS };

function tool(name, description, inputSchema) {
  return {
    name,
    description,
    inputSchema,
    annotations: READ_ONLY_BRAIN_TOOLS.includes(name)
      ? { readOnlyHint: true, openWorldHint: false }
      : { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  };
}

const STRUCTURE_WHERE = {
  type: 'object',
  description: 'Only notes whose front matter matches, for example {"status": "active", "topics": "azure"}.',
  additionalProperties: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, maxItems: 10 }] },
  maxProperties: 8,
};

export const brainTools = [
  tool('brain_context', 'Get a compact map of the vault: counts, topics, and recent notes. Use it once at the start to learn what the brain covers; it answers no question (use brain_ask for that).', {
    type: 'object',
    additionalProperties: false,
    properties: {
      brain: { type: 'string', minLength: 1, description: 'Registered brain id to read instead of the active vault (own vault when omitted). URL-backed brains are not supported.' },
    },
  }),
  tool('brain_search', 'List notes matching words or front matter filters, with titles, summaries and paths but no note bodies. Use it to find or count notes; to answer a question, brain_ask is one call instead of a search then several reads.', {
    type: 'object',
    additionalProperties: false,
    required: ['query'],
    properties: {
      query: { type: 'string', minLength: 1 },
      type: { type: 'string' },
      limit: { type: 'integer', minimum: 1, maximum: 20, default: 5 },
      where: { ...STRUCTURE_WHERE },
      links_to: { type: 'string', minLength: 1, description: 'Only notes linking to this note (by name).' },
      rel: { type: 'string', minLength: 1, description: 'Link type for links_to: the property holding the link (topics, related, ...) or mentions.' },
      also: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 300 }, maxItems: 3, description: 'Up to 3 other phrasings of the query, searched too and fused with it: write the question in the other language of the notes (French or English), or with the words a note would use.' },
      brain: { type: 'string', minLength: 1, description: 'Registered brain id to search instead of the active vault (own vault when omitted). URL-backed brains are not supported.' },
    },
  }),
  tool('brain_ask', 'Answer a question from the brain in one call: the best notes, ranked, with the passages that match, inside a token budget, plus a confidence band (high, medium, low, none). Prefer it to brain_search followed by several brain_get. Use the words and language the notes are likely written in; give the question in their other language in also.', {
    type: 'object',
    additionalProperties: false,
    required: ['query'],
    properties: {
      query: { type: 'string', minLength: 1 },
      budget: { type: 'integer', minimum: 200, maximum: 4000, default: 2000, description: 'Largest answer, in estimated tokens.' },
      limit: { type: 'integer', minimum: 1, maximum: 10, default: 6 },
      type: { type: 'string' },
      where: { ...STRUCTURE_WHERE },
      links_to: { type: 'string', minLength: 1, description: 'Only notes linking to this note (by name).' },
      rel: { type: 'string', minLength: 1, description: 'Link type for links_to: the property holding the link (topics, related, ...) or mentions.' },
      also: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 300 }, maxItems: 3, description: 'Up to 3 other phrasings of the query, searched too and fused with it: write the question in the other language of the notes (French or English), or with the words a note would use.' },
      brain: { type: 'string', minLength: 1, description: 'Registered brain id to read instead of the active vault (own vault when omitted). URL-backed brains are not supported.' },
      route: { type: 'boolean', description: 'Let Cairn choose among all registered brains from their cards (no model involved) and answer from the best ones in one budget. The answer lists the brains read, those needing the user\'s confirmation and those offline.' },
      require: { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: 10, description: 'Brain ids this task cannot do without. If one cannot be read, the call fails and says which, instead of answering without it.' },
    },
  }),
  tool('brain_get', 'Read one note progressively as a summary, outline, or selected section. Use it after brain_ask or brain_search when you need more of one note; start with outline, then read only the section you need rather than the whole note.', {
    type: 'object',
    additionalProperties: false,
    required: ['note'],
    properties: {
      note: { type: 'string', minLength: 1 },
      mode: { type: 'string', enum: ['summary', 'outline', 'section'], default: 'summary' },
      section: { type: 'string' },
      brain: { type: 'string', minLength: 1, description: 'Registered brain id to read instead of the active vault (own vault when omitted). URL-backed brains are not supported.' },
    },
  }),
  tool('brain_digest', 'Catch up on what changed in the brain: notes created and updated since a date (decisions, gotchas, releases and procedures first), state changes (superseded, archived...), titles, summaries and paths only, inside a token budget. The answer says what was cut and what was not shown. Use it when returning after a break, not to answer a question.', {
    type: 'object',
    additionalProperties: false,
    properties: {
      days: { type: 'integer', minimum: 1, maximum: 365, default: DEFAULT_DIGEST_DAYS, description: 'Window in days, today included.' },
      since: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'First day of the window (YYYY-MM-DD), instead of days.' },
      budget: { type: 'integer', minimum: 200, maximum: 4000, default: 1500, description: 'Largest answer, in estimated tokens.' },
      brain: { type: 'string', minLength: 1, description: 'Registered brain id to read instead of the active vault (own vault when omitted). URL-backed brains are not supported.' },
    },
  }),
  tool('brain_new', 'Create a validated, deduplicated, secret-checked brain note. Use it for a new, verified fact that no note holds yet; to add to an existing note, use brain_append. Fails on a possible duplicate (the answer names it) or when the note already exists.', {
    type: 'object',
    additionalProperties: false,
    required: ['type', 'title', 'summary'],
    properties: {
      type: { type: 'string' },
      title: { type: 'string', minLength: 1 },
      summary: { type: 'string' },
      source: { type: 'array', items: { type: 'string' } },
      topic: { type: 'array', items: { type: 'string' } },
      classification: { type: 'string', enum: ['public', 'internal', 'confidential', 'restricted'] },
      privacy: { type: 'string', enum: ['green', 'orange', 'red'] },
      visibility: { type: 'string', enum: ['personal', 'team', 'department'] },
      body: { type: 'string' },
      force: { type: 'boolean', description: 'Create the note even when a similar one exists. Never replaces an existing note.' },
      set: { type: 'array', items: { type: 'string' } },
      brain: { type: 'string', minLength: 1, description: 'Registered brain id to write to instead of the active vault; requires access: write. URL-backed brains are not supported.' },
    },
  }),
  tool('brain_capture', 'Capture a quick thought into the brain\'s Inbox in one call: the title is the first line, the summary the text, and a type is set only from an explicit prefix ("Decision:", "Gotcha:", "TODO" ...; the answer names the rule). With type, the note is filed in that type\'s folder and validated like brain_new. Secret-checked. Use brain_new when you already have a typed, sourced note.', {
    type: 'object',
    additionalProperties: false,
    required: ['text'],
    properties: {
      text: { type: 'string', minLength: 1, maxLength: 4000 },
      title: { type: 'string', minLength: 1 },
      type: { type: 'string', description: 'File the note as this type, in its folder (needs a 40 to 200 character summary, and a source for knowledge types).' },
      summary: { type: 'string' },
      source: { type: 'array', items: { type: 'string' } },
      brain: { type: 'string', minLength: 1, description: 'Registered brain id to write to instead of the active vault; requires access: write. URL-backed brains are not supported.' },
    },
  }),
  tool('brain_append', 'Append secret-checked text to a section of an existing note (Log by default; the section is created when missing). Use it to add to a note, not to create one. It does not edit or remove text already there.', {
    type: 'object',
    additionalProperties: false,
    required: ['note', 'text'],
    properties: {
      note: { type: 'string', minLength: 1 },
      section: { type: 'string', default: 'Log' },
      text: { type: 'string', minLength: 1 },
      brain: { type: 'string', minLength: 1, description: 'Registered brain id to write to instead of the active vault; requires access: write. URL-backed brains are not supported.' },
    },
  }),
  tool('brain_link', 'Link one existing note to another through validated note properties. Use it when two notes are related and neither links the other yet; both notes must already exist.', {
    type: 'object',
    additionalProperties: false,
    required: ['note', 'target'],
    properties: {
      note: { type: 'string', minLength: 1 },
      target: { type: 'string', minLength: 1 },
      brain: { type: 'string', minLength: 1, description: 'Registered brain id to write to instead of the active vault; requires access: write. URL-backed brains are not supported.' },
    },
  }),
  tool('brain_log', 'Append a compact, secret-checked activity log entry to log.md and today\'s journal. Use it to record work done, one line per entry; knowledge that should be found later goes in a note (brain_new), not in the log.', {
    type: 'object',
    additionalProperties: false,
    required: ['message'],
    properties: {
      message: { type: 'string', minLength: 1 },
      brain: { type: 'string', minLength: 1, description: 'Registered brain id to write to instead of the active vault; requires access: write. URL-backed brains are not supported.' },
    },
  }),
  tool('brain_handoff_write', 'Write a session handoff note to the own brain\'s Journal at the end of a session: what was done, the open next steps, files and branches touched; the machine name and date are added. Secret-checked; closes the previous open handoff. Use it when you stop work that another machine or session will pick up.', {
    type: 'object',
    additionalProperties: false,
    properties: {
      done: { type: 'string', maxLength: 8000, description: 'What the session did, in a few lines.' },
      next: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 300 }, maxItems: 30, description: 'Open next steps, one per item.' },
      files: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 300 }, maxItems: 30 },
      branches: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 300 }, maxItems: 30 },
      title: { type: 'string', minLength: 1, maxLength: 100 },
    },
  }),
  tool('brain_handoff_latest', 'Get the most recent open session handoff of the own brain (possibly written on another machine): what was done, open next steps, files, branches, machine and time. Use at session start.', {
    type: 'object',
    additionalProperties: false,
    properties: {},
  }),
];

function object(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Tool arguments must be an object.');
  }
  return value;
}

function requireString(args, key) {
  if (typeof args[key] !== 'string' || !args[key].trim()) {
    throw new Error(`Invalid argument: ${key}`);
  }
  return args[key];
}

function compactContext(result) {
  return {
    counts: result.counts,
    topTopics: result.topTopics.slice(0, 8).map(({ topic, count }) => ({ topic: string(topic, 120), count })),
    recent: result.recent.slice(0, 8).map(({ title, path, updated }) => ({
      title: string(title, 120), path: string(path, 240), updated,
    })),
  };
}

function compactSearch(results) {
  return results.map(({ title, type, summary, path, classification, score, status }) => ({
    title: string(title, 120),
    type,
    summary: string(summary, 240),
    path: string(path, 240),
    classification,
    score: Number(score.toFixed(3)),
    ...(status ? { status } : {}),
  }));
}

// Writes say whether the search index followed; a failure is reported, never hidden.
function indexStatus(index) {
  if (!index || index.status === 'none') return {};
  if (index.status === 'failed') return { index: `not updated: ${string(index.reason, 200)}; the next search refreshes it` };
  return { index: index.status };
}

function compactGet(result, mode) {
  const metadata = {
    title: string(result.title, 120),
    type: result.type,
    summary: string(result.summary, 240),
    path: string(result.path, 240),
    classification: result.classification,
    ...(result.notice ? {
      status: result.status,
      ...(result.supersededBy ? { supersededBy: string(result.supersededBy, 240) } : {}),
      notice: string(result.notice, 400),
    } : {}),
  };
  if (mode === 'outline') {
    return {
      ...metadata,
      outline: result.outline.slice(0, 60).map(({ depth, title, line }) => ({
        depth, title: string(title, 160), line,
      })),
    };
  }
  if (mode === 'section') {
    const text = string(result.text, MAX_SECTION_LENGTH);
    const flags = instructionSignals(text);
    return {
      ...metadata,
      section: string(result.section, 160),
      text,
      ...(flags.length ? { flags } : {}),
      dataNotice: DATA_NOTICE,
    };
  }
  return metadata;
}

function optionalString(args, key) {
  if (args[key] === undefined || args[key] === null) return null;
  if (typeof args[key] !== 'string' || !args[key].trim()) throw new Error(`Invalid argument: ${key}`);
  return args[key];
}

// Resolves an optional `brain` argument to a vault root for a read tool. Reads of another brain always
// bypass its cached index (no `_brain/cache` is created for someone else's brain) and apply a classification
// ceiling: only notes labelled public or internal cross the boundary, same as a share proposal's gate.
function readTarget(vault, args) {
  const brainId = optionalString(args, 'brain');
  if (!brainId) return { root: vault, audience: null, crossBrain: false, brainId: null, foreign: null };
  const brain = resolveRegisteredBrain(vault, brainId);
  // A foreign brain (not Cairn-native) is read with best-effort parsing and its declared defaults.
  return {
    root: brain.path, audience: CROSS_BRAIN_AUDIENCE, crossBrain: true, brainId: brain.id, foreign: foreignProfile(brain),
  };
}

// Resolves an optional `brain` argument to a vault root for a write tool: the brain must be registered
// with `access: write`, or the write is refused (a read-only brain, e.g. a team-published one, cannot be
// written to through any tool).
function writeTarget(vault, args) {
  const brainId = optionalString(args, 'brain');
  if (!brainId) return vault;
  return resolveRegisteredBrain(vault, brainId, { write: true }).path;
}

// Structure arguments shared by brain_search and brain_ask, validated before they reach the index.
function structureArguments(args) {
  const where = {};
  if (args.where !== undefined) {
    const value = args.where;
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 8) {
      throw new Error('Invalid argument: where');
    }
    for (const [key, item] of Object.entries(value)) {
      const list = Array.isArray(item) ? item : [item];
      if (!/^[A-Za-z_][\w-]*$/.test(key) || !list.length || list.length > 10
        || list.some((entry) => typeof entry !== 'string' || !entry.trim())) throw new Error('Invalid argument: where');
      where[key] = list.map((entry) => entry.slice(0, 200));
    }
  }
  const linksTo = optionalString(args, 'links_to');
  const rel = optionalString(args, 'rel');
  if (rel && !linksTo) throw new Error('Invalid argument: rel needs links_to');
  return { where, ...(linksTo ? { linksTo: linksTo.slice(0, 200) } : {}), ...(rel ? { rel: rel.slice(0, 80) } : {}) };
}

// Other phrasings of a query (brain_search, brain_ask): validated here, fused by the retrieval ladder.
function alsoArgument(args) {
  if (args.also === undefined) return {};
  const value = args.also;
  if (!Array.isArray(value) || value.length > 3 || value.some((item) => typeof item !== 'string' || !item.trim() || item.length > 300)) {
    throw new Error('Invalid argument: also takes at most 3 phrasings of up to 300 characters');
  }
  return { also: value };
}

function ladderNote(ladder) {
  const problems = (ladder.providerProblems ?? []).map(({ id, reason }) => `index provider ${string(id, 60)} not used: ${string(reason, 120)}`);
  return problems.length ? { skipped: problems } : {};
}

export async function callBrainTool(vault, name, argumentsValue = {}) {
  return redactOutput(await runBrainTool(vault, name, argumentsValue));
}

async function runBrainTool(vault, name, argumentsValue = {}) {
  const args = object(argumentsValue);
  const announced = brainTools.find((candidate) => candidate.name === name);
  if (announced) refuseUnknownArguments(name, args, Object.keys(announced.inputSchema.properties ?? {}));
  if (name === 'brain_context') {
    const { root, audience, foreign } = readTarget(vault, args);
    return compactContext(brainContext(root, { mcp: true, audience, foreign }));
  }
  if (name === 'brain_search') {
    const query = requireString(args, 'query');
    const limit = args.limit ?? 5;
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
      throw new Error('Invalid argument: limit must be from 1 to 20');
    }
    const { root, audience, crossBrain, brainId, foreign } = readTarget(vault, args);
    const { results, index, confidence, ladder } = await searchBrainDetailed(root, query, {
      type: typeof args.type === 'string' ? args.type : null,
      limit,
      mcp: true,
      audience,
      readOnly: crossBrain,
      foreign,
      ...structureArguments(args),
      ...alsoArgument(args),
    });
    // The note appears only when the index changed, is stale or fell back, to keep answers small.
    const note = indexFreshnessNote(index);
    const compacted = compactSearch(results);
    if (brainId) for (const result of compacted) result.brain = brainId;
    const answer = { results: compacted, ...(note ? { index: note } : {}), ...ladderNote(ladder) };
    recordRetrieval({
      op: 'search', surface: 'mcp', brain: brainId ?? 'own', answer, results: compacted.length,
      confidence: confidence.band, strategy: ladder.strategy, ms: index.ms, sources: sourceSizes(results, () => root),
    });
    return answer;
  }
  if (name === 'brain_ask') {
    const query = requireString(args, 'query');
    const limit = args.limit ?? 6;
    if (!Number.isInteger(limit) || limit < 1 || limit > 10) throw new Error('Invalid argument: limit must be from 1 to 10');
    const budget = args.budget ?? undefined;
    if (budget !== undefined && (!Number.isInteger(budget) || budget < 200 || budget > 4000)) {
      throw new Error('Invalid argument: budget must be from 200 to 4000');
    }
    const required = args.require ?? [];
    if (!Array.isArray(required) || required.length > 10 || required.some((id) => typeof id !== 'string' || !BRAIN_ID_PATTERN.test(id))) {
      throw new Error('Invalid argument: require');
    }
    if (args.route !== undefined && typeof args.route !== 'boolean') throw new Error('Invalid argument: route');
    if (args.route || required.length) {
      if (optionalString(args, 'brain')) throw new Error('Invalid argument: use brain, or route/require, not both');
      // A brain that cannot be read stops the call (BrainUnavailableError): its message names brain ids
      // and what to do, never a path.
      const { pack, read, route } = await buildRoutedPack(vault, query.slice(0, 1_000), {
        budget, limit, type: typeof args.type === 'string' ? args.type : null, mcp: true, require: required, ...structureArguments(args), ...alsoArgument(args),
      });
      recordRetrieval({
        op: 'ask', surface: 'mcp', brain: pack.brains.join('+') || 'none', answer: pack.tokens, results: pack.results.length,
        confidence: pack.confidence, strategy: read.map(({ strategy }) => strategy).join('+'),
        sources: sourceSizes(pack.results, (result) => route.brains[result.brain]?.path),
      });
      return pack;
    }
    const { root, audience, crossBrain, brainId, foreign } = readTarget(vault, args);
    const { pack, index, ladder } = await buildContextPack(root, query.slice(0, 1_000), {
      budget,
      limit,
      type: typeof args.type === 'string' ? args.type : null,
      mcp: true,
      audience,
      readOnly: crossBrain,
      foreign,
      ...structureArguments(args),
      ...alsoArgument(args),
    });
    const note = indexFreshnessNote(index);
    const answer = { ...pack, ...(brainId ? { brain: brainId } : {}), ...(note ? { index: note } : {}), ...ladderNote(ladder) };
    recordRetrieval({
      op: 'ask', surface: 'mcp', brain: brainId ?? 'own', answer: pack.tokens, results: pack.results.length,
      confidence: pack.confidence, strategy: ladder.strategy, ms: index.ms, sources: sourceSizes(pack.results, () => root),
    });
    return answer;
  }
  if (name === 'brain_get') {
    const note = requireString(args, 'note');
    const mode = args.mode ?? 'summary';
    if (!['summary', 'outline', 'section'].includes(mode)) throw new Error('Invalid argument: mode');
    if (mode === 'section' && (typeof args.section !== 'string' || !args.section.trim())) {
      throw new Error('Invalid argument: section');
    }
    const { root, audience, brainId, foreign } = readTarget(vault, args);
    const compacted = compactGet(getBrainNote(root, note, mode, args.section ?? '', { mcp: true, audience, foreign }), mode);
    if (compacted.text && !foreign) {
      const doubt = doubtsOnAnswer(root, new Map([[compacted.path, compacted.text]]), { mcp: true, audience }).get(compacted.path);
      if (doubt) compacted.doubt = doubtLine(doubt);
    }
    return brainId ? { ...compacted, brain: brainId } : compacted;
  }
  if (name === 'brain_digest') {
    const days = args.days ?? DEFAULT_DIGEST_DAYS;
    if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error('Invalid argument: days must be from 1 to 365');
    const budget = args.budget ?? 1_500;
    if (!Number.isInteger(budget) || budget < 200 || budget > 4000) throw new Error('Invalid argument: budget must be from 200 to 4000');
    if (args.since !== undefined && args.days !== undefined) throw new Error('Invalid argument: use since or days, not both');
    const since = args.since !== undefined ? parseSince(typeof args.since === 'string' ? args.since : '') : sinceDays(days);
    const until = localDay();
    if (since > until) throw new Error('Invalid argument: since is in the future');
    const { root, audience, brainId, foreign } = readTarget(vault, args);
    const digest = brainDigest(root, { since, until, mcp: true, audience, foreign, brain: brainId ?? 'own' });
    for (const entry of digest.groups.flatMap((group) => [...group.created, ...group.updated])) {
      entry.title = string(entry.title, 120);
      entry.summary = string(entry.summary, 240);
      entry.path = string(entry.path, 240);
    }
    return fitDigest(digest, budget);
  }
  if (name === 'brain_new') {
    const result = createBrainNote(writeTarget(vault, args), {
      type: requireString(args, 'type'),
      title: requireString(args, 'title'),
      summary: requireString(args, 'summary'),
      source: args.source ?? [],
      topic: args.topic ?? [],
      classification: args.classification,
      privacy: args.privacy,
      visibility: args.visibility,
      body: typeof args.body === 'string' ? args.body.slice(0, 4_000) : undefined,
      // Over MCP, force only passes the duplicate check: an existing note (a private one included) is never
      // replaced, so the tool keeps destructiveHint: false.
      force: args.force === true,
      overwrite: false,
      set: args.set ?? [],
    });
    return { created: result.rel, id: result.displayId, ...indexStatus(result.index) };
  }
  if (name === 'brain_capture') {
    const text = requireString(args, 'text');
    if (text.length > 4_000) throw new Error('Invalid argument: text is longer than 4000 characters');
    if (args.source !== undefined && (!Array.isArray(args.source) || args.source.some((item) => typeof item !== 'string'))) {
      throw new Error('Invalid argument: source');
    }
    const result = captureBrainNote(writeTarget(vault, args), {
      text,
      title: optionalString(args, 'title') ?? undefined,
      type: optionalString(args, 'type') ?? undefined,
      summary: optionalString(args, 'summary') ?? undefined,
      source: args.source ?? [],
    });
    return {
      captured: result.path, id: result.id, type: result.type, rule: result.rule.label, inbox: result.inbox,
      ...(result.relaxed.length ? { relaxed: result.relaxed } : {}), ...indexStatus(result.index),
    };
  }
  if (name === 'brain_append') {
    const result = appendBrainNote(writeTarget(vault, args), requireString(args, 'note'), {
      section: typeof args.section === 'string' ? args.section : 'Log',
      text: requireString(args, 'text').slice(0, 4_000),
    });
    return { appended: result.rel, ...indexStatus(result.index) };
  }
  if (name === 'brain_link') {
    const result = linkBrainNotes(writeTarget(vault, args), requireString(args, 'note'), requireString(args, 'target'));
    return { linked: result.rel, ...indexStatus(result.index) };
  }
  if (name === 'brain_log') {
    const result = logBrainMessage(writeTarget(vault, args), requireString(args, 'message').slice(0, 4_000));
    return { logged: true, ...indexStatus(result.index) };
  }
  // Handoffs are personal session state: always the vault the server was started on, never another brain.
  if (name === 'brain_handoff_write') {
    const strings = (key) => {
      if (args[key] === undefined) return [];
      if (!Array.isArray(args[key]) || args[key].length > 30 || args[key].some((item) => typeof item !== 'string' || !item.trim())) {
        throw new Error(`Invalid argument: ${key}`);
      }
      return args[key].map((item) => item.slice(0, 300));
    };
    if (args.done !== undefined && typeof args.done !== 'string') throw new Error('Invalid argument: done');
    const result = writeHandoff(vault, {
      text: string(args.done, 8_000),
      next: strings('next'),
      files: strings('files'),
      branches: strings('branches'),
      title: optionalString(args, 'title') ?? undefined,
    });
    return { written: result.path, id: result.displayId, machine: result.machine, date: result.date, closed: result.closes, ...indexStatus(result.index) };
  }
  if (name === 'brain_handoff_latest') {
    const { handoff, open, hidden } = latestHandoff(vault, { mcp: true });
    if (!handoff) return { handoff: null, ...(hidden ? { hidden: hidden.count } : {}) };
    const done = string(handoff.done, MAX_SECTION_LENGTH);
    const flags = instructionSignals([done, ...handoff.next.map(({ step }) => step)].join('\n'));
    return {
      handoff: {
        title: string(handoff.title, 120),
        path: string(handoff.path, 240),
        machine: string(handoff.machine, 60),
        at: handoff.at,
        done,
        next: handoff.next.slice(0, 30).map(({ step, done }) => ({ step: string(step, 300), done })),
        files: handoff.files.slice(0, 30).map((file) => string(file, 300)),
        branches: handoff.branches.slice(0, 30).map((branch) => string(branch, 300)),
      },
      open,
      ...(flags.length ? { flags } : {}),
      dataNotice: DATA_NOTICE,
    };
  }
  throw new Error(`Unknown tool: ${name}`);
}
