// GitHub in the Brains screens, through the GitHub CLI already on the computer (core/github/):
//   useGithub({ skip })         who is signed in, and the sign-in under way
//   <GithubConnect g />         that state in one block, with Sign in, the one-time code, Check again
//   <RepoPicker onPick />       "Choose from my GitHub": the repositories are asked for when it opens, not before
//   <BackupMaker b reload />    a private repository for a brain that has none (Backup tab)
//   makeGithubBackup(id, name)  the same, as a preview then a confirmation
import { html, useEffect, useRef, useState } from '../vendor/preact-htm.mjs';
import { action as postAction, get, githubSignIn } from '../lib/api.mjs';
import { invalidate, useResource } from '../lib/hooks.mjs';
import { connectModel, repoChoices } from '../lib/model-github.mjs';
import { confirmAction } from '../lib/ui.mjs';
import { Badge } from './badge.mjs';
import { Button, CopyButton } from './controls.mjs';
import { Icon, Waymark } from './icons.mjs';
import { Skeleton } from './states.mjs';
import { toast } from './toast.mjs';

const POLL_MS = 1500;
const GITHUB_CLI = 'https://cli.github.com';
const MARK = { loading: 'pending', in: 'ok', waiting: 'needs', out: 'needs', missing: 'needs', unreachable: 'problem' };

/** { m: connectModel(...), start(), cancel(), check(), busy } */
export function useGithub({ skip = false } = {}) {
  const gh = useResource('/api/github', { skip });
  const [signin, setSignin] = useState(null);
  const [busy, setBusy] = useState(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  // A sign-in started from another screen is picked up here.
  useEffect(() => { if (!skip) githubSignIn().then((env) => { if (alive.current) setSignin(env.data.signin); }).catch(() => {}); }, [skip]);
  const waiting = signin?.state === 'waiting';
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setInterval(async () => {
      try {
        const next = (await githubSignIn()).data.signin;
        if (next?.state === 'done') { await invalidate('/api/github'); toast({ tone: 'ok', title: 'You are signed in to GitHub' }); }
        if (alive.current) setSignin(next);
      } catch { /* the hub restarts: asked again */ }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [waiting]);
  const run = async (what, work) => {
    setBusy(what);
    try { await work(); } catch (error) { toast({ tone: 'error', title: 'That did not work', body: error.message }); }
    if (alive.current) setBusy(null);
  };
  const verb = (name) => () => run(name, async () => { const env = await githubSignIn(name); if (alive.current) setSignin(env.data.signin); });
  const failed = !gh.env && gh.status === 'error' ? { data: { gh: { installed: true, unreachable: true, hint: gh.error?.message } } } : null;
  return { m: connectModel(gh.env || failed, signin), busy, start: verb('start'), cancel: verb('cancel'), check: () => run('check', () => gh.reload()) };
}

export function GithubConnect({ g }) {
  const { m, busy } = g;
  return html`<div class="gh-connect" data-state=${m.state}>
    <${Waymark} kind=${MARK[m.state]} size=${16} />
    <div class="sgn-text">
      <p class="small muted" role="status">${m.text}</p>
      ${m.code ? html`<p class="sgn-code"><span class="small muted">Code</span> <code>${m.code}</code> <${CopyButton} text=${m.code} label="Copy the code" /></p>` : null}
    </div>
    <div class="sgn-acts">
      ${m.url ? html`<a class="btn btn-primary btn-sm" href=${m.url} target="_blank" rel="noopener noreferrer"><${Icon} name="external" size=${14} /> Open GitHub</a>` : null}
      ${m.state === 'waiting' ? html`<${Button} size="sm" variant="ghost" busy=${busy === 'cancel'} onClick=${g.cancel}>Cancel</${Button}>` : null}
      ${m.state === 'out' ? html`<${Button} size="sm" variant="primary" busy=${busy === 'start'} onClick=${g.start}>Sign in to GitHub</${Button}>` : null}
      ${m.state === 'missing' ? html`<a class="btn btn-secondary btn-sm" href=${GITHUB_CLI} target="_blank" rel="noopener noreferrer"><${Icon} name="external" size=${14} /> Get the GitHub CLI</a>` : null}
      ${m.state === 'missing' || m.state === 'unreachable' ? html`<${Button} size="sm" variant="ghost" icon="refresh" busy=${busy === 'check'} onClick=${g.check}>Check again</${Button}>` : null}
    </div>
  </div>`;
}

function RepoList({ onPick }) {
  const [st, setSt] = useState({ status: 'loading' });
  const [query, setQuery] = useState('');
  const load = () => {
    setSt({ status: 'loading' });
    get('/api/github/repos').then((env) => setSt({ status: 'ready', env }), (error) => setSt({ status: 'error', error }));
  };
  useEffect(load, []);
  if (st.status === 'loading') return html`<${Skeleton} lines=${3} label="Asking GitHub for your repositories" />`;
  if (st.status === 'error') return html`<p class="small muted" role="alert">${st.error.message} <button type="button" class="link-btn" onClick=${load}>Try again</button></p>`;
  const c = repoChoices(st.env, query);
  return html`<div class="gh-repos">
    <label class="sr-only" for="gh-repos-find">Find a repository</label>
    <input id="gh-repos-find" class="input" type="search" value=${query} placeholder="Find a repository" spellcheck="false" autocomplete="off" maxlength="100"
      onInput=${(e) => setQuery(e.currentTarget.value)} onKeyDown=${(e) => { if (e.key === 'Enter') e.preventDefault(); }} />
    ${c.empty ? html`<p class="small muted" role="status">${c.empty}</p>` : html`<ul class="gh-repo-list" aria-label="Your repositories, last changed first">
      ${c.rows.map((r) => html`<li key=${r.name}><button type="button" class="gh-repo" onClick=${() => onPick(r)}>
        <span class="gh-repo-name">${r.name}</span>
        ${r.tags.map((tag) => html`<${Badge} tone=${tag === 'Public' ? 'warn' : 'neutral'}>${tag}</${Badge}>`)}
        ${r.when ? html`<span class="faint small">${r.when}</span>` : null}
      </button></li>`)}
    </ul>`}
    ${c.note ? html`<p class="faint small">${c.note}</p>` : null}
  </div>`;
}

/** A button that opens the person's own repositories; `onPick({ name, tags })` gets the chosen one. */
export function RepoPicker({ onPick }) {
  const [open, setOpen] = useState(false);
  const g = useGithub({ skip: !open });
  return html`<div class="gh-picker">
    <${Button} size="sm" variant="secondary" icon=${open ? 'chevronDown' : 'chevronRight'} aria-expanded=${String(open)} onClick=${() => setOpen(!open)}>Choose from my GitHub</${Button}>
    ${open ? html`<div class="gh-panel">
      <${GithubConnect} g=${g} />
      ${g.m.state === 'in' ? html`<${RepoList} onPick=${(r) => { setOpen(false); onPick(r); }} />` : null}
    </div>` : null}
  </div>`;
}

/** Preview (nothing is made), then the confirmation that makes the private repository and ties the brain to it. */
export async function makeGithubBackup(id, name) {
  const params = { id, create: true, ...(name ? { name } : {}) };
  await postAction('brain-remote', { ...params, preview: true });
  return confirmAction({ action: 'brain-remote', params, title: 'Make a private repository', verb: 'Make it and tie the brain', tone: 'primary', invalidates: ['/api/brain/', '/api/install', '/api/github'] });
}

/** Backup tab of a brain with no remote: GitHub's private repository, made from here. */
export function BackupMaker({ b, reload }) {
  const g = useGithub();
  const [name, setName] = useState(b.id === 'own' ? 'my-brain' : b.id);
  const [error, setError] = useState(null);
  const make = async (e) => {
    e.preventDefault();
    setError(null);
    try { await makeGithubBackup(b.id, name.trim()); reload(); } catch (err) { setError(err.message || 'The repository could not be prepared.'); }
  };
  return html`<section class="gh-panel" aria-labelledby="gh-make-title">
    <h2 id="gh-make-title" class="brain-h2">Back it up to a private GitHub repository</h2>
    <${GithubConnect} g=${g} />
    ${g.m.state === 'in' ? html`<form class="gh-make" onSubmit=${make} noValidate>
      <label class="field-label" for="gh-make-name">Repository name</label>
      <div class="vault-row">
        <input id="gh-make-name" class="input" type="text" value=${name} spellcheck="false" autocomplete="off" maxlength="100" aria-describedby="gh-make-help" aria-invalid=${error ? 'true' : undefined}
          onInput=${(e) => { setName(e.currentTarget.value); setError(null); }} />
        <${Button} variant="primary" icon="plus" disabled=${!name.trim()} onClick=${make}>Make it for me…</${Button}>
      </div>
      <p id="gh-make-help" class="faint small">Private and empty, in the account ${g.m.login}. You see what will happen first, and none of your notes leave this computer at this step.</p>
      ${error ? html`<p class="field-error small" role="alert">${error}</p>` : null}
    </form>` : null}
  </section>`;
}
