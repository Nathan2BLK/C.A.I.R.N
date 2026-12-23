// The Workspace's page of all sessions: the questions waiting for you, each answered from here with the tool's own
// answers, then every session by project or by state. Only open sessions are cards; earlier ones are short rows, a few
// at a time, so the page stays light with hundreds of them.
import { html, useEffect, useLayoutEffect, useMemo, useRef, useState } from '../vendor/preact-htm.mjs';
import { askerState, keepQuestions, linkLine, nowLine, openQuestions, overviewModel, PROJECT_MEANING, projectLine, projectOf, sessionName, trustedUntil } from '../lib/model-ws-projects.mjs';
import { stateMeta, toolName } from '../lib/model-workspace.mjs';
import { fmtTime, plural, relTime } from '../lib/format.mjs';
import { useNow } from '../lib/hooks.mjs';
import { Button, Segmented } from './controls.mjs';
import { EmptyState } from './states.mjs';
import { Icon, Waymark } from './icons.mjs';
import { AgentFace, PlanCairn } from './agent-face.mjs';
import { AskCard } from './ws-conversation.mjs';
import { useSessionActions } from './ws-live.mjs';

const SWEEP_MS = 4000;
const EARLIER_SHOWN = 3;
const sessionHref = (id) => `#/workspace/${encodeURIComponent(id)}`;

export const ProjectMark = ({ project }) => html`<span class="wp-mark" data-color=${project.color} aria-hidden="true"></span>`;

function Question({ entry, faces, project, onAnswered, onChanged }) {
  const { session, ask, state, answer } = entry;
  const { act, busy } = useSessionActions(session.id, { onChanged });
  const reply = async (request, option, label) => { if (await act('answer', { request, option }, label)) onAnswered(entry.key, label); };
  // Answered, the card keeps the height it had: nothing below moves up under the pointer.
  const box = useRef(null);
  const height = useRef(0);
  useLayoutEffect(() => {
    if (state === 'open') height.current = box.current.offsetHeight;
    else box.current.style.minHeight = `${height.current}px`;
  });
  return html`<li ref=${box} class=${`wo-question is-${state}`}>
    <p class="wo-question-where"><a href=${sessionHref(session.id)}>${sessionName(session)}</a>${project ? html`<span class="wo-in"><${ProjectMark} project=${project} />${project.name}</span>` : null}</p>
    ${state !== 'open'
      ? html`<p class="wo-question-done"><${Waymark} kind=${state === 'answered' ? 'ok' : 'pending'} size=${14} />
          <span>${state === 'answered' ? html`You chose <strong>${answer}</strong>: ${ask.title}` : html`No longer asked: ${ask.title}`}</span></p>`
      : html`<ul class="wo-question-card"><${AskCard} item=${ask} state=${askerState(entry)} onAnswer=${reply} busy=${busy} faces=${faces} /></ul>
        ${ask.long ? html`<p class="wo-question-long">This request is too long to show here. <a href=${sessionHref(session.id)}>Read it and answer in the session</a></p>` : null}`}
  </li>`;
}

/**
 * Every open question of `sessions`, answerable in place. There is no "allow all" on purpose: each one is read.
 * An answered card stays where it was until the pointer leaves, so the next question never slides under a click.
 */
export function Questions({ sessions, projects, faces = 'faces', project = undefined, onChanged }) {
  const open = openQuestions(sessions, { project });
  const [answers, setAnswers] = useState(() => new Map());
  const [, setSwept] = useState(0);
  const kept = useRef([]);
  const over = useRef(false);
  const head = useRef(null);
  kept.current = keepQuestions(kept.current, open, { answers });
  // Read by the timer: the list refreshes more often than the timer fires, so it must not start again each time.
  const latest = useRef(null);
  latest.current = { open, answers };
  const done = kept.current.some((q) => q.state !== 'open');
  useEffect(() => {
    if (!done) return undefined;
    const timer = setInterval(() => {
      if (over.current) return;
      kept.current = keepQuestions(kept.current, latest.current.open, { answers: latest.current.answers, sweep: true });
      setSwept((n) => n + 1);
    }, SWEEP_MS);
    return () => clearInterval(timer);
  }, [done]);
  if (!kept.current.length) return null;
  const answered = (key, label) => {
    setAnswers((map) => new Map(map).set(key, label));
    // The button that had the focus is gone: go back to the heading, never to the next question's Allow.
    head.current?.focus();
  };
  return html`<section class="wo-questions" aria-labelledby="wo-questions-title" onPointerEnter=${() => { over.current = true; }} onPointerLeave=${() => { over.current = false; }}>
    <h3 id="wo-questions-title" ref=${head} tabIndex="-1">${open.length ? `${plural(open.length, 'question')} for you` : 'All answered'}</h3>
    <ul class="wo-questions-list">
      ${kept.current.map((entry) => html`<${Question} key=${entry.key} entry=${entry} faces=${faces} project=${project === undefined ? projectOf(projects, entry.session.project) : null} onAnswered=${answered} onChanged=${onChanged} />`)}
    </ul>
  </section>`;
}

/** One open session. The same markup is returned while nothing it shows changed, so a refresh costs nothing. */
function SessionCard({ session: s, project, faces, now }) {
  const when = relTime(s.updatedAt || s.startedAt, now);
  const trust = trustedUntil(s, now);
  const link = linkLine(s);
  const line = nowLine(s);
  const meta = stateMeta(s.status);
  const plan = (s.plan || []).join(',');
  return useMemo(() => html`<li class=${`wo-card is-${s.status}`}>
    <a class="wo-card-link" href=${sessionHref(s.id)}>
      <span class="wo-card-top"><${Waymark} kind=${meta.waymark} size=${14} /><span class="wo-card-state">${meta.word}</span>
        ${trust ? html`<span class="ws-tag wo-trust" title="Until then this session acts without asking you">Full trust until ${fmtTime(trust)}</span>` : null}
        <${PlanCairn} plan=${(s.plan || []).map((status) => ({ status, text: '' }))} /></span>
      <span class="wo-card-title">${sessionName(s)}</span>
      <span class="wo-card-now">${line}</span>
      ${link ? html`<span class="wo-card-from"><${Icon} name="route" size=${12} />${link.text}</span>` : null}
      <span class="wo-card-foot"><${AgentFace} name=${s.agentName || 'Main agent'} status=${s.status === 'working' ? 'working' : 'idle'} asking=${s.status === 'needs-you'} look=${faces === 'faces' ? 'faces' : 'none'} size=${20} quiet />
        <span>${toolName(s.tool)}</span>${project ? html`<span class="wo-in"><${ProjectMark} project=${project} />${project.name}</span>` : null}<span class="wo-when">${when}</span></span>
    </a>
  </li>`, [s.id, s.status, sessionName(s), line, s.tool, s.agentName, plan, when, trust, link?.text, project?.name, project?.color, faces]);
}

function EarlierRow({ session: s, project, now }) {
  const link = linkLine(s);
  return html`<li><a class="wo-row" href=${sessionHref(s.id)}>
    <${Waymark} kind=${stateMeta(s.status).waymark} size=${12} label=${stateMeta(s.status).word} />
    <span class="wo-row-title">${sessionName(s)}</span>
    <span class="wo-row-meta">${project ? `${project.name}, ` : ''}${toolName(s.tool)}${link ? `, ${link.text[0].toLowerCase()}${link.text.slice(1)}` : ''}</span>
    <span class="wo-when">${relTime(s.updatedAt || s.startedAt, now)}</span>
  </a></li>`;
}

/** The sessions of one group: cards, then the earlier ones as rows. `projects`: say the project on each one. */
export function SessionGroup({ active, earlier, projects = null, faces, now }) {
  const [shown, setShown] = useState(EARLIER_SHOWN);
  const rest = earlier.length - shown;
  return html`
    ${active.length ? html`<ul class="wo-cards">${active.map((s) => html`<${SessionCard} key=${s.id} session=${s} project=${projects ? projectOf(projects, s.project) : null} faces=${faces} now=${now} />`)}</ul>` : null}
    ${earlier.length ? html`<ul class="wo-rows" aria-label="Earlier sessions">${earlier.slice(0, shown).map((s) => html`<${EarlierRow} key=${s.id} session=${s} project=${projects ? projectOf(projects, s.project) : null} now=${now} />`)}</ul>` : null}
    ${rest > 0 ? html`<button type="button" class="link-btn wo-more" onClick=${() => setShown((n) => n + 40)}>Show ${rest > 40 ? '40 more' : `${rest} more`} of ${earlier.length} earlier</button>` : null}`;
}

/** <Overview sessions projects prefs onNew onAddProject onChanged listButton />: the page itself. */
export function Overview({ sessions, projects, prefs, onNew, onAddProject, onChanged, listButton }) {
  const [query, setQuery] = useState('');
  const [groupBy, setGroupBy] = useState('project');
  const now = useNow(30000);
  const model = overviewModel(sessions, projects, { groupBy, query });
  return html`<section class="ws-main wo" aria-labelledby="wo-title">
    <header class="ws-bar">
      <a class="ws-bar-back" href="#/workspace" aria-label="Back to the first screen"><${Icon} name="arrowLeft" size=${16} /></a>
      <span class="ws-bar-list">${listButton}</span>
      <div class="ws-bar-text"><h2 id="wo-title" class="ws-title">All sessions</h2>
        <p class="ws-bar-meta"><span>${plural(model.total, 'session')}, ${plural(model.projects, 'project')}, ${model.active} open</span></p></div>
      <div class="ws-bar-actions">
        ${sessions.length > 6 ? html`<label class="ws-search wo-search"><${Icon} name="search" size=${14} /><span class="sr-only">Find a session</span>
          <input class="input" type="search" value=${query} placeholder="Find a session" onInput=${(e) => setQuery(e.currentTarget.value)} /></label>` : null}
        <${Segmented} size="sm" label="Group sessions by" value=${groupBy} options=${[{ value: 'project', label: 'By project' }, { value: 'state', label: 'By state' }]} onChange=${setGroupBy} />
        <${Button} size="sm" variant="secondary" icon="plus" onClick=${onAddProject}>Add a project</${Button}>
      </div>
    </header>
    <div class="wo-scroll">
      <${Questions} sessions=${sessions} projects=${projects} faces=${prefs.faces} onChanged=${onChanged} />
      ${!sessions.length && !projects.length ? html`<${EmptyState} icon="terminal" stones=${2} title="No session yet" body=${`Your sessions appear here, whichever tool runs them. ${PROJECT_MEANING}`}
        action=${html`<${Button} variant="primary" icon="plus" onClick=${() => onNew()}>New chat</${Button}>`} />` : null}
      ${query && !model.shown ? html`<p class="wo-none">No session matches “${query}”.</p>` : null}
      ${model.groups.map((group) => html`<section key=${`${groupBy}-${group.id}`} class="wo-group">
        <header class="wo-group-head">
          ${group.project?.id
            ? html`<h3><a href=${`#/workspace/${group.id}`} title=${group.project.folder}><${ProjectMark} project=${group.project} />${group.label}</a></h3><span class="wo-group-line">${projectLine(group.project, now)}</span>
              <button type="button" class="link-btn wo-start" onClick=${() => onNew({ cwd: group.project.folder })}><${Icon} name="plus" size=${12} />New session<span class="sr-only"> in ${group.label}</span></button>`
            : html`<h3>${group.project ? html`<${ProjectMark} project=${group.project} />` : null}${group.label}</h3><span class="wo-group-line">${group.project ? 'Chats without a folder' : plural(group.active.length + group.earlier.length, 'session')}</span>`}
        </header>
        <${SessionGroup} active=${group.active} earlier=${group.earlier} projects=${groupBy === 'state' ? projects : null} faces=${prefs.faces} now=${now} />
      </section>`)}
    </div>
  </section>`;
}
