// One project of the Workspace: a folder, and everything your sessions did in it. Its open questions, its sessions,
// its creations; its name and colour are the person's, the folder itself is never written to.
import { html, useState } from '../vendor/preact-htm.mjs';
import { workspaceRequest } from '../lib/api.mjs';
import { creationsKey, overviewModel, PROJECT_MEANING, projectLine } from '../lib/model-ws-projects.mjs';
import { useNow } from '../lib/hooks.mjs';
import { Button, CopyButton, Field } from './controls.mjs';
import { Dialog } from './overlay.mjs';
import { EmptyState } from './states.mjs';
import { Icon } from './icons.mjs';
import { toast } from './toast.mjs';
import { Creations } from './ws-creations.mjs';
import { FolderPicker } from './ws-draft.mjs';
import { ProjectMark, Questions, SessionGroup } from './ws-overview.mjs';

const COLORS = [['lichen', 'Lichen'], ['tarn', 'Lake blue'], ['heather', 'Heather'], ['ochre', 'Ochre'], ['slate', 'Slate'], ['quartz', 'Quartz']];

async function send(path, body, failed) {
  try { return (await workspaceRequest(path, body)).data; } catch (error) { toast({ tone: 'error', title: failed, body: error.message }); return null; }
}

/** Pick a folder; it becomes a project before any session works in it. */
export function AddProject({ onClose, onAdded, recent = [] }) {
  const add = async (folder) => {
    const data = folder ? await send('/api/workspace/projects', { folder }, 'The project was not added') : null;
    if (data) onAdded(data.project);
  };
  return html`<${Dialog} open title="Add a project" description=${`${PROJECT_MEANING} Pick the folder.`} onClose=${onClose}>
    <${FolderPicker} draft=${{ cwd: '', folders: recent, setCwd: add }} close=${onClose} startAt="" verb="Add" />
  </${Dialog}>`;
}

function EditProject({ project, onClose, onChanged }) {
  const [name, setName] = useState(project.name);
  const [color, setColor] = useState(project.color);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    // Only what changed is kept: an untouched name goes on following the folder's.
    const body = { ...(name.trim() !== project.name ? { name } : {}), ...(color !== project.color ? { color } : {}) };
    const done = Object.keys(body).length ? await send(`/api/workspace/projects/${project.id}/edit`, body, 'The project was not changed') : true;
    setBusy(false);
    if (done) { onChanged(); onClose(); }
  };
  const forget = async () => {
    const done = await send(`/api/workspace/projects/${project.id}/remove`, {}, 'That did not work');
    if (!done) return;
    onChanged(); onClose();
    if (done.removed) location.hash = '#/workspace/all';
  };
  return html`<${Dialog} open title="Name and colour" description="Only how Cairn shows it. The folder keeps its name." onClose=${onClose}
    footer=${html`${project.added ? html`<${Button} variant="ghost" onClick=${forget}>${project.sessions ? 'Back to the folder’s name' : 'Take off the list'}</${Button}>` : null}
      <${Button} variant="primary" busy=${busy} disabled=${!name.trim()} onClick=${save}>Save</${Button}>`}>
    <${Field} label="Name" id="wp-name"><input id="wp-name" class="input" maxlength="60" value=${name} onInput=${(e) => setName(e.currentTarget.value)} onKeyDown=${(e) => { if (e.key === 'Enter' && name.trim()) save(); }} /></${Field}>
    <fieldset class="wp-colors"><legend>Colour</legend>
      ${COLORS.map(([value, label]) => html`<label key=${value} class=${value === color ? 'is-on' : ''}><input type="radio" name="wp-color" class="sr-only" checked=${value === color} onChange=${() => setColor(value)} /><${ProjectMark} project=${{ color: value }} />${label}</label>`)}
    </fieldset>
  </${Dialog}>`;
}

export function ProjectView({ project, tab = 'sessions', sessions, projects, prefs, onNew, onChanged, listButton }) {
  const [editing, setEditing] = useState(false);
  const now = useNow(30000);
  const mine = sessions.filter((s) => s.project === project.id);
  const { active, earlier } = overviewModel(mine, [project]).groups[0];
  const href = (name) => `#/workspace/${project.id}${name === 'sessions' ? '' : `?tab=${name}`}`;
  return html`<section class="ws-main wo" aria-labelledby="wp-title">
    <header class="ws-bar">
      <a class="ws-bar-back" href="#/workspace/all" aria-label="All sessions"><${Icon} name="arrowLeft" size=${16} /></a>
      <span class="ws-bar-list">${listButton}</span>
      <div class="ws-bar-text"><h2 id="wp-title" class="ws-title wp-title"><${ProjectMark} project=${project} />${project.name}</h2>
        <p class="ws-bar-meta"><span class="code" title=${project.folder}>${project.folder}</span><span>${projectLine(project, now)}</span></p></div>
      <div class="ws-bar-actions">
        <${CopyButton} text=${project.folder} label="Copy the path" variant="ghost" />
        <${Button} size="sm" variant="ghost" icon="edit" onClick=${() => setEditing(true)}>Name and colour</${Button}>
        <${Button} size="sm" variant="primary" icon="plus" onClick=${() => onNew({ cwd: project.folder })}>New session here</${Button}>
      </div>
    </header>
    <nav class="wp-tabs" aria-label=${`Parts of ${project.name}`}>
      <a href=${href('sessions')} aria-current=${tab === 'sessions' ? 'page' : undefined}>Sessions<span class="ws-count">${mine.length}</span></a>
      <a href=${href('creations')} aria-current=${tab === 'creations' ? 'page' : undefined}>Creations</a>
    </nav>
    <div class="wo-scroll">
      <${Questions} key=${project.id} sessions=${sessions} projects=${projects} project=${project.id} faces=${prefs.faces} onChanged=${onChanged} />
      ${tab === 'creations' ? html`<${Creations} key=${project.id} project=${project.id} refresh=${creationsKey(mine)} />`
        : mine.length ? html`<${SessionGroup} key=${project.id} active=${active} earlier=${earlier} faces=${prefs.faces} now=${now} />`
          : html`<${EmptyState} icon="terminal" stones=${1} title="No session here yet" body="Start one: the agents read this folder, and change it when you allow it." />`}
    </div>
    ${editing ? html`<${EditProject} project=${project} onClose=${() => setEditing(false)} onChanged=${onChanged} />` : null}
  </section>`;
}

/** Every creation, of every project and chat. */
export function CreationsView({ sessions, listButton }) {
  return html`<section class="ws-main wo" aria-labelledby="wc-title">
    <header class="ws-bar">
      <a class="ws-bar-back" href="#/workspace/all" aria-label="All sessions"><${Icon} name="arrowLeft" size=${16} /></a>
      <span class="ws-bar-list">${listButton}</span>
      <div class="ws-bar-text"><h2 id="wc-title" class="ws-title">Creations</h2><p class="ws-bar-meta"><span>What your sessions made or changed, newest first</span></p></div>
    </header>
    <div class="wo-scroll"><${Creations} refresh=${creationsKey(sessions)} /></div>
  </section>`;
}
