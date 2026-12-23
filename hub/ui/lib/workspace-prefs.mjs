// How one person likes their Workspace: which panels show and how wide, how much of the agents' work the
// conversation shows, the look of the messages, which settings sit under the message box, what a new chat
// starts with. Pure (no DOM, no Node): the hub server keeps it in the hub settings (`workspace`), the screen
// reads it from there, so it follows the person across restarts and ports.

export const LAYOUTS = Object.freeze([
  { value: 'focus', label: 'Focus', hint: 'The conversation alone.', list: false, side: false },
  { value: 'balanced', label: 'Balanced', hint: 'Your sessions beside the conversation.', list: true, side: false },
  { value: 'cockpit', label: 'Cockpit', hint: 'Sessions, conversation, and the agents, plan, files and usage.', list: true, side: true },
]);
export const DETAILS = Object.freeze([
  { value: 'essentials', label: 'Story', hint: 'What happened, in plain words: messages, answers, and one line for the work in between.' },
  { value: 'steps', label: 'Steps', hint: 'Every step as one line; open one to see what it returned.' },
  { value: 'everything', label: 'Everything', hint: 'Every step open, with commands, outputs and thinking.' },
]);
export const CHIPS = Object.freeze([
  { value: 'tool', label: 'Tool' },
  { value: 'folder', label: 'Folder' },
  { value: 'model', label: 'Model' },
  { value: 'approvals', label: 'Approvals' },
  { value: 'agent', label: 'Agent' },
]);
export const SIDE_TABS = Object.freeze(['agents', 'plan', 'files', 'usage', 'details']);
/** How agents are pictured (lib/agent-face.mjs draws them). */
export const FACES = Object.freeze(['faces', 'initials', 'none']);
export const LIST_WIDTH = Object.freeze({ min: 220, max: 440, default: 280 });
export const SIDE_WIDTH = Object.freeze({ min: 280, max: 560, default: 340 });
/** Minutes without a message before an open session is put to sleep; 0: never by itself. */
export const SLEEP_AFTER = Object.freeze([0, 15, 30, 60]);
/** How many sessions may be open at once. */
export const OPEN_LIMITS = Object.freeze([4, 8, 12, 16]);
export const MAX_PINNED = 50;
export const MAX_RECENT_FOLDERS = 6;

export const WORKSPACE_PREFS_DEFAULT = Object.freeze({
  layout: 'balanced',
  list: true,
  side: false,
  listWidth: LIST_WIDTH.default,
  sideWidth: SIDE_WIDTH.default,
  sideTab: 'agents',
  sideTabs: SIDE_TABS,
  faces: 'faces',
  progress: true,
  detail: 'steps',
  thinking: true,
  density: 'comfortable',
  width: 'centred',
  look: 'chat',
  groupBy: 'folder',
  sendKey: 'enter',
  sleepAfter: 0,
  openLimit: 8,
  chips: Object.freeze(CHIPS.map((chip) => chip.value)),
  pinned: Object.freeze([]),
  last: Object.freeze({ tool: null, level: null, folders: Object.freeze([]), options: Object.freeze({}) }),
});

const oneOf = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);
const clamp = (value, { min, max, default: fallback }) => (Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback);
const SAFE_VALUE = /^[A-Za-z0-9][\w.:/@#+[\]-]{0,119}$/; // as core/workspace/argv-values.mjs validOptionValue
const SAFE_ID = /^[A-Za-z0-9][\w.:-]{0,79}$/;
const SESSION_ID = /^ws-[a-z0-9-]{4,40}$/;

/** A safe, complete copy of whatever was stored: unknown keys dropped, wrong values replaced by the defaults. */
export function normalizeWorkspacePrefs(raw) {
  const d = WORKSPACE_PREFS_DEFAULT;
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const layout = oneOf(value.layout, [...LAYOUTS.map((l) => l.value), 'custom'], d.layout);
  const preset = LAYOUTS.find((l) => l.value === layout);
  const chips = Array.isArray(value.chips) ? [...new Set(value.chips.filter((chip) => CHIPS.some((c) => c.value === chip)))] : [...d.chips];
  // Which side tabs show: at least one, in Cairn's order. Settings saved before this choice existed show them all.
  const picked = Array.isArray(value.sideTabs) ? SIDE_TABS.filter((tab) => value.sideTabs.includes(tab)) : [];
  const sideTabs = picked.length ? picked : [...SIDE_TABS];
  const last = value.last && typeof value.last === 'object' && !Array.isArray(value.last) ? value.last : {};
  const options = {};
  if (last.options && typeof last.options === 'object' && !Array.isArray(last.options)) {
    for (const [tool, choices] of Object.entries(last.options).slice(0, 8)) {
      if (!SAFE_ID.test(tool) || !choices || typeof choices !== 'object' || Array.isArray(choices)) continue;
      const kept = Object.entries(choices).filter(([id, v]) => SAFE_ID.test(id) && typeof v === 'string' && SAFE_VALUE.test(v)).slice(0, 8);
      if (kept.length) options[tool] = Object.fromEntries(kept);
    }
  }
  return {
    layout,
    list: typeof value.list === 'boolean' ? value.list : preset ? preset.list : d.list,
    side: typeof value.side === 'boolean' ? value.side : preset ? preset.side : d.side,
    listWidth: clamp(value.listWidth, LIST_WIDTH),
    sideWidth: clamp(value.sideWidth, SIDE_WIDTH),
    sideTab: oneOf(value.sideTab, sideTabs, sideTabs[0]),
    sideTabs,
    faces: oneOf(value.faces, FACES, d.faces),
    progress: typeof value.progress === 'boolean' ? value.progress : d.progress,
    detail: oneOf(value.detail, DETAILS.map((x) => x.value), d.detail),
    thinking: typeof value.thinking === 'boolean' ? value.thinking : d.thinking,
    density: oneOf(value.density, ['comfortable', 'compact'], d.density),
    width: oneOf(value.width, ['centred', 'wide'], d.width),
    look: oneOf(value.look, ['chat', 'trail'], d.look),
    groupBy: oneOf(value.groupBy, ['state', 'folder', 'tool'], d.groupBy),
    sendKey: oneOf(value.sendKey, ['enter', 'mod-enter'], d.sendKey),
    sleepAfter: oneOf(value.sleepAfter, SLEEP_AFTER, d.sleepAfter),
    openLimit: oneOf(value.openLimit, OPEN_LIMITS, d.openLimit),
    chips,
    pinned: Array.isArray(value.pinned) ? [...new Set(value.pinned.filter((id) => typeof id === 'string' && SESSION_ID.test(id)))].slice(0, MAX_PINNED) : [],
    last: {
      tool: typeof last.tool === 'string' && SAFE_ID.test(last.tool) ? last.tool : null,
      level: oneOf(last.level, ['ask', 'edits', 'plan', 'auto'], null),
      folders: Array.isArray(last.folders) ? [...new Set(last.folders.filter((f) => typeof f === 'string' && f.trim() && f.length <= 400))].slice(0, MAX_RECENT_FOLDERS) : [],
      options,
    },
  };
}

/** Prefs after picking a layout preset: the preset decides which panels show. */
export function withLayout(prefs, layout) {
  const preset = LAYOUTS.find((l) => l.value === layout);
  return preset ? { ...prefs, layout, list: preset.list, side: preset.side } : prefs;
}

/** Prefs after showing or hiding one panel by hand: the layout becomes the preset it now equals, or "custom". */
export function withPanel(prefs, panel, shown) {
  const next = { ...prefs, [panel]: shown };
  const preset = LAYOUTS.find((l) => l.list === next.list && l.side === next.side);
  return { ...next, layout: preset ? preset.value : 'custom' };
}

/** The next detail level (Ctrl O walks through them). */
export function nextDetail(detail) {
  const order = DETAILS.map((x) => x.value);
  return order[(order.indexOf(detail) + 1) % order.length];
}

/** What a new chat starts with after `started` ran: its tool, approvals, folder (when it had one) and choices. */
export function rememberStart(prefs, { tool = null, level = null, cwd = null, options = null } = {}) {
  const last = prefs.last ?? WORKSPACE_PREFS_DEFAULT.last;
  const folders = cwd ? [cwd, ...last.folders.filter((f) => f !== cwd)].slice(0, MAX_RECENT_FOLDERS) : [...last.folders];
  const kept = { ...last.options };
  if (tool && options && Object.keys(options).length) kept[tool] = { ...options };
  return normalizeWorkspacePrefs({ ...prefs, last: { tool: tool ?? last.tool, level: level ?? last.level, folders, options: kept } });
}
