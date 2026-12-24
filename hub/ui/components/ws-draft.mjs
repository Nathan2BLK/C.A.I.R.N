// A new chat before its first message: which tool, where (no folder by default), with which model, approvals
// and agent. Everything has a default, so the person can just write; each setting is a chip to change.
// `useDraft` holds the choices and starts the session; `DraftChips` draws the chips. Used by the Workspace
// (the first screen) and by Team › Create (the coach's chat).
import { html, useEffect, useMemo, useState } from '../vendor/preact-htm.mjs';
import { workspaceRequest } from '../lib/api.mjs';
import { carriedLevel, draftSentence, folderLabel, folderName, LEVELS, switchTargets, teamState, toolName } from '../lib/model-workspace.mjs';
import { rememberStart } from '../lib/workspace-prefs.mjs';
import { updateWorkspacePrefs } from '../lib/settings.mjs';
import { copyPathHint } from '../lib/platform.mjs';
import { Button, Segmented } from './controls.mjs';
import { Icon } from './icons.mjs';
import { Chip, Choices, ModelChip, OtherOptionChips } from './ws-controls.mjs';
import { LevelChoices } from './ws-autonomy.mjs';
import { PlaceChip } from './ws-copy.mjs';
import { canCompare, COMPARE_LEVELS, compareLevel, ComparePlaceChip, compareWords, runsToSend, RunsEditor, useCompareDraft } from './ws-compare-draft.mjs';
import { placeWord } from '../lib/model-workspace.mjs';

/** The choices to send for a tool: only options the tool offers, with a value it offers, that differ from its default. */
function choicesFor(tool, values = {}) {
  const out = {};
  for (const option of tool?.options ?? []) {
    const value = values[option.id];
    if (typeof value === 'string' && value !== option.value && option.choices.some((c) => c.value === value)) out[option.id] = value;
  }
  return out;
}

/**
 * @param {{ tools: object[], seed?: object, prefs: object, onStarted: (session) => void, fixed?: { agent?: boolean, compare?: boolean } }} input
 * `seed`: { tool, cwd, text, level, agent, model, compare }: values a caller fills in ("New chat here", a hand-off).
 * `wrap`: the words actually sent for the person's text (Team › Create adds the request to the coach).
 * `places`: where a session can work on this computer (GET /api/workspace); the shared list when absent.
 */
export function useDraft({ tools, seed = {}, prefs, onStarted, fixed = {}, wrap = (text) => text, places = null }) {
  const last = prefs.last;
  const firstTool = tools.find((t) => t.id === seed.tool) || tools.find((t) => t.id === last.tool) || tools[0];
  const [toolId, setToolId] = useState(firstTool?.id);
  const tool = tools.find((t) => t.id === toolId) || firstTool;
  const [compare, setCompare] = useState(Boolean(seed.compare) && canCompare(tools) && fixed.compare !== false);
  const comparing = useCompareDraft(tools, firstTool?.id);
  // No folder unless the caller asks for one: a chat starts at once.
  const [cwd, setCwd] = useState(seed.cwd || '');
  // In the folder itself unless the person picks a separate copy; a copy only makes sense with a folder.
  const [placeChoice, setPlace] = useState(seed.place === 'copy' ? 'copy' : 'folder');
  const [text, setText] = useState(seed.text || '');
  const [level, setLevel] = useState(carriedLevel(seed.level) || last.level || 'ask');
  const [useCairn, setUseCairn] = useState(seed.agent !== null);
  const [values, setValues] = useState(() => {
    const start = { ...last.options };
    const model = seed.model && firstTool ? (firstTool.options || []).find((o) => o.category === 'model') : null;
    if (model) start[firstTool.id] = { ...(start[firstTool.id] || {}), [model.id]: seed.model };
    return start;
  });
  const [check, setCheck] = useState({ status: 'idle', data: null, error: null });
  const [starting, setStarting] = useState(false);
  const [startErr, setStartErr] = useState(null);

  const chosen = compare ? tools.filter((t) => comparing.runs.some((run) => run.tool === t.id)) : [tool].filter(Boolean);
  const agent = !compare && useCairn && tool?.defaultAgent ? tool.defaultAgent : null;
  const options = compare ? {} : choicesFor(tool, values[tool?.id]);
  const folder = cwd.trim();
  const place = folder && !compare && placeChoice === 'copy' ? 'copy' : 'folder';
  // Without a folder there is nothing to copy: the tools answer and plan.
  const plansOnly = compare && (!folder || comparing.planOnly);
  const sent = compare ? runsToSend(comparing.runs, tools, useCairn) : [];
  const route = compare ? '/api/workspace/comparisons' : '/api/workspace/sessions';
  const body = compare
    ? { runs: sent.map(({ name, ...run }) => run), cwd: folder || null, level: plansOnly ? 'plan' : compareLevel(level) }
    : { tool: tool?.id, cwd: folder || null, level, agent, options, ...(place === 'copy' ? { place } : {}), ...(level === 'full' ? { confirm: true } : {}) };
  const key = JSON.stringify(body);

  // Check the command whenever a setting changes (not on every key of the message): debounced, local, cheap.
  useEffect(() => {
    if (!tool || (compare && comparing.runs.length < 2)) { setCheck({ status: 'idle', data: null, error: null }); return undefined; }
    let alive = true;
    setCheck((c) => ({ ...c, status: 'checking' }));
    const timer = setTimeout(async () => {
      try {
        const env = await workspaceRequest(route, { ...body, preview: true });
        if (alive) setCheck({ status: 'ok', data: env.data, error: null });
      } catch (e) {
        if (alive) setCheck({ status: 'error', data: null, error: e.message, code: e.code ?? null });
      }
    }, 400);
    return () => { alive = false; clearTimeout(timer); };
  }, [key]);

  const missing = !tool ? 'No AI tool was found on this computer.'
    : compare && comparing.runs.length < 2 ? 'Add a second tool or model to compare.'
      : check.status === 'error' ? check.error : null;
  const can = Boolean(text.trim()) && !missing && !starting;
  const start = async () => {
    if (!can) return false;
    setStarting(true); setStartErr(null);
    try {
      const env = await workspaceRequest(route, { ...body, text: wrap(text.trim()) });
      updateWorkspacePrefs((p) => rememberStart(p, { tool: compare ? chosen[0].id : tool.id, level: compare || level === 'full' ? null : level, cwd: folder || null, options: compare ? null : { ...(values[tool.id] || {}) } }));
      onStarted && onStarted(env.data.session ?? env.data.comparison);
      return true;
    } catch (e) {
      setStartErr(e.message); setStarting(false);
      return false;
    }
  };
  const modelOption = (tool?.options || []).find((o) => o.category === 'model');
  const modelValue = modelOption ? options[modelOption.id] ?? null : null;
  const warnings = check.data ? [...new Set(check.data.compare ? check.data.runs.flatMap((r) => r.warnings || []) : check.data.warnings || [])] : [];
  const folders = useMemo(() => [...new Set([seed.cwd, ...last.folders].filter(Boolean))], [seed.cwd, last.folders.join('|')]);
  return {
    tools, tool, chosen, compare, setCompare, comparing, plansOnly, canCompare: canCompare(tools), setToolId,
    cwd: folder, setCwd, place, setPlace, places, folders, text, setText, level, setLevel, useCairn, setUseCairn, agent,
    values: values[tool?.id] || {}, setValue: (id, value) => setValues((all) => ({ ...all, [tool.id]: { ...(all[tool.id] || {}), [id]: value } })),
    pick: (id, option, value) => { setToolId(id); if (option) setValues((all) => ({ ...all, [id]: { ...(all[id] || {}), [option]: value } })); },
    check, missing, can, start, starting, startErr, warnings, fixed,
    ...(compare ? compareWords({ sent, folder, plan: plansOnly }) : { sentence: draftSentence({ tools: chosen, level, agent, model: modelValue, folder, place }), use: null }),
  };
}

/**
 * Browse the computer's folders (names only, from the hub) and pick one; or type or paste a path. With `startAt`
 * (a path, or '' for the home folder) it opens browsing, without the list of choices. `verb`: what the button does with the folder ("Work in", "Add").
 */
export function FolderPicker({ draft, close, startAt = null, verb = 'Work in' }) {
  const [at, setAt] = useState(null); // null: the list of choices; a path: browsing
  const [list, setList] = useState({ status: 'idle', data: null, error: null });
  const [typed, setTyped] = useState(draft.cwd);
  const browse = async (path) => {
    setAt(path ?? '');
    setList((l) => ({ ...l, status: 'loading', error: null }));
    try {
      const env = await workspaceRequest(`/api/workspace/folders${path ? `?path=${encodeURIComponent(path)}` : ''}`);
      setList({ status: 'ready', data: env.data, error: null });
      setTyped(env.data.path);
    } catch (e) {
      setList((l) => ({ status: 'error', data: l.data, error: e.message }));
    }
  };
  const use = (path) => { draft.setCwd(path); close(); };
  useEffect(() => { if (startAt !== null) browse(startAt || null); }, []);
  if (at === null) {
    return html`<div class="ws-folder">
      <${Choices} value=${draft.cwd || ''} onPick=${use}
        options=${[{ value: '', label: 'No folder', hint: 'Just talk. The chat gets an empty folder of its own, kept by Cairn.' },
          ...draft.folders.map((f) => ({ value: f, label: folderName(f), hint: f }))]} />
      <div class="ws-folder-actions">
        <${Button} type="button" size="sm" variant="secondary" icon="search" onClick=${() => browse(draft.cwd || null)}>Browse folders…</${Button}>
      </div>
      <p class="ws-chip-note">With a project folder the agents read it, and change it when you allow it. Only folders you trust.</p>
    </div>`;
  }
  const d = list.data;
  return html`<div class="ws-folder">
    <div class="ws-folder-row">
      <label class="sr-only" for="ws-folder-input">Folder path</label>
      <input id="ws-folder-input" class="input code" value=${typed} placeholder="The folder's full path" spellcheck="false"
        onInput=${(e) => setTyped(e.currentTarget.value)} onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (typed.trim()) browse(typed.trim()); } }} />
      <${Button} type="button" size="sm" variant="ghost" onClick=${() => typed.trim() && browse(typed.trim())}>Go</${Button}>
    </div>
    <div class="ws-folder-nav">
      ${d?.parent ? html`<button type="button" class="link-btn" onClick=${() => browse(d.parent)}><${Icon} name="arrowUp" size=${12} /> Up</button>` : null}
      ${d ? html`<button type="button" class="link-btn" onClick=${() => browse(d.home)}>Home</button>` : null}
      ${(d?.roots || []).filter((r) => r !== '/').map((r) => html`<button key=${r} type="button" class="link-btn" onClick=${() => browse(r)}>${r.replace(/\\$/, '')}</button>`)}
    </div>
    ${list.status === 'error' ? html`<p class="ws-chip-note is-error">${list.error}</p>` : null}
    ${d ? html`<ul class="ws-folder-list" aria-label=${`Folders in ${d.name}`} aria-busy=${list.status === 'loading' ? 'true' : undefined}>
      ${d.folders.map((name) => html`<li key=${name}><button type="button" class="ws-folder-item" onClick=${() => browse(`${d.path.replace(/[\\/]+$/, '')}${d.path.includes('\\') ? '\\' : '/'}${name}`)}>
        <${Icon} name="chevronRight" size=${12} /><span>${name}</span></button></li>`)}
      ${!d.folders.length ? html`<li class="ws-chip-note">No folder inside.</li>` : null}
      ${d.more ? html`<li class="ws-chip-note">And ${d.more} more: type the path above.</li>` : null}
    </ul>` : html`<p class="ws-chip-note">Reading…</p>`}
    <div class="ws-folder-actions">
      <${Button} type="button" size="sm" variant="ghost" onClick=${() => (startAt === null ? setAt(null) : close())}>${startAt === null ? 'Back' : 'Close'}</${Button}>
      <${Button} type="button" size="sm" variant="primary" disabled=${!d || !d.usable} onClick=${() => use(d.path)}>${d && d.usable ? `${verb} ${d.name}` : verb === 'Work in' ? 'Work here' : `${verb} this folder`}</${Button}>
    </div>
    ${d && !d.usable ? html`<p class="ws-chip-note">${d.why}</p>` : html`<p class="ws-chip-note">${copyPathHint()}</p>`}
  </div>`;
}

/** The chips of a draft, in the order and with the visibility the person chose (prefs.chips). */
export function DraftChips({ draft, prefs, up = false }) {
  const { tool, tools, compare, chosen } = draft;
  const runCount = draft.comparing.runs.length;
  const show = (chip) => prefs.chips.includes(chip);
  const levelChoice = LEVELS.find((l) => l.value === draft.level) || LEVELS[0];
  const anyAgent = chosen.some((t) => t.defaultAgent);
  const parts = {
    tool: () => html`<${Chip} key="tool" label=${compare ? 'Tools' : 'Tool'} icon="terminal" quiet value=${compare ? `${chosen.map((t) => t.name).join(', ')}${runCount > chosen.length ? ` (${runCount})` : ''}` : tool?.name} wide up=${up}>
      ${(close) => html`
        ${draft.canCompare && draft.fixed.compare !== false ? html`<${Segmented} size="sm" label="Run on" value=${compare ? 'compare' : 'one'}
          options=${[{ value: 'one', label: 'One tool' }, { value: 'compare', label: 'Compare' }]} onChange=${(v) => draft.setCompare(v === 'compare')} />` : null}
        ${compare
          ? html`<${RunsEditor} draft=${draft} />`
          : html`<${Choices} value=${tool?.id}
              options=${tools.map((t) => ({ value: t.id, label: t.name, hint: [t.version ? `Version ${t.version}` : null, t.defaultAgent ? 'Cairn team installed' : null, t.note].filter(Boolean).join('. ') || null }))}
              onPick=${(id) => { draft.setToolId(id); close(); }} />`}`}
    </${Chip}>`,
    folder: () => html`<${Chip} key="folder" name="folder" label="Folder" icon="editor" quiet value=${draft.cwd ? folderName(draft.cwd) : 'No folder'} hint=${draft.cwd || 'No project folder: just a chat'} wide up=${up}>
      ${(close) => html`<${FolderPicker} draft=${draft} close=${close} />`}
    </${Chip}>${draft.cwd ? html`<${compare ? ComparePlaceChip : PlaceChip} draft=${draft} up=${up} />` : null}`,
    model: () => (compare ? null : html`<${ModelChip} key="model" options=${tool?.options || []} values=${draft.values} onChange=${draft.setValue} up=${up} toolName=${tool?.name}
      empty=${`${tool?.name} lists its models once a first session has started; the chip fills in then, and you can change the model while the session runs.`} />`),
    approvals: () => (draft.plansOnly
      ? html`<${Chip} key="approvals" label="Approvals" icon="shield" quiet value="Plan only" locked=${draft.cwd ? 'You chose to compare plans: nothing is edited.' : 'Pick a project folder to let each tool do the work on its own copy.'} />`
      : compare ? html`<${Chip} key="approvals" label="Approvals" icon="shield" quiet wide value=${(COMPARE_LEVELS.find((l) => l.value === compareLevel(draft.level))).label} up=${up}>
        ${(close) => html`<${Choices} value=${compareLevel(draft.level)} options=${COMPARE_LEVELS} onPick=${(v) => { draft.setLevel(v); close(); }} />
          <p class="ws-chip-note">The same for every tool, on its own copy. The questions of all of them come to one page.</p>`}
      </${Chip}>`
      : html`<${Chip} key="approvals" label="Approvals" icon="shield" quiet wide attention=${draft.level === 'full'} value=${levelChoice.label} hint=${levelChoice.hint} up=${up}>
        ${(close) => html`<${LevelChoices} value=${draft.level} onPick=${(v) => { draft.setLevel(v); close(); }} note="You can change this while the session runs." />`}
      </${Chip}>`),
    agent: () => (anyAgent && !draft.fixed.agent ? html`<${Chip} key="agent" label="Agent" icon="team" quiet value=${draft.useCairn ? 'Cairn team' : 'Tool default'} up=${up}>
      ${(close) => html`<${Choices} value=${draft.useCairn ? 'cairn' : 'tool'}
        options=${[
          { value: 'cairn', label: 'Cairn team', hint: compare ? 'The Cairn coordinator in each tool where Cairn is installed; the tool’s own agent elsewhere.' : `Starts as ${tool?.defaultAgent}, which hands work to the other Cairn roles.` },
          { value: 'tool', label: 'Tool default', hint: 'The tool’s own default agent, without Cairn’s team.' },
        ]}
        onPick=${(v) => { draft.setUseCairn(v === 'cairn'); close(); }} />`}
    </${Chip}>` : null),
  };
  return html`${prefs.chips.filter(show).map((chip) => (parts[chip] ? parts[chip]() : null))}
    ${compare || !show('model') ? null : html`<${OtherOptionChips} options=${(tool?.options || []).filter((o) => o.category !== 'mode' || !tool?.defaultAgent)} values=${draft.values} onChange=${draft.setValue} up=${up} />`}`;
}

const LOCKED_START = 'Set when the session started. Start a new chat to change it.';

const nextWords = (next) => (next ? `${next.fresh ? 'Fresh start in ' : ''}${next.label}, from your next message` : null);

/** Change tool from the conversation: the choice waits for the next message, so nothing starts by a click. */
function ToolChip({ state, tool, tools, next, onNext }) {
  const name = tool?.name || toolName(state.tool);
  const targets = switchTargets(state, tools);
  if (!targets.length) return html`<${Chip} label="Tool" icon="terminal" quiet attention=${Boolean(next)} value=${nextWords(next) || name} locked="No other AI tool was found on this computer." />`;
  if (state.status === 'working' || state.status === 'needs-you') return html`<${Chip} label="Tool" icon="terminal" quiet value=${name} locked=${`Wait for ${name} to finish, or stop it, to change tool.`} />`;
  return html`<${Chip} label="Tool" name="tool" icon="terminal" quiet attention=${Boolean(next)} value=${nextWords(next) || name} hint="Continue this conversation in another tool" wide up>
    ${(close) => html`<${Choices} value=${next && !next.fresh ? `${next.id}` : ''} onPick=${(id) => { onNext(targets.find((t) => t.id === id) || null); close(); }}
        options=${[{ value: '', label: name, hint: 'Where this conversation is now' },
          ...targets.map((t) => ({ value: t.id, label: t.label, hint: t.same ? 'A new session of the same tool, led by the Cairn coordinator' : t.team ? 'With the Cairn team' : 'With its own agent' }))]} />
      <p class="ws-chip-note">Nothing starts yet: you see what the new tool will be told before you send it. It goes to that tool's provider.</p>`}
  </${Chip}>`;
}

/** The settings of a running or ended session, as chips: approvals and the tool's own options change live. */
export function SessionChips({ state, tool, tools = [], live, prefs, onChange, next = null, onNext = () => {} }) {
  const levelChoice = LEVELS.find((l) => l.value === state.mode) || LEVELS[0];
  const show = (chip) => prefs.chips.includes(chip);
  const lockedWhy = (option) => (!live ? 'This session is not running.' : option.live ? null : option.description || LOCKED_START);
  const values = Object.fromEntries((state.options || []).map((o) => [o.id, o.value]));
  const setOption = (id, value) => { if (values[id] !== value) onChange({ option: { id, value } }, 'Changing the setting'); };
  const team = teamState(state, tool);
  const toolChip = show('tool') || next ? html`<${ToolChip} key="tool" state=${state} tool=${tool} tools=${tools} next=${next} onNext=${onNext} />` : null;
  // The model and approvals shown belong to the tool the conversation leaves: they wait for the new session.
  if (next) return toolChip;
  return html`${toolChip}
    ${show('folder') ? html`<${Chip} label="Folder" icon="editor" quiet value=${folderLabel(state)} locked=${`${state.scratch ? 'No project folder: this chat has an empty folder of its own.' : state.source || state.cwd} ${LOCKED_START}`} />` : null}
    ${show('folder') && placeWord(state) ? html`<${Chip} label="Works" icon="copy" quiet value=${placeWord(state)} locked=${`The agent works on a copy of ${state.source}; your own files stay as they are until you bring the work back. It is not a locked room. ${LOCKED_START}`} />` : null}
    ${show('model') ? html`<${ModelChip} options=${state.options || []} values=${values} onChange=${setOption} lockedWhy=${lockedWhy} up toolName=${tool?.name || toolName(state.tool)}
      empty=${state.model ? `Model: ${state.model}. ${toolName(state.tool)} offers no choice of model in this session.` : `${toolName(state.tool)} offers no choice of model in this session.`} />` : null}
    ${show('approvals') ? html`<${Chip} label="Approvals" icon="shield" quiet wide attention=${live && state.mode === 'full'} value=${levelChoice.label} hint=${levelChoice.hint} locked=${live ? null : 'This session is not running.'} up>
      ${(close) => html`<${LevelChoices} value=${state.mode} note="Applies from the next action."
        onPick=${(v) => { close(); if (v !== state.mode) onChange({ level: v, ...(v === 'full' ? { confirm: true } : {}) }, 'Changing approvals'); }} />`}
    </${Chip}>` : null}
    ${show('agent') ? html`<${Chip} label="Agent" icon="team" quiet value=${team.label} locked=${`${team.text} ${LOCKED_START}`} />` : null}
    ${show('model') ? html`<${OtherOptionChips} options=${(state.options || []).filter((o) => o.category !== 'mode' || !state.agentName)} values=${values} onChange=${setOption} lockedWhy=${lockedWhy} up />` : null}`;
}
