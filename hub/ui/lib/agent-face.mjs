// Agent faces: a small stone character for each agent, so a team reads as people at work and not as a list of
// identifiers. Pure (no DOM, no Node): which stone an agent gets, and how it looks for what it is doing.
// The same agent always gets the same stone: known roles have a fixed one, any other name is hashed.
// The drawing is components/agent-face.mjs; the person can choose initials or nothing instead (workspace prefs).

/** How the faces show. `faces`: the stone characters. `initials`: the stone with two letters. `none`: names only. */
export const FACE_STYLES = Object.freeze([
  { value: 'faces', label: 'Faces', hint: 'A stone character per agent; its eyes show what it is doing.' },
  { value: 'initials', label: 'Initials', hint: 'A stone with the agent’s initials, no face.' },
  { value: 'none', label: 'Names only', hint: 'No picture beside the agents.' },
]);

/** Stone outlines (in a 24 x 24 box, sitting on y = 21). Five silhouettes, from flat slab to tall boulder. */
export const FACE_SHAPES = Object.freeze([
  'M3 15.5c0-4.2 3.6-7 9-7s9 2.800 9 7c0 3.300-2.600 5.500-9 5.500s-9-2.200-9-5.500z',
  'M4 14c0-5.500 3.200-9.500 8.300-9.500 4.900 0 7.700 4 7.700 9.500 0 4.300-2.400 7-8 7s-8-2.700-8-7z',
  'M2.500 16c0-3.600 2.800-6.300 6.500-6.800 1.200-2 3.300-2.700 5.500-2.200 4 .900 7 4.400 7 8.500 0 3.500-3 5.500-9.500 5.500s-9.500-1.700-9.500-5z',
  'M5.500 13.500c0-5.800 2.600-10 6.500-10s6.500 4.200 6.500 10c0 4.800-2 7.500-6.500 7.500s-6.500-2.700-6.500-7.500z',
  'M3.500 14.500c0-3 1.500-5.600 4-6.900 2.200-1.100 5.600-1.500 8.300-.300 3 1.300 4.700 4 4.700 7.200 0 4.200-2.800 6.500-8.500 6.500s-8.500-2.300-8.500-6.500z',
]);

/** Colours: the four series hues of the interface, plus jade and rose kept soft. Never a status colour alone. */
export const FACE_HUES = Object.freeze(['lichen', 'tarn', 'heather', 'ochre', 'jade', 'quartz']);

/**
 * Roles with a stone of their own. The key is looked for as a whole word in the agent's short name, so
 * `cairn:planner`, `Planner` and `release-planner` all get the planner's stone. `crown`: a small pebble carried
 * on top, for the agent that leads the others.
 */
const ROLES = Object.freeze([
  { words: ['coordinator', 'lead', 'orchestrator', 'main'], role: 'coordinator', shape: 0, hue: 'lichen', crown: true },
  { words: ['planner', 'architect', 'designer'], role: 'planner', shape: 1, hue: 'tarn' },
  { words: ['developer', 'dev', 'engineer', 'coder', 'implementer'], role: 'developer', shape: 2, hue: 'heather' },
  { words: ['qa', 'tester', 'reviewer', 'review', 'validator', 'verifier'], role: 'reviewer', shape: 3, hue: 'ochre' },
  { words: ['brain', 'keeper', 'librarian', 'memory'], role: 'keeper', shape: 4, hue: 'jade' },
  { words: ['committer', 'release', 'releaser', 'git'], role: 'committer', shape: 0, hue: 'quartz' },
  { words: ['docs', 'writer', 'presenter', 'coach', 'explorer', 'researcher'], role: 'writer', shape: 1, hue: 'ochre' },
]);

/** The part of an agent name people say: `cairn:planner` -> `planner`, `Main agent` -> `Main agent`. */
export function shortAgentName(name) {
  const text = String(name ?? '').trim();
  const cut = text.includes(':') ? text.slice(text.lastIndexOf(':') + 1) : text;
  return cut.trim() || text || 'Agent';
}

/** The name as a person reads it: `cairn:brain-keeper` -> `Brain keeper`. Names with capitals are left as they are. */
export function friendlyAgentName(name) {
  const short = shortAgentName(name);
  if (/[A-Z]/.test(short)) return short;
  const words = short.replace(/[-_.]+/g, ' ').replace(/\s+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : 'Agent';
}

/** Two letters for the "initials" style: first letters of the first two words, or the first two letters. */
export function agentInitials(name) {
  const words = shortAgentName(name).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!words.length) return 'A';
  const letters = words.length > 1 ? words[0][0] + words[1][0] : words[0].slice(0, 2);
  return letters.toUpperCase();
}

/** A small stable hash of a string (FNV-1a, 32 bits): the same name gives the same stone on every computer. */
function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/**
 * The stone of one agent: `{ role, shape, hue, crown, initials, name }`. `lead`: this agent leads the session
 * (the first one), so it carries the pebble even when its name says nothing about it.
 */
export function agentFace(name, { lead = false } = {}) {
  const short = shortAgentName(name).toLowerCase();
  const words = short.split(/[^a-z0-9]+/).filter(Boolean);
  const known = ROLES.find((r) => r.words.some((w) => words.includes(w)));
  const base = known
    ? { role: known.role, shape: known.shape, hue: known.hue, crown: Boolean(known.crown) }
    : (() => { const h = hash(short); return { role: 'other', shape: h % FACE_SHAPES.length, hue: FACE_HUES[(h >>> 8) % FACE_HUES.length], crown: false }; })();
  return { ...base, crown: base.crown || Boolean(lead), initials: agentInitials(name), name: friendlyAgentName(name) };
}

/**
 * What the eyes say, from an agent's status (workspace-events.mjs) and whether the session waits for the person:
 * `working` (eyes move and blink), `asking` (looks at you), `done` (content), `failed`, `resting` (eyes closed,
 * stopped or not started), `idle` (open, still).
 */
export function faceMood(status, { asking = false } = {}) {
  if (asking) return 'asking';
  if (status === 'working') return 'working';
  if (status === 'done') return 'done';
  if (status === 'failed') return 'failed';
  if (status === 'stopped') return 'resting';
  return 'idle';
}

/** The mood in words, for the accessible name: "Planner, working". */
export const MOOD_WORD = Object.freeze({ working: 'working', asking: 'waiting for you', done: 'done', failed: 'failed', resting: 'stopped', idle: 'waiting' });

/**
 * The cairn in a session's header: one stone per part of the plan, at most `max` stones (a longer plan is scaled,
 * and never shows "all done" before it is). Returns `{ stones, placed, done, total, label }` or null without a plan.
 */
export function planCairn(plan = [], max = 6) {
  const total = Array.isArray(plan) ? plan.length : 0;
  if (!total) return null;
  const done = plan.filter((p) => p && p.status === 'completed').length;
  const stones = Math.min(max, Math.max(2, total));
  let placed = total <= max ? done : Math.floor((done / total) * stones);
  if (done > 0 && placed === 0) placed = 1;
  if (done < total && placed >= stones) placed = stones - 1;
  if (total === 1) placed = done ? stones : 0;
  const label = done === total ? `Plan done: ${total} of ${total} parts` : `Plan: ${done} of ${total} parts done`;
  return { stones, placed, done, total, label };
}

/** The stops of the detail dial: the three levels of detail, then the trace when several agents worked. */
export function dialStops(details, { trace = false } = {}) {
  const stops = details.map((d) => ({ value: d.value, label: d.label, hint: d.hint }));
  if (trace) stops.push({ value: 'trace', label: 'Trace', hint: 'Who worked when: one lane per agent, live.' });
  return stops;
}
