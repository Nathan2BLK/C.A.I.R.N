import {
  brainContext,
  getBrainNote,
  indexFreshnessNote,
  searchBrainDetailed,
} from '../brain/retrieval.mjs';
import {
  appendBrainNote,
  createBrainNote,
  linkBrainNotes,
  logBrainMessage,
} from '../brain/write.mjs';

const MAX_SECTION_LENGTH = 4_000;
const MAX_TEXT_LENGTH = 600;

function string(value, maximum = MAX_TEXT_LENGTH) {
  return String(value ?? '').slice(0, maximum);
}

function tool(name, description, inputSchema) {
  return { name, description, inputSchema };
}

export const brainTools = [
  tool('brain_context', 'Get a compact map of the vault: counts, topics, and recent notes.', {
    type: 'object', additionalProperties: false, properties: {},
  }),
  tool('brain_search', 'Search note metadata without returning note bodies.', {
    type: 'object',
    additionalProperties: false,
    required: ['query'],
    properties: {
      query: { type: 'string', minLength: 1 },
      type: { type: 'string' },
      limit: { type: 'integer', minimum: 1, maximum: 20, default: 5 },
    },
  }),
  tool('brain_get', 'Read one note progressively as a summary, outline, or selected section.', {
    type: 'object',
    additionalProperties: false,
    required: ['note'],
    properties: {
      note: { type: 'string', minLength: 1 },
      mode: { type: 'string', enum: ['summary', 'outline', 'section'], default: 'summary' },
      section: { type: 'string' },
    },
  }),
  tool('brain_new', 'Create a validated, deduplicated, secret-checked brain note.', {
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
      force: { type: 'boolean' },
      set: { type: 'array', items: { type: 'string' } },
    },
  }),
  tool('brain_append', 'Append secret-checked text to a section of an existing note.', {
    type: 'object',
    additionalProperties: false,
    required: ['note', 'text'],
    properties: {
      note: { type: 'string', minLength: 1 },
      section: { type: 'string', default: 'Log' },
      text: { type: 'string', minLength: 1 },
    },
  }),
  tool('brain_link', 'Link one existing note to another through validated note properties.', {
    type: 'object',
    additionalProperties: false,
    required: ['note', 'target'],
    properties: {
      note: { type: 'string', minLength: 1 },
      target: { type: 'string', minLength: 1 },
    },
  }),
  tool('brain_log', 'Append a compact, secret-checked activity log entry.', {
    type: 'object',
    additionalProperties: false,
    required: ['message'],
    properties: { message: { type: 'string', minLength: 1 } },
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
  return results.map(({ title, type, summary, path, classification, score }) => ({
    title: string(title, 120),
    type,
    summary: string(summary, 240),
    path: string(path, 240),
    classification,
    score: Number(score.toFixed(3)),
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
    return {
      ...metadata,
      section: string(result.section, 160),
      text: string(result.text, MAX_SECTION_LENGTH),
    };
  }
  return metadata;
}

export async function callBrainTool(vault, name, argumentsValue = {}) {
  const args = object(argumentsValue);
  if (name === 'brain_context') return compactContext(brainContext(vault, { mcp: true }));
  if (name === 'brain_search') {
    const query = requireString(args, 'query');
    const limit = args.limit ?? 5;
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
      throw new Error('Invalid argument: limit must be from 1 to 20');
    }
    const { results, index } = await searchBrainDetailed(vault, query, {
      type: typeof args.type === 'string' ? args.type : null,
      limit,
      mcp: true,
    });
    // The note appears only when the index changed, is stale or fell back, to keep answers small.
    const note = indexFreshnessNote(index);
    return { results: compactSearch(results), ...(note ? { index: note } : {}) };
  }
  if (name === 'brain_get') {
    const note = requireString(args, 'note');
    const mode = args.mode ?? 'summary';
    if (!['summary', 'outline', 'section'].includes(mode)) throw new Error('Invalid argument: mode');
    if (mode === 'section' && (typeof args.section !== 'string' || !args.section.trim())) {
      throw new Error('Invalid argument: section');
    }
    return compactGet(getBrainNote(vault, note, mode, args.section ?? '', { mcp: true }), mode);
  }
  if (name === 'brain_new') {
    const result = createBrainNote(vault, {
      type: requireString(args, 'type'),
      title: requireString(args, 'title'),
      summary: requireString(args, 'summary'),
      source: args.source ?? [],
      topic: args.topic ?? [],
      classification: args.classification,
      privacy: args.privacy,
      visibility: args.visibility,
      body: typeof args.body === 'string' ? args.body.slice(0, 4_000) : undefined,
      force: args.force === true,
      set: args.set ?? [],
    });
    return { created: result.rel, id: result.displayId, ...indexStatus(result.index) };
  }
  if (name === 'brain_append') {
    const result = appendBrainNote(vault, requireString(args, 'note'), {
      section: typeof args.section === 'string' ? args.section : 'Log',
      text: requireString(args, 'text').slice(0, 4_000),
    });
    return { appended: result.rel, ...indexStatus(result.index) };
  }
  if (name === 'brain_link') {
    const result = linkBrainNotes(vault, requireString(args, 'note'), requireString(args, 'target'));
    return { linked: result.rel, ...indexStatus(result.index) };
  }
  if (name === 'brain_log') {
    const result = logBrainMessage(vault, requireString(args, 'message').slice(0, 4_000));
    return { logged: true, ...indexStatus(result.index) };
  }
  throw new Error(`Unknown tool: ${name}`);
}
