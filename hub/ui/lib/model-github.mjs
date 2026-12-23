// What the screens say about GitHub: who is signed in, the sign-in under way and the repositories to choose
// from (GET /api/github, /api/github/signin, /api/github/repos). Pure, tested in node.
import { relTime } from './format.mjs';

const SHOWN = 30;

/**
 * Where the GitHub account stands. state: 'loading', 'in' (login), 'waiting' (code, url), 'out', 'missing'
 * (no GitHub CLI) or 'unreachable'; `text` is the line to show.
 */
export function connectModel(env, signin) {
  const gh = env && env.data && env.data.gh;
  if (signin && signin.state === 'waiting') {
    return { state: 'waiting', code: signin.code, url: signin.url,
      text: signin.code ? 'Open GitHub’s page, type this code and accept. This line updates by itself.' : 'Asking GitHub for a code…' };
  }
  if (!gh) return { state: 'loading', text: 'Asking the GitHub CLI who is signed in…' };
  if (gh.signedIn) return { state: 'in', login: gh.login, text: `Signed in to GitHub as ${gh.login}, through the GitHub CLI on this computer.` };
  if (!gh.installed) return { state: 'missing', text: 'This needs the GitHub CLI (gh), a free program made by GitHub. It keeps the sign-in; Cairn never sees your password or token.' };
  if (gh.unreachable) return { state: 'unreachable', text: gh.hint || 'GitHub could not be reached.' };
  return { state: 'out', text: signin && signin.state === 'failed' ? `The sign-in did not finish. ${signin.message || ''}`.trim()
    : 'You are not signed in to GitHub on this computer. The GitHub CLI signs you in on GitHub’s own page; Cairn never sees your password or token.' };
}

/** The repositories to choose from, filtered by every word typed: { rows: [{ name, tags, when }], note, empty }. */
export function repoChoices(env, query, { now = new Date() } = {}) {
  const { repos = [], more = false } = (env && env.data) || {};
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  const found = repos.filter((r) => words.every((w) => r.name.toLowerCase().includes(w)));
  const rows = found.slice(0, SHOWN).map((r) => ({
    name: r.name,
    tags: [r.private ? 'Private' : 'Public', ...(r.archived ? ['Archived'] : r.canPush === false ? ['Read only'] : [])],
    when: r.pushedAt ? relTime(r.pushedAt, now) : null,
  }));
  const older = 'These are the 100 repositories changed last. If yours is older, type the name in the field above.';
  return {
    rows,
    note: [found.length > SHOWN ? `${found.length - SHOWN} more: type a few letters to find one.` : '', more ? older : ''].filter(Boolean).join(' ') || null,
    empty: found.length ? null : repos.length ? `No repository matches “${String(query).trim()}”.` : 'This GitHub account has no repository yet.',
  };
}

/** Can Cairn make the private repository of this brain (brainsModel row)? One you edit here, with no remote yet. */
export function canMakeBackup(b) {
  return Boolean(b && b.reachable && b.editable && b.editable.card && b.sync && !b.sync.remote && !b.sync.repository);
}
