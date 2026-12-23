// Projects of the Workspace. One meaning, everywhere: a project is a folder, and everything your sessions did in it.
// So nothing has to be created: a folder a session works in is a project. What a person adds to it (a name, a
// colour, a folder with no session yet) is kept in <Cairn home>/workspace/projects.json; the folder itself is
// never written to. A session on a separate copy belongs to the folder it was copied from (`source`), and a chat
// without a folder belongs to no project.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withFileLock, writeFileAtomic } from '../fs/atomic.mjs';
import { parseJson } from '../fs/json.mjs';

export const PROJECT_ID = /^pr-[a-f0-9]{12}$/;
export const PROJECT_COLORS = Object.freeze(['lichen', 'tarn', 'heather', 'ochre', 'slate', 'quartz']);
export const MAX_PROJECT_NAME = 60;
export const MAX_KEPT_PROJECTS = 300;

/** The folder of the person a session works for, or null for a chat without one. */
export function projectFolder(session) {
  if (!session || session.scratch) return null;
  const folder = session.source ?? session.cwd;
  return typeof folder === 'string' && folder ? folder : null;
}

/** The same folder always gets the same id: separators and, on Windows and macOS, case do not matter. */
export function projectId(folder, platform = process.platform) {
  let key = String(folder).replace(/[\\/]+$/, '') || String(folder);
  if (platform === 'win32') key = key.replace(/\//g, '\\');
  if (platform === 'win32' || platform === 'darwin') key = key.toLowerCase();
  return `pr-${createHash('sha256').update(key).digest('hex').slice(0, 12)}`;
}

const baseName = (folder) => String(folder).replace(/[\\/]+$/, '').split(/[\\/]/).pop() || String(folder);
const parentName = (folder) => String(folder).replace(/[\\/]+$/, '').split(/[\\/]/).slice(-2, -1)[0] || '';
const colorOf = (id) => PROJECT_COLORS[parseInt(id.slice(3, 9), 16) % PROJECT_COLORS.length];

/** A name as kept: one line, trimmed, at most MAX_PROJECT_NAME characters; '' when there is nothing left. */
export const cleanName = (name) => (typeof name === 'string' ? name.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_PROJECT_NAME) : '');

export class ProjectStore {
  constructor({ cairnHome, platform = process.platform, now = () => new Date() }) {
    this.path = join(cairnHome, 'workspace', 'projects.json');
    this.platform = platform;
    this.now = now;
  }

  /** What the person set, by project id. An unreadable file reads as nothing set; it is replaced on the next change only. */
  kept() {
    let value = null;
    try { value = parseJson(readFileSync(this.path, 'utf8')); } catch { return new Map(); }
    const rows = Array.isArray(value?.projects) ? value.projects : [];
    return new Map(rows.filter((row) => row && typeof row.folder === 'string' && PROJECT_ID.test(row.id)).map((row) => [row.id, {
      id: row.id, folder: row.folder, name: cleanName(row.name) || null, color: PROJECT_COLORS.includes(row.color) ? row.color : null, addedAt: typeof row.addedAt === 'string' ? row.addedAt : null,
    }]));
  }

  #change(edit) {
    return withFileLock(this.path, () => {
      const kept = this.kept();
      const result = edit(kept);
      writeFileAtomic(this.path, `${JSON.stringify({ schema: 'cairn.workspace-projects/1', projects: [...kept.values()].slice(-MAX_KEPT_PROJECTS) }, null, 1)}\n`, { mode: 0o600 });
      return result;
    });
  }

  /** Keep a name, a colour or both for a folder. `null` takes one off again. */
  save(folder, { name, color } = {}) {
    const id = projectId(folder, this.platform);
    this.#change((kept) => {
      const row = kept.get(id) ?? { id, folder, name: null, color: null, addedAt: this.now().toISOString() };
      if (name !== undefined) row.name = cleanName(name) || null;
      if (color !== undefined) row.color = color;
      kept.set(id, row);
    });
    return id;
  }

  /** Forget what was set. The folder and its sessions stay; a project with sessions therefore stays listed. */
  forget(id) { return this.#change((kept) => kept.delete(id)); }

  /**
   * Every project: the folders sessions worked in and the ones added by hand, most recently used first.
   * @returns {Array<{ id, folder, name, named, color, sessions, live, needs, lastAt }>}
   */
  list(sessions = []) {
    const kept = this.kept();
    const out = new Map();
    for (const row of kept.values()) out.set(row.id, { id: row.id, folder: row.folder, sessions: 0, live: 0, needs: 0, lastAt: row.addedAt });
    for (const session of sessions) {
      const folder = projectFolder(session);
      if (!folder) continue;
      const id = projectId(folder, this.platform);
      const row = out.get(id) ?? { id, folder, sessions: 0, live: 0, needs: 0, lastAt: null };
      row.sessions += 1;
      if (session.live) row.live += 1;
      if (session.live && session.status === 'needs-you') row.needs += 1;
      const at = session.updatedAt || session.startedAt || null;
      if (at && (!row.lastAt || at > row.lastAt)) row.lastAt = at;
      out.set(id, row);
    }
    const rows = [...out.values()].map((row) => {
      const mine = kept.get(row.id);
      return { ...row, name: mine?.name ?? baseName(row.folder), named: Boolean(mine?.name), added: Boolean(mine), color: mine?.color ?? colorOf(row.id) };
    });
    // Two folders of the same name are told apart by the folder above them.
    const seen = new Map();
    for (const row of rows) seen.set(row.name.toLowerCase(), (seen.get(row.name.toLowerCase()) ?? 0) + 1);
    for (const row of rows) if (!row.named && seen.get(row.name.toLowerCase()) > 1 && parentName(row.folder)) row.name = `${row.name} (${parentName(row.folder)})`;
    return rows.sort((a, b) => String(b.lastAt ?? '').localeCompare(String(a.lastAt ?? '')) || a.name.localeCompare(b.name));
  }
}
