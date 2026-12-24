// Workspace: talk to the agents of the AI tools on this computer, each driven through the tool's own CLI
// (docs/workspace/DESIGN.md). Optional: nothing runs until you send a message.
// It opens on a message box: write and send, with no folder to choose first. The tool, the folder, the model,
// approvals and the agent are chips under the text, each with a default. The tool chip of a session carries the
// conversation on in another tool, from the next message. A session is a conversation: your
// messages, the answers, and the agents' work in between at the level of detail you choose (Essentials, Steps,
// Everything). Panels (your sessions on the left; agents, plan, files, usage on the right) show, hide and
// resize; "Customize" keeps how you like it (lib/workspace-prefs.mjs, stored in the hub settings).
import { html, useEffect, useLayoutEffect, useRef, useState } from '../vendor/preact-htm.mjs';
import { compareModel, filterSessions, folderLabel, groupSessionsBy, handoverFailed, sessionName, STARTERS, stateMeta, switchTargets, teamState, toolName, workLog, workTraceDetail } from '../lib/model-workspace.mjs';
import { DETAILS, LIST_WIDTH, nextDetail, SIDE_WIDTH, withPanel } from '../lib/workspace-prefs.mjs';
import { settings, updateWorkspacePrefs, workspacePrefs } from '../lib/settings.mjs';
import { relTime } from '../lib/format.mjs';
import { IS_MAC } from '../lib/shortcuts.mjs';
import { workspaceRequest } from '../lib/api.mjs';
import { controlBoardHref, shellMode, workspaceWindowHref } from '../lib/shell-mode.mjs';
import { keepUnsent, putBack, readUnsent } from '../lib/unsent.mjs';
import { useNow, useStore } from '../lib/hooks.mjs';
import { PageHeader, Notice, SampleNotice } from '../components/page.mjs';
import { Button, IconButton, Segmented } from '../components/controls.mjs';
import { Badge } from '../components/badge.mjs';
import { EmptyState, ErrorState, Skeleton } from '../components/states.mjs';
import { Icon, Stones, Waymark } from '../components/icons.mjs';
import { WorkLog, WorkTrace } from '../components/work-trace.mjs';
import { useSession, useSessionActions, useWorkspace } from '../components/ws-live.mjs';
import { Chip, Choices, ModelChip, OtherOptionChips } from '../components/ws-controls.mjs';
import { Conversation, MessageBox, PlanLine } from '../components/ws-conversation.mjs';
import { ProofMark } from '../components/ws-proof.mjs';
import { SignInNotice } from '../components/ws-signin.mjs';
import { TrustBanner } from '../components/ws-autonomy.mjs';
import { SidePanel } from '../components/ws-side.mjs';
import { ContextGauge, ContextNotice } from '../components/ws-context.mjs';
import { ModelAdvice } from '../components/ws-model-advice.mjs';
import { ThisComputer } from '../components/ws-machine.mjs';
import { Customize } from '../components/ws-customize.mjs';
import { DraftChips, SessionChips, useDraft } from '../components/ws-draft.mjs';
import { CopyBar } from '../components/ws-copy.mjs';
import { CopyReview } from '../components/ws-review.mjs';
import { AgentFace, DetailDial, PlanCairn } from '../components/agent-face.mjs';
import { dialStops } from '../lib/agent-face.mjs';
import { repairRounds } from '../lib/rounds.mjs';
import { workspaceView } from '../lib/model-ws-projects.mjs';
import { Overview, ProjectMark } from '../components/ws-overview.mjs';
import { AddProject, CreationsView, ProjectView } from '../components/ws-project.mjs';
import { CompareNotes, ComparisonsView, CompareView } from '../components/ws-compare.mjs';

function goSession(id) {
  const next = `#/workspace${id ? `/${encodeURIComponent(id)}` : ''}`;
  if (location.hash !== next) location.hash = next;
}

/** Drag the edge between two panels; arrow keys move it too. `side`: which panel the handle resizes. */
function Resizer({ panel, value, limits, onLive, onDone, label }) {
  const drag = useRef(null);
  const sign = panel === 'list' ? 1 : -1;
  const clamp = (n) => Math.min(limits.max, Math.max(limits.min, Math.round(n)));
  const onDown = (e) => {
    e.preventDefault();
    drag.current = { x: e.clientX, start: value, last: value };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onMove = (e) => {
    if (!drag.current) return;
    drag.current.last = clamp(drag.current.start + sign * (e.clientX - drag.current.x));
    onLive(drag.current.last);
  };
  const onUp = () => { if (drag.current) { onDone(drag.current.last); drag.current = null; } };
  const onKey = (e) => {
    const step = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0;
    if (!step) return;
    e.preventDefault();
    const next = clamp(value + sign * step);
    onLive(next); onDone(next);
  };
  return html`<div class=${`ws-resize ws-resize-${panel}`} role="separator" aria-orientation="vertical" tabIndex="0" aria-label=${label}
    aria-valuenow=${value} aria-valuemin=${limits.min} aria-valuemax=${limits.max}
    onPointerDown=${onDown} onPointerMove=${onMove} onPointerUp=${onUp} onPointerCancel=${onUp} onKeyDown=${onKey}
    onDblClick=${() => { onLive(limits.default); onDone(limits.default); }}></div>`;
}

// In the desktop app the control board does not draw the Workspace inside itself (an interface in an
// interface): it offers to open it in a window of its own. "Use it here" keeps the old way for the visit.
const INLINE_KEY = 'cairn.workspace.inline';
function readInline() { try { return sessionStorage.getItem(INLINE_KEY) === '1'; } catch { return false; } }
function keepInline() { try { sessionStorage.setItem(INLINE_KEY, '1'); } catch { /* the choice lasts for this page only */ } }

/** What the control board shows for the Workspace inside the app: one button that opens the window. */
function WindowLauncher({ route, onInline }) {
  const id = route?.params?.id || null;
  const target = workspaceWindowHref(route?.raw, { inApp: true });
  const what = id === 'new' ? 'Open your message in the Workspace' : id ? 'Open this session in the Workspace' : 'Open the Workspace';
  return html`<div class="page ws-launch">
    <${PageHeader} title="Workspace" lede="Talk to the agents of your AI tools in a window of its own, with the whole screen. Your sessions stay where they are." />
    <section class="ws-launch-card" aria-label="Open the Workspace">
      <${Stones} placed=${3} size=${56} settle=${false} />
      <p class="ws-launch-text">${id === 'new' ? 'Your message waits there, ready to send.' : id ? 'The session opens in its own window.' : 'It opens on a message box: write and send, no folder to pick first.'}</p>
      <a class="btn btn-primary btn-md ws-launch-open" href=${target} target="_blank" rel="noopener"><${Icon} name="terminal" size=${16} /><span>${what}</span></a>
      <button type="button" class="link-btn" onClick=${onInline}>Use it here instead</button>
    </section>
  </div>`;
}

export function WorkspaceScreen({ route, standalone = false, theme, onTheme }) {
  const [inline, setInline] = useState(readInline);
  if (!standalone && shellMode().inApp && !inline) return html`<${WindowLauncher} route=${route} onInline=${() => { keepInline(); setInline(true); }} />`;
  return html`<${WorkspaceSurface} route=${route} standalone=${standalone} theme=${theme} onTheme=${onTheme} />`;
}

function WorkspaceSurface({ route, standalone, theme, onTheme }) {
  const ws = useWorkspace();
  const prefs = useStore(settings, workspacePrefs);
  // "#/workspace/new?text=..." (Team › Create, a hand-off) opens the first screen with that message.
  const askedText = route?.params?.id === 'new' && typeof route?.query?.text === 'string' ? route.query.text.slice(0, 4000) : '';
  const [seed, setSeed] = useState(() => (askedText ? { text: askedText, key: 1 } : { key: 0 }));
  useEffect(() => { if (askedText && askedText !== seed.text) setSeed({ text: askedText, key: Date.now() }); }, [askedText]);
  const param = route?.params?.id || null;
  // A session, or one of the wide views: all sessions, all creations, one project.
  const at = workspaceView(param);
  const current = at.session ?? null;
  const wide = ['all', 'creations', 'project', 'comparisons', 'comparison'].includes(at.view);
  const [adding, setAdding] = useState(false);
  useEffect(() => { document.title = standalone ? 'Cairn Workspace' : 'Workspace · Cairn Hub'; }, [standalone]);
  const tools = ws.data?.tools ?? [];
  const found = tools.filter((t) => t.found);
  const sessions = ws.data?.sessions ?? [];
  const projects = ws.data?.projects ?? [];
  // Every "new chat" (button, list, "New chat here", a starter) opens the first screen, seeded.
  const openNew = (values = {}) => { setSeed({ ...values, key: Date.now() }); goSession('new'); };
  const setPrefs = (change) => updateWorkspacePrefs(change);

  // Panel widths: set on the grid as CSS variables (the page allows no style attribute), saved when the drag ends.
  const grid = useRef(null);
  const applyWidth = (name, px) => grid.current?.style.setProperty(name, `${px}px`);
  useEffect(() => { applyWidth('--ws-list-w', prefs.listWidth); applyWidth('--ws-side-w', prefs.sideWidth); }, [prefs.listWidth, prefs.sideWidth, ws.status, current]);

  // Alt ↑ / Alt ↓: the previous / next session of the list, in the window and the board alike.
  useEffect(() => {
    const onKey = (e) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      // Alt ↓ opens a drop-down list; on a Mac, Option + arrow moves the caret in a text.
      if (e.target?.closest?.(IS_MAC ? 'select, input, textarea' : 'select')) return;
      const ids = groupSessionsBy(sessions, prefs.groupBy, prefs.pinned, projects).flatMap((group) => group.rows.map((x) => x.id));
      if (!ids.length) return;
      const at = ids.indexOf(current);
      const next = e.key === 'ArrowDown' ? ids[Math.min(ids.length - 1, at + 1)] : ids[at <= 0 ? 0 : at - 1];
      if (next && next !== current) { e.preventDefault(); goSession(next); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sessions, current, prefs.groupBy, prefs.pinned, projects]);

  // Ctrl O: more or less detail. Ctrl B: your sessions. Ctrl . : the side panel. Ctrl N (window): new chat.
  useEffect(() => {
    const onKey = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      if (key === 'o') { e.preventDefault(); setPrefs((p) => ({ ...p, detail: nextDetail(p.detail) })); }
      else if (key === 'b') { e.preventDefault(); setPrefs((p) => withPanel(p, 'list', !p.list)); }
      else if (key === '.') { e.preventDefault(); setPrefs((p) => withPanel(p, 'side', !p.side)); }
      else if (key === 'n' && standalone) { e.preventDefault(); openNew(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const showList = prefs.list;
  const showSide = prefs.side && Boolean(current);
  const actions = html`<${Customize} prefs=${prefs} onChange=${setPrefs} />
    <${Button} variant="secondary" icon="plus" onClick=${() => openNew()} disabled=${ws.status === 'ready' && !found.length}>New chat</${Button}>`;
  const inApp = shellMode().inApp;
  return html`<div class=${`page ws-page ${standalone ? 'is-window' : ''}`} data-density=${prefs.density}>
    ${standalone
      ? html`<header class="page-head ws-pagehead ws-winbar">
          <div class="page-head-text">
            <${Stones} placed=${3} size=${22} settle=${false} />
            <h1 id="page-title">Workspace</h1>
            <${SampleNotice} text="Sample data: made-up sessions. Nothing starts on this laptop." />
          </div>
          <div class="page-head-actions">
            ${actions}
            <a class="btn btn-ghost btn-md" href=${controlBoardHref({ inApp })} target="_blank" rel="noopener" title="Open Cairn's control board"><${Icon} name="home" size=${16} /><span>Control board</span></a>
            <${IconButton} icon=${theme === 'light' ? 'moon' : 'sun'} label=${theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme'} onClick=${onTheme} />
          </div>
        </header>`
      : html`<${PageHeader} title="Workspace" className="ws-pagehead"
          sample="Sample data: made-up sessions. Nothing starts on this laptop."
          actions=${html`${actions}<a class="btn btn-ghost btn-md" href=${workspaceWindowHref(route?.raw, { inApp })} target="_blank" rel="noopener" title="Open the Workspace in a window of its own"><${Icon} name="external" size=${16} /><span>Own window</span></a>`} />`}
    ${ws.status === 'error' ? html`<${ErrorState} error=${ws.error} onRetry=${ws.reload} what="the workspace" />` : null}
    ${ws.status === 'loading' ? html`<div class="ws-shell has-list"><div class="ws-list"><${Skeleton} lines=${5} /></div><div class="ws-main"><${Skeleton} lines=${8} block /></div></div>` : null}
    ${ws.status === 'ready' && !found.length ? html`<${NoTools} tools=${tools} />` : null}
    ${ws.status === 'ready' && found.length ? html`<div ref=${grid} class=${`ws-shell ${showList ? 'has-list' : ''} ${showSide ? 'has-side' : ''} ${current || wide ? 'has-current' : ''}`}>
      ${showList ? html`<${SessionList} sessions=${sessions} projects=${projects} at=${at} current=${current} prefs=${prefs} onNew=${openNew} onPrefs=${setPrefs} onChanged=${ws.reload} />
        <${Resizer} panel="list" value=${prefs.listWidth} limits=${LIST_WIDTH} label="Width of the sessions list"
          onLive=${(px) => applyWidth('--ws-list-w', px)} onDone=${(px) => setPrefs({ listWidth: px })} />` : null}
      ${current
        ? html`<${SessionView} key=${current} id=${current} tools=${tools} sessions=${sessions} prefs=${prefs} onPrefs=${setPrefs}
            showSide=${showSide} applyWidth=${applyWidth} onChanged=${ws.reload} onNew=${openNew} />`
        : wide ? html`<${WideView} at=${at} tab=${route?.query?.tab} sessions=${sessions} projects=${projects} prefs=${prefs} onPrefs=${setPrefs} onNew=${openNew} onAddProject=${() => setAdding(true)} onChanged=${ws.reload} />`
        : html`<${Home} key=${seed.key} seed=${seed} tools=${found} prefs=${prefs} onPrefs=${setPrefs} sessions=${sessions}
            onStarted=${(session) => { keepUnsent('new', ''); ws.reload(); goSession(session.id); }} />`}
    </div>` : null}
    ${adding ? html`<${AddProject} recent=${prefs.last.folders} onClose=${() => setAdding(false)} onAdded=${(project) => { setAdding(false); ws.reload(); goSession(project.id); }} />` : null}
  </div>`;
}

/** All sessions, all creations, or one project, in the place of the conversation. */
function WideView({ at, tab, sessions, projects, prefs, onPrefs, onNew, onAddProject, onChanged }) {
  const listButton = html`<${PanelButton} panel="list" shown=${prefs.list} onPrefs=${onPrefs} />`;
  if (at.view === 'creations') return html`<${CreationsView} sessions=${sessions} listButton=${listButton} />`;
  if (at.view === 'comparisons') return html`<${ComparisonsView} listButton=${listButton} onNew=${onNew} />`;
  if (at.view === 'comparison') return html`<${CompareView} key=${at.comparison} id=${at.comparison} sessions=${sessions} projects=${projects} faces=${prefs.faces} listButton=${listButton} onChanged=${onChanged} />`;
  const project = at.view === 'project' ? projects.find((p) => p.id === at.project) : null;
  if (at.view === 'project' && !project) return html`<section class="ws-main"><div class="ws-pad"><${EmptyState} icon="route" title="This project is not on the list" body="Its sessions were deleted, or it was taken off the list. The folder is untouched." action=${html`<a class="btn btn-secondary btn-md" href="#/workspace/all">All sessions</a>`} /></div></section>`;
  if (project) return html`<${ProjectView} key=${project.id} project=${project} tab=${tab === 'creations' ? 'creations' : 'sessions'} sessions=${sessions} projects=${projects} prefs=${prefs} onNew=${onNew} onChanged=${onChanged} listButton=${listButton} />`;
  return html`<${Overview} sessions=${sessions} projects=${projects} prefs=${prefs} onNew=${onNew} onAddProject=${onAddProject} onChanged=${onChanged} listButton=${listButton} />`;
}

/** A sentence whose `commands` are shown as code. */
const withCommands = (text) => String(text ?? '').split('`').map((part, i) => (i % 2 ? html`<code class="code">${part}</code>` : part));

function NoTools({ tools }) {
  return html`<div class="ws-empty">
    <${EmptyState} icon="terminal" stones=${2} title="No agent tool found on this computer"
      body="The workspace drives the command-line tools you already use. Install one of them, sign in once in a terminal, then come back." />
    <ul class="ws-install">
      ${tools.map((t) => html`<li key=${t.id}><strong>${t.name}</strong><span>${withCommands(t.install)}</span></li>`)}
    </ul>
  </div>`;
}

/** Show or hide a panel: the same two buttons on the first screen and on a session. */
function PanelButton({ panel, shown, onPrefs }) {
  const what = panel === 'list' ? 'your sessions' : 'agents, plan, files and usage';
  return html`<${IconButton} icon=${panel === 'list' ? 'layout' : 'editor'} size="sm" pressed=${shown}
    label=${`${shown ? 'Hide' : 'Show'} ${what} (Ctrl ${panel === 'list' ? 'B' : '.'})`} onClick=${() => onPrefs((p) => withPanel(p, panel, !shown))} />`;
}

function SessionList({ sessions, projects = [], at = {}, current, prefs, onNew, onPrefs, onChanged }) {
  const [query, setQuery] = useState('');
  const shown = filterSessions(sessions, query);
  const groups = groupSessionsBy(shown, prefs.groupBy, prefs.pinned, projects);
  const needs = sessions.filter((s) => s.status === 'needs-you' && s.live !== false).length;
  const now = useNow(30000);
  const pin = (id) => onPrefs((p) => ({ ...p, pinned: p.pinned.includes(id) ? p.pinned.filter((x) => x !== id) : [id, ...p.pinned] }));
  return html`<nav class="ws-list" aria-label="Sessions">
    <div class="ws-list-top">
      <button type="button" class=${`ws-new ${at.view === 'home' ? 'is-current' : ''}`} aria-current=${at.view === 'home' ? 'page' : undefined} onClick=${() => onNew()}>
        <${Icon} name="plus" size=${14} /><span>New chat</span>
      </button>
      ${sessions.length || projects.length ? html`<div class="ws-wide-nav">
        <a href="#/workspace/all" aria-current=${at.view === 'all' ? 'page' : undefined}><${Icon} name="layout" size=${14} /><span>All sessions</span>${needs ? html`<span class="ws-wide-needs">${needs === 1 ? '1 needs you' : `${needs} need you`}</span>` : null}</a>
        <a href="#/workspace/creations" aria-current=${at.view === 'creations' ? 'page' : undefined}><${Icon} name="note" size=${14} /><span>Creations</span></a>
        <a href="#/workspace/comparisons" aria-current=${at.view === 'comparisons' || at.view === 'comparison' ? 'page' : undefined}><${Icon} name="route" size=${14} /><span>Comparisons</span></a>
      </div>` : null}
      ${sessions.length > 4 ? html`<label class="ws-search"><${Icon} name="search" size=${14} /><span class="sr-only">Search your sessions</span>
        <input class="input" type="search" value=${query} placeholder="Search" onInput=${(e) => setQuery(e.currentTarget.value)} /></label>` : null}
    </div>
    <div class="ws-list-scroll">
      ${!sessions.length ? html`<p class="ws-list-empty">Your chats and sessions appear here.</p>` : null}
      ${sessions.length && !shown.length ? html`<p class="ws-list-empty">No session matches “${query}”.</p>` : null}
      ${groups.map((group) => html`<section key=${group.id} class=${`ws-group ws-group-${group.id}`}>
        <h2 class="ws-group-head">${group.project ? html`<a href=${`#/workspace/${group.project.id}`} title=${group.project.folder} aria-current=${at.project === group.project.id ? 'page' : undefined}><${ProjectMark} project=${group.project} />${group.label}</a>` : group.label}<span class="ws-count">${group.rows.length}</span></h2>
        <ul>
          ${group.rows.map((s) => {
            const meta = stateMeta(s.status);
            const pinned = prefs.pinned.includes(s.id);
            return html`<li key=${s.id} class="ws-row-wrap">
              <a href=${`#/workspace/${encodeURIComponent(s.id)}`} class=${`ws-row ${s.id === current ? 'is-current' : ''} is-${s.status}`} aria-current=${s.id === current ? 'page' : undefined}>
                <${Waymark} kind=${meta.waymark} size=${14} label=${meta.word} />
                <span class="ws-row-text">
                  <span class="ws-row-title" title=${s.toolTitle && s.title && s.toolTitle !== s.title ? `Started with: ${s.title}` : null}>${sessionName(s)}</span>
                  <span class="ws-row-meta">${toolName(s.tool)}, ${folderLabel(s)}, ${relTime(s.updatedAt || s.startedAt, now)}${s.group ? html` <span class="ws-tag" title="The same task runs on several tools">compared</span>` : null}${s.to ? html` <span class="ws-tag" title="You carried this conversation on in another tool">went on in ${toolName(s.to.tool)}</span>` : null}</span>
                  ${s.status === 'needs-you' && s.question ? html`<span class="ws-row-ask">${s.question}</span>` : null}
                  ${['working', 'needs-you', 'starting'].includes(s.status) ? null : html`<${ProofMark} proof=${s.proof} />`}
                </span>
              </a>
              <button type="button" class=${`ws-pin ${pinned ? 'is-on' : ''}`} aria-pressed=${String(pinned)} title=${pinned ? 'Unpin' : 'Pin to the top'} aria-label=${`${pinned ? 'Unpin' : 'Pin'} ${sessionName(s)}`} onClick=${() => pin(s.id)}>
                <${Icon} name=${pinned ? 'check' : 'arrowUp'} size=${12} />
              </button>
            </li>`;
          })}
        </ul>
      </section>`)}
    </div>
    <${ThisComputer} open=${sessions.filter((s) => s.live).length} prefs=${prefs} onPrefs=${onPrefs} onChanged=${onChanged} />
  </nav>`;
}

/**
 * The first screen: a message box, ready. Defaults come from the last chat (tool, approvals, model) or the first
 * tool found; no folder unless you pick one. Starters fill the box or open a setting; nothing runs before Send.
 */
function Home({ tools, seed = {}, prefs, onPrefs, sessions, onStarted }) {
  const draft = useDraft({ tools, seed, prefs, onStarted });
  const input = useRef(null);
  // The first message is kept like the others (lib/unsent.mjs); words a caller brings go first.
  const kept = useRef(false);
  useLayoutEffect(() => {
    const before = kept.current || seed.text ? '' : readUnsent('new');
    kept.current = true;
    if (before) draft.setText(before); else keepUnsent('new', draft.text);
  }, [draft.text]);
  useEffect(() => { input.current?.focus(); }, []);
  const { tool, compare, chosen, check, warnings } = draft;
  // The Create starter waits for its release with the rest of Create (lib/features.mjs).
  const starters = STARTERS.filter((s) => (!s.needsCairn || tools.some((t) => t.defaultAgent)) && (!s.compare || draft.canCompare));
  const pick = (s) => {
    if (s.compare) draft.setCompare(true);
    else if (s.folder) { if (!prefs.chips.includes('folder')) onPrefs((p) => ({ ...p, chips: [...p.chips, 'folder'] })); setTimeout(() => document.querySelector('.ws-home .ws-chip[data-chip="folder"] > summary')?.click(), 60); }
    else { if (s.id === 'ask') { draft.setCompare(false); draft.setCwd(''); } if (s.text) draft.setText(s.text); }
    input.current?.focus();
  };
  const recentFolders = draft.folders.slice(0, 3);
  return html`<section class="ws-main ws-home" aria-labelledby="ws-home-title">
    <div class="ws-bar">
      <${PanelButton} panel="list" shown=${prefs.list} onPrefs=${onPrefs} />
      <span class="ws-bar-note">Nothing runs until you send a message.</span>
    </div>
    <div class="ws-home-body">
      <div class="ws-home-inner">
        <${Stones} placed=${3} size=${44} settle=${false} className="ws-home-mark" />
        <h2 id="ws-home-title" class="ws-home-title">${seed.retry ? 'Try it again' : 'What do you want to do?'}</h2>
        <p class="ws-home-sentence" aria-live="polite">${draft.sentence}</p>
        <${MessageBox} large inputRef=${input} value=${draft.text} onInput=${draft.setText} onSend=${draft.start} sendKey=${prefs.sendKey}
          label="First message" placeholder=${compare ? 'Describe the task to compare, as you would in each tool.' : `Ask ${tool?.name || 'the agent'} anything, or say what to do`}
          primary=${{ busy: draft.starting, disabled: !draft.can, label: compare ? `Start all ${draft.comparing.runs.length}` : 'Send' }}
          chips=${html`<${DraftChips} draft=${draft} prefs=${prefs} />`} />
        <${CompareNotes} draft=${draft} />
        <${ModelAdvice} draft=${draft} sessions=${sessions} />
        <${SignInNotice} key=${chosen.map((t) => t.id).join(' ')} ids=${chosen.map((t) => t.id)} />
        ${draft.missing ? html`<${Notice} tone=${check.status === 'error' ? 'error' : 'info'}>${draft.missing}</${Notice}>` : null}
        ${draft.startErr ? html`<${Notice} tone="error">${draft.startErr}</${Notice}>` : null}
        ${warnings.filter((w) => !/^Sample data/.test(w)).map((w, i) => html`<p key=${i} class="ws-home-hint is-warn"><${Icon} name="info" size=${13} /> ${w}</p>`)}
        ${!draft.text.trim() ? html`<ul class="ws-starters" aria-label="Ways to begin">
          ${starters.map((s) => html`<li key=${s.id}><button type="button" class="ws-starter" onClick=${() => pick(s)}>
            <${Icon} name=${s.icon} size=${16} /><span class="ws-starter-title">${s.title}</span><span class="ws-starter-body">${s.body}</span>
          </button></li>`)}
        </ul>` : null}
        ${!draft.text.trim() && recentFolders.length ? html`<p class="ws-home-recent">Recent folders:
          ${recentFolders.map((f) => html` <button key=${f} type="button" class=${`link-btn ${draft.cwd === f ? 'is-on' : ''}`} title=${f} onClick=${() => { draft.setCwd(f); input.current?.focus(); }}>${f.replace(/[\\/]+$/, '').split(/[\\/]/).pop()}</button>`)}
        </p>` : null}
        ${check.data ? html`<details class="ws-home-check">
          <summary><${Waymark} kind="ok" size=${12} /> See the exact command Cairn will run</summary>
          <div class="ws-preview">
            <p class="small">${check.data.chat ? 'In an empty folder Cairn makes for this chat' : html`In <span class="code">${check.data.cwd}</span>`}:</p>
            ${check.data.compare
              ? check.data.runs.map((r, n) => html`<div key=${n}><p class="small"><strong>${r.name}</strong>${r.agent ? `, as ${r.agent}` : ''}</p><pre class="ws-output">${r.command}</pre></div>`)
              : html`<pre class="ws-output">${check.data.command}</pre>`}
          </div>
        </details>` : null}
      </div>
    </div>
  </section>`;
}

/** The same task on several tools: one card per tool, how far it got and what it used, in its own unit. */
function CompareStrip({ current, rows }) {
  const cards = compareModel(rows);
  if (cards.length < 2) return null;
  return html`<nav class="ws-compare" aria-label="The same task on other tools">
    <a class="ws-compare-label small" href=${`#/workspace/${rows[0].group}`}>Side by side</a>
    <ol>${cards.map((c) => html`<li key=${c.id}>
      <a href=${`#/workspace/${encodeURIComponent(c.id)}`} class=${`ws-compare-card is-${c.status} ${c.id === current ? 'is-current' : ''}`} aria-current=${c.id === current ? 'page' : undefined}>
        <span class="ws-compare-tool">${c.tool}</span>
        <span class="small">${c.state}</span>
        <span class="small ws-muted">${c.figures}</span>
      </a>
    </li>`)}</ol>
  </nav>`;
}

/** The Team › Work trace drawn from the live session; the clock ticks every second while a turn runs. */
function LiveTrace({ state, live }) {
  const now = useNow(live ? 1000 : 60000);
  const detail = workTraceDetail(state, { now: now.getTime() });
  const [selected, setSelected] = useState(null);
  const box = useRef(null);
  const [width, setWidth] = useState(720);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => setWidth(Math.max(480, Math.floor(el.clientWidth) - 8)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const run = selected !== null ? detail.calls.find((c) => c.order === selected) : null;
  const log = workLog(state).filter((entry) => !run || entry.agent === run.agent);
  return html`<div class="ws-trace">
    <div class="ws-trace-fit" ref=${box}><${WorkTrace} detail=${detail} selected=${selected} onSelect=${(n) => setSelected(selected === n ? null : n)} width=${width} /></div>
    <div class="ws-log">
      ${run ? html`<p class="small">Steps of ${run.agent} <button type="button" class="link-btn" onClick=${() => setSelected(null)}>Show all</button></p>` : null}
      <${WorkLog} entries=${log} label=${run ? `Steps of ${run.agent}` : 'What is happening, step by step'} />
    </div>
  </div>`;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
// The actions of a session that show nothing by themselves while they run: said next to its state.
const DOING = { stop: 'Ending…', forget: 'Deleting…', settings: 'Changing…', continue: 'Reopening…' };

const switchBody = (next) => ({ ...(next.fresh ? { fresh: true, ...(next.option ? { option: next.option } : {}) } : { tool: next.id, agent: next.agent }), pass: next.pass ?? 'all' });
const PASS_OPTIONS = [
  { value: 'all', label: 'The whole conversation', title: 'To go on where it stopped' },
  { value: 'requests', label: 'My requests only', title: 'For work that is stuck: fresh eyes, without the reasoning that did not work' },
];

/** Before the switch: what the new tool will be told, what it will not, and the exact text. */
function HandoverPreview({ id, state, next, onPass, onCancel }) {
  const [res, setRes] = useState(null);
  useEffect(() => {
    let alive = true;
    setRes(null);
    workspaceRequest(`/api/workspace/sessions/${encodeURIComponent(id)}/switch`, { preview: true, ...switchBody(next) })
      .then((env) => alive && setRes({ data: env.data }), (error) => alive && setRes({ error }));
    return () => { alive = false; };
  }, [id, next.id, next.agent, next.fresh, next.pass, state.lastSeq]);
  const passed = res?.data?.passed;
  const kept = state.mode === 'full' ? 'the same folder (Full trust ends: the new session asks you)' : 'the same folder and approvals';
  const clean = next.pass === 'requests';
  const gets = passed ? [clean ? (passed.messages === 1 ? 'your message' : `your ${passed.messages} messages`) : `${plural(passed.messages, 'message')} of this conversation`, passed.check ? 'the check that keeps failing' : null, passed.files ? `the list of ${plural(passed.files, 'changed file')}` : null, passed.plan ? 'the plan' : null, kept].filter(Boolean).join(', ') : `Nothing was said yet; ${kept}`;
  return html`<div class="ws-handover" role="status">
    <p class="ws-handover-head"><${Icon} name="route" size=${14} /><strong>${next.fresh ? `Your next message starts fresh in ${next.label}.` : `${next.name} takes over from your next message.`}</strong>
      <${Button} size="sm" variant="ghost" onClick=${onCancel}>${next.fresh ? 'Keep this conversation' : `Stay in ${toolName(state.tool)}`}</${Button}></p>
    ${res?.error ? html`<p>This will not work now: ${res.error.message}</p>` : null}
    <${SignInNotice} key=${next.id} ids=${[next.id]} />
    <div class="ws-handover-pass"><span>Pass on</span><${Segmented} size="sm" label="What it is told" value=${clean ? 'requests' : 'all'} options=${PASS_OPTIONS} onChange=${onPass} /></div>
    ${res?.data ? html`<dl>
      <div><dt>It gets</dt><dd>${gets}.${passed?.left ? ` ${plural(passed.left, 'message')} in the middle left out, for length.` : ''}${passed?.cut ? ` ${plural(passed.cut, 'long message')} shortened.` : ''}</dd></div>
      <div><dt>It does not get</dt><dd>${clean ? `${passed?.answers ? `The ${plural(passed.answers, 'answer')} of ${toolName(state.tool)}` : `The answers of ${toolName(state.tool)}`}, the plan, what` : 'What'} the commands printed and the private reasoning${next.fresh ? '; it can read the files again' : ` and the model of ${toolName(state.tool)}`}. Secrets Cairn recognises are hidden.</dd></div>
      <div><dt>If it fails</dt><dd>This conversation stays open here, as it is.</dd></div>
    </dl>
    ${res.data.brief ? html`<details><summary>Read the exact text</summary><pre class="ws-output">${res.data.brief}</pre></details>` : null}` : null}
  </div>`;
}

/** The new tool never answered: say that nothing is lost and lead back, with the message that was not handled. */
function HandoverFailed({ state }) {
  const back = toolName(state.from.tool);
  const said = [...state.items].reverse().find((item) => item.kind === 'user')?.text ?? '';
  return html`<div class="ws-linked"><p><${Icon} name="route" size=${14} /><span><strong>${toolName(state.tool)} did not take over.</strong> Your conversation in ${back} is unchanged.</span>
    <${Button} size="sm" onClick=${() => { if (said) keepUnsent(state.from.id, said); goSession(state.from.id); }}>Back to ${back} with your message</${Button}></p></div>`;
}

/** Where this conversation came from, and where it went on, when it changed tool. */
function Linked({ state }) {
  const link = (to) => html`<a href=${`#/workspace/${encodeURIComponent(to.id)}`}>Open that part</a>`;
  if (!state.from && !state.to) return null;
  if (handoverFailed(state)) return html`<${HandoverFailed} state=${state} />`;
  return html`<div class="ws-linked">
    ${state.from ? html`<p><${Icon} name="route" size=${14} /><span>${state.from.fresh ? 'Started fresh from a longer conversation.' : `Carried on from ${toolName(state.from.tool)}.`} ${link(state.from)}</span></p>` : null}
    ${state.from && state.brief ? html`<details><summary>What ${toolName(state.tool)} was told</summary><pre class="ws-output">${state.brief}</pre></details>` : null}
    ${state.to ? html`<p><${Icon} name="route" size=${14} /><span>This conversation went on in ${toolName(state.to.tool)}. ${link(state.to)}</span></p>` : null}
  </div>`;
}

function SessionView({ id, tools, sessions = [], prefs, onPrefs, showSide, applyWidth, onChanged, onNew }) {
  const session = useSession(id);
  const { state, summary, status, error, live, reload } = session;
  const { act, busy } = useSessionActions(id, { onChanged, reload, onForgotten: () => { keepUnsent(id, ''); goSession(null); }, onSwitched: (next) => next && goSession(next.id) });
  const [view, setView] = useState('steps');
  const [landed, setLanded] = useState(0); // work was brought back from the review: the bar reads the copy again
  const [text, setText] = useState(() => readUnsent(id));
  // A layout effect: leaving right after the last key would drop a plain effect.
  useLayoutEffect(() => { keepUnsent(id, text); }, [id, text]);
  // The tool the person picked for the next message; null: stay in this one.
  const [next, setNext] = useState(null);
  const input = useRef(null);
  // Work that keeps failing is handed over with fresh eyes, unless the person chooses otherwise.
  const pickNext = (target) => { setNext(target && { ...target, pass: target.pass ?? (repairRounds(state) ? 'requests' : 'all') }); setTimeout(() => input.current?.focus(), 0); };
  const detailSeen = useRef(prefs.detail);
  useEffect(() => { if (detailSeen.current !== prefs.detail) { detailSeen.current = prefs.detail; setView('steps'); } }, [prefs.detail]);
  if (status === 'loading') return html`<section class="ws-main"><div class="ws-pad"><${Skeleton} lines=${8} block /></div></section>`;
  if (status === 'error' || !state) return html`<section class="ws-main"><div class="ws-pad"><${ErrorState} error=${error} onRetry=${reload} what="this session" /></div></section>`;

  const meta = stateMeta(state.status);
  const tool = tools.find((t) => t.id === state.tool);
  const working = state.status === 'working' || state.status === 'needs-you';
  const can = live || summary?.canContinue || Boolean(next);
  const targets = switchTargets(state, tools);
  const others = targets.filter((t) => !t.same);
  const startFresh = (action = {}) => {
    const name = tool?.name || toolName(state.tool);
    const choice = action.option ? (state.options || []).find((o) => o.id === action.option)?.choices.find((c) => c.value === action.value) : null;
    pickNext({ id: state.tool, name, fresh: true, label: choice ? `${name} with ${choice.name}` : name, option: choice ? { id: action.option, value: action.value } : null, pass: action.pass });
  };
  const onAdvice = (action) => {
    if (action.id === 'fresh') startFresh(action);
    else if (action.id === 'switch') pickNext({ ...targets.find((t) => t.id === action.tool), pass: action.pass });
    else if (action.id === 'interrupt') act('interrupt', {}, 'Stop');
    else if (action.id === 'compact') act(live ? 'prompt' : 'continue', { text: '/compact' }, 'Summarising');
    else if (action.id === 'model') act('settings', { option: { id: action.option, value: action.value } }, 'Changing the model');
  };
  const team = teamState(state, tool);
  const reviewing = view === 'review' && state.place === 'copy';
  // From the review: what was left out goes in the message box, for the person to say why and send.
  const tellAgent = (words) => { setText((now) => (now.trim() ? `${now.trimEnd()}\n\n${words}` : words)); setTimeout(() => { const box = input.current; if (box) { box.focus(); box.setSelectionRange?.(box.value.length, box.value.length); } }, 0); };
  const send = async () => {
    const value = text.trim();
    if (!value || !can) return;
    setText('');
    if (next) { if (!(await act('switch', { ...switchBody(next), text: value }, next.fresh ? 'Starting fresh' : `Continuing in ${next.name}`))) setText((now) => putBack(value, now)); return; }
    if (!(await act(live ? 'prompt' : 'continue', { text: value }, 'Send'))) setText((now) => putBack(value, now));
  };
  // The tool refused for want of a sign-in: once it is back, the same message goes again, here or in a new chat.
  const sendAgain = () => {
    const last = [...state.items].reverse().find((item) => item.kind === 'user')?.text ?? '';
    if (live && last) act('prompt', { text: last }, 'Send');
    else onNew({ tool: state.tool, cwd: state.scratch ? '' : state.cwd, agent: state.agentName, level: state.mode, model: state.model, text: last, retry: true });
  };
  const placeholder = next?.pass === 'requests' ? `Write the next message for ${next.label}, for example what you already ruled out.`
    : next?.fresh ? 'Write the next message; it starts a new conversation that knows this one.'
    : next ? `Write the next message; ${next.label} takes over with this conversation.`
    : !can ? (targets.length ? 'This session has ended and its tool cannot reopen it. Pick another tool below to go on.' : 'This session has ended and its tool cannot reopen it. Start a new chat.')
    : live ? (state.status === 'working' ? 'Write the next message; it is sent when the agent finishes this turn.' : 'Reply…')
      : state.status === 'asleep' ? 'Asleep, using no memory. Your next message wakes it…'
        : 'Write a message to continue this session…';
  const many = state.agents.length > 1;
  // One dial: the three levels of detail, then the trace when several agents worked. Ctrl O walks the levels.
  const stops = dialStops(DETAILS, { trace: many });
  const shownAs = view === 'trace' && many ? 'trace' : prefs.detail;

  return html`<section class="ws-main" aria-labelledby="ws-session-title">
    <header class="ws-bar">
      <a class="ws-bar-back" href="#/workspace" aria-label="All chats"><${Icon} name="arrowLeft" size=${16} /></a>
      <span class="ws-bar-list"><${PanelButton} panel="list" shown=${prefs.list} onPrefs=${onPrefs} /></span>
      <div class="ws-bar-text">
        <h2 id="ws-session-title" class="ws-title" title=${state.toolTitle && state.title && state.toolTitle !== state.title ? `Named by ${toolName(state.tool)}. Started with: ${state.title}` : null}>${sessionName(state)}</h2>
        <p class="ws-bar-meta"><${AgentFace} name=${state.agents[0]?.name} status=${state.agents[0]?.status} asking=${state.status === 'needs-you'} lead look=${prefs.faces === 'faces' ? 'faces' : 'none'} size=${20} /><${Badge} tone=${meta.tone}>${meta.word}</${Badge}><span class="ws-bar-tool">${toolName(state.tool)}</span><span class=${`ws-team-tag ${team.used ? 'is-used' : ''}`} title=${team.text}><${Icon} name="team" size=${12} />${team.label}</span><span class="ws-bar-folder" title=${state.scratch ? null : state.source || state.cwd}>${folderLabel(state)}</span>${state.place === 'copy' ? html`<span class="ws-tag" title="The agent works on a copy; your own files stay as they are until you bring the work back">separate copy</span>` : null}</p>
      </div>
      <div class="ws-bar-actions">
        <span class="ws-doing" role="status">${DOING[busy] ? html`<span class="btn-spinner" aria-hidden="true"></span>${DOING[busy]}` : null}</span>
        ${prefs.progress ? html`<${PlanCairn} plan=${state.plan} />` : null}
        <${DetailDial} label="How much of the work you see" value=${shownAs} stops=${stops}
          onChange=${(v) => { if (v === 'trace') setView('trace'); else { setView('steps'); onPrefs({ detail: v }); } }} />
        <${Chip} label="More" value="More" quiet end hint="New chat here, continue in another tool, delete">
          ${(close) => html`<ul class="ws-menu">
            ${!live && summary?.canContinue ? html`<li><button type="button" onClick=${() => { close(); act('continue', {}, 'Continue'); }}><${Icon} name="play" size=${14} />Reopen this session</button></li>` : null}
            <li><button type="button" onClick=${() => { close(); onNew({ tool: state.tool, cwd: state.scratch ? '' : state.source || state.cwd, place: state.place, agent: state.agentName, level: state.mode, model: state.model }); }}><${Icon} name="plus" size=${14} />New chat with the same settings</button></li>
            ${!working && state.turn ? html`<li><button type="button" onClick=${() => { close(); startFresh(); }}><${Icon} name="refresh" size=${14} />Start fresh with a summary of this chat</button></li>` : null}
            ${!working ? targets.map((t) => html`<li key=${`${t.id}-${t.same}`}><button type="button" onClick=${() => { close(); pickNext(t); }}><${Icon} name="route" size=${14} />Continue in ${t.label}</button></li>`) : null}
            ${live ? html`<li><button type="button" onClick=${() => { close(); act('stop', {}, 'Stop'); }}><${Icon} name="close" size=${14} />End this session</button></li>` : null}
            ${!live ? html`<li><button type="button" class="is-danger" onClick=${() => { close(); act('forget', {}, 'Delete'); }}><${Icon} name="minus" size=${14} />Delete its history from this computer</button></li>` : null}
          </ul>`}
        </${Chip}>
        <${PanelButton} panel="side" shown=${prefs.side} onPrefs=${onPrefs} />
      </div>
    </header>
    ${state.group ? html`<${CompareStrip} current=${id} rows=${sessions.filter((s) => s.group === state.group)} />` : null}
    ${state.place === 'copy' ? html`<${CopyBar} id=${id} state=${state} live=${live} reviewing=${reviewing} onReview=${(on) => setView(on ? 'review' : 'steps')} refresh=${landed} onMoved=${() => setLanded((n) => n + 1)} />` : null}
    <div class="ws-body">
      <div class="ws-center">
        <${Linked} state=${state} />
        ${live && state.mode === 'full' ? html`<${TrustBanner} until=${state.trustUntil} onStop=${() => act('settings', { level: 'ask' }, 'Changing approvals')} />` : null}
        ${reviewing
          ? html`<${CopyReview} key=${id} id=${id} state=${state} refresh=${landed} onTell=${tellAgent} onClose=${() => setView('steps')} onLanded=${() => setLanded((n) => n + 1)} />`
          : view === 'trace' && many
          ? html`<${LiveTrace} state=${state} live=${live} />`
          : html`<${Conversation} state=${state} live=${live} prefs=${prefs} busy=${busy} onAnswer=${(request, option, label) => act('answer', { request, option }, label)} />`}
        <div class="ws-foot" data-width=${prefs.width}>
          ${state.signedOut && !working ? html`<${SignInNotice} key=${`${id}-${state.turn}`} refused ids=${[state.tool]} readyLabel="Send my message again" onReady=${sendAgain} />` : null}
          <${PlanLine} plan=${state.plan} />
          ${next ? null : html`<${ContextNotice} key=${`ctx-${id}`} state=${state} tool=${tool} others=${others} onAction=${onAdvice} busy=${busy} />`}
          ${next ? html`<${HandoverPreview} id=${id} state=${state} next=${next} onPass=${(pass) => setNext({ ...next, pass })} onCancel=${() => pickNext(null)} />` : null}
          <${MessageBox} inputRef=${input} value=${text} onInput=${setText} onSend=${send} onStop=${() => act('interrupt', {}, 'Stop')} sendKey=${prefs.sendKey}
            placeholder=${placeholder} disabled=${!can} working=${working} queued=${summary?.queued ?? 0}
            primary=${{ busy: busy === 'prompt' || busy === 'continue' || busy === 'switch', stopping: busy === 'interrupt', label: next?.fresh ? 'Send and start fresh' : next ? `Send to ${next.name}` : live ? null : 'Continue' }}
            chips=${html`<${SessionChips} state=${state} tool=${tool} tools=${tools} next=${next} onNext=${pickNext} live=${live} prefs=${prefs} onChange=${(change, label) => act('settings', change, label)} />
              ${next ? null : html`<${ContextGauge} state=${state} onOpen=${() => onPrefs({ side: true, sideTab: 'usage' })} />`}`} />
        </div>
      </div>
      ${showSide ? html`<${Resizer} panel="side" value=${prefs.sideWidth} limits=${SIDE_WIDTH} label="Width of the side panel"
          onLive=${(px) => applyWidth('--ws-side-w', px)} onDone=${(px) => onPrefs({ sideWidth: px })} />
        <${SidePanel} state=${state} tool=${tool} tab=${prefs.sideTab} onTab=${(t) => onPrefs({ sideTab: t })} shown=${prefs.sideTabs} faces=${prefs.faces} others=${others} onAdvice=${onAdvice} busy=${busy} />` : null}
    </div>
  </section>`;
}
