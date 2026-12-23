// Creations: what the Workspace's sessions produced, as things a person can open. Two sources, both facts:
//  - the edits a tool reported as done (`tool.call` of kind edit, then `tool.update` completed);
//  - for a chat without a folder, the files in the chat's own folder, which only its agents write to.
// A file made by a command in a project folder is not reported by any tool, so it is not listed: the screen says so.
// Documents, pages, tables, pictures, diagrams and slides are one creation each; the other files a session
// changed (code, settings) are one creation together. Nothing is copied: a creation is the file where it is.
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { open as openFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { writeFileAtomic } from '../fs/atomic.mjs';
import { parseJson } from '../fs/json.mjs';
import { isInside, realPathOf } from '../security/real-path.mjs';
import { redactSecrets } from '../security/secrets.mjs';

export const CREATION_ID = /^cr-[a-f0-9]{16}$/;
export const CREATION_KINDS = Object.freeze(['document', 'page', 'table', 'picture', 'diagram', 'slides', 'code']);
export const MAX_FILES_PER_SESSION = 500;
export const MAX_CHAT_FILES = 200;
export const MAX_PREVIEW_TEXT = 200_000;
export const MAX_PREVIEW_PICTURE = 5 * 1024 * 1024;
const EXCERPT_BYTES = 2048;
const DEFAULT_LIMIT = 60;
const MAX_LIMIT = 300;

const KIND_OF = new Map(Object.entries({
  document: ['.md', '.markdown', '.txt', '.pdf', '.docx', '.odt', '.rtf'],
  page: ['.html', '.htm'],
  table: ['.csv', '.tsv', '.xlsx', '.ods'],
  picture: ['.png', '.jpg', '.jpeg', '.gif', '.webp'],
  diagram: ['.svg', '.mmd', '.mermaid', '.drawio', '.excalidraw', '.puml'],
  slides: ['.pptx', '.odp', '.key'],
}).flatMap(([kind, list]) => list.map((ext) => [ext, kind])));
const PICTURE_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
const TEXT_EXT = new Set(['.md', '.markdown', '.txt', '.html', '.htm', '.csv', '.tsv', '.mmd', '.mermaid', '.puml', '.svg']);
const TEXT_AS = { '.md': 'markdown', '.markdown': 'markdown', '.csv': 'table', '.tsv': 'table' };

export const creationKind = (path) => KIND_OF.get(extname(String(path)).toLowerCase()) ?? 'code';

/** True when the tool said the file did not exist before. Without that word a creation is "changed", never a guess. */
const saysNew = (name, title, output) => (name === 'Write' && /^File created successfully/i.test(String(output ?? ''))) || /^(create|creating|created)\b/i.test(String(title ?? ''));

/** Collects the finished edits of a session from its events, in any order they are fed. */
export function editCollector(cwd) {
  const calls = new Map();
  const files = new Map();
  return {
    add(event) {
      if (event?.type === 'tool.call' && event.kind === 'edit') calls.set(event.id, { name: event.name, title: event.title, paths: event.locations ?? [] });
      else if (event?.type !== 'tool.update' && event?.type !== 'tool.call') return;
      const call = calls.get(event.id);
      if (!call) return;
      if (Array.isArray(event.locations) && event.locations.length) call.paths = event.locations;
      if (event.status !== 'completed') return;
      for (const raw of call.paths) {
        if (typeof raw !== 'string' || !raw || raw.includes('\0')) continue;
        const path = isAbsolute(raw) ? resolve(raw) : resolve(cwd ?? '.', raw);
        const before = files.get(path);
        files.set(path, { path, isNew: before?.isNew || (!before && saysNew(call.name, call.title, event.output)), at: event.at ?? before?.at ?? null });
      }
    },
    list: () => [...files.values()].slice(-MAX_FILES_PER_SESSION),
  };
}

/** The finished edits in a session's log. Only the lines that can hold one are parsed: logs reach 50 MB. */
async function editsOfLog(path, cwd) {
  const edits = editCollector(cwd);
  try {
    const lines = createInterface({ input: createReadStream(path, 'utf8'), crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line.includes('"tool.call"') && !line.includes('"tool.update"')) continue;
      try { edits.add(parseJson(line)); } catch { /* a line cut by a crash */ }
    }
  } catch { /* no log: nothing to list */ }
  return edits.list();
}

/** The files in a chat's own folder, three levels deep, links and hidden files left out. */
function chatFiles(root) {
  const out = [];
  const visit = (dir, depth) => {
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (out.length >= MAX_CHAT_FILES) return;
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.isSymbolicLink()) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { if (depth < 3) visit(path, depth + 1); continue; }
      if (!entry.isFile()) continue;
      try { out.push({ path, isNew: true, at: lstatSync(path).mtime.toISOString() }); } catch { /* gone meanwhile */ }
    }
  };
  visit(root, 1);
  return out;
}

async function readHead(path, bytes) {
  const file = await openFile(path, 'r');
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(bytes), 0, bytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally { await file.close(); }
}

const isText = (buffer) => !buffer.includes(0);
const idOf = (text) => `cr-${createHash('sha256').update(text).digest('hex').slice(0, 16)}`;

export class CreationIndex {
  /**
   * sessions(): the rows of the manager's list; logPath(id): a session's log.
   * What a log holds is kept in <Cairn home>/workspace/creations.json by session and last event, so a log is read once.
   */
  constructor({ cairnHome, sessions, logPath, projectOf }) {
    this.cachePath = join(cairnHome, 'workspace', 'creations.json');
    this.sessions = sessions;
    this.logPath = logPath;
    this.projectOf = projectOf;
    this.cache = null;
    this.known = new Map(); // creation id -> creation, from the last listing
  }

  #readCache() {
    if (this.cache) return this.cache;
    this.cache = new Map();
    try {
      const value = parseJson(readFileSync(this.cachePath, 'utf8'));
      if (value?.schema === 'cairn.workspace-creations/1') for (const [id, row] of Object.entries(value.sessions ?? {})) if (Number.isFinite(row?.seq) && Array.isArray(row.files)) this.cache.set(id, row);
    } catch { /* first time, or unreadable: read the logs again */ }
    return this.cache;
  }

  async #filesOf(session) {
    const cache = this.#readCache();
    const hit = cache.get(session.id);
    if (hit && hit.seq === session.lastSeq) return hit.files;
    const files = await editsOfLog(this.logPath(session.id), session.cwd);
    cache.set(session.id, { seq: session.lastSeq ?? 0, files });
    this.dirty = true;
    return files;
  }

  #saveCache(ids) {
    const cache = this.#readCache(); // not read yet when no session exists
    for (const id of cache.keys()) if (!ids.has(id)) { cache.delete(id); this.dirty = true; }
    if (!this.dirty) return;
    this.dirty = false;
    try { writeFileAtomic(this.cachePath, `${JSON.stringify({ schema: 'cairn.workspace-creations/1', sessions: Object.fromEntries(this.cache) })}\n`, { mode: 0o600 }); } catch { /* read-only home: read again next time */ }
  }

  /** One listing at a time; callers that arrive meanwhile share it. */
  #all() {
    this.running ??= this.#build().finally(() => { this.running = null; });
    return this.running;
  }

  async #build() {
    const rows = this.sessions();
    const byPath = new Map();
    const code = [];
    let outside = 0;
    for (const session of rows) {
      if (!session.cwd) continue;
      // Many long sessions: let the hub answer other requests in between.
      await new Promise((next) => { setImmediate(next); });
      const copyRoot = realPathOf(session.cwd) ?? session.cwd;
      const reported = await this.#filesOf(session);
      const files = new Map(reported.map((file) => [file.path, file]));
      if (session.scratch) for (const file of chatFiles(copyRoot)) if (!files.has(file.path)) files.set(file.path, file);
      const who = { id: session.id, name: session.toolTitle || session.title || 'New session', tool: session.tool };
      const others = [];
      // A session on a separate copy: once its work is brought back and the copy removed, a file it made lives
      // at the same place in the person's folder (`source`). It is then shown from there instead of going missing.
      const home = session.place === 'copy' && session.source ? realPathOf(session.source) : null;
      for (const file of files.values()) {
        // Decided on real paths, so a link in the folder cannot show a file from elsewhere.
        let real = realPathOf(file.path) ?? file.path;
        if (!isInside(copyRoot, real)) { outside += 1; continue; }
        let root = copyRoot;
        if (home && !existsSync(real)) {
          const there = realPathOf(join(home, relative(copyRoot, real)));
          if (there && isInside(home, there) && existsSync(there)) { real = there; root = home; }
        }
        const kind = creationKind(real);
        if (kind === 'code') { others.push({ rel: relative(root, real).replace(/\\/g, '/'), isNew: file.isNew, at: file.at }); continue; }
        const before = byPath.get(real);
        if (before) {
          if (!before.sessions.some((s) => s.id === who.id)) before.sessions.push(who);
          before.isNew ||= file.isNew;
          if (String(file.at ?? '') > String(before.at ?? '')) { before.at = file.at; before.sessions.sort((a, b) => Number(b.id === who.id) - Number(a.id === who.id)); }
          continue;
        }
        byPath.set(real, { id: idOf(real), kind, path: real, root, name: basename(real), rel: relative(root, real).replace(/\\/g, '/'), project: this.projectOf(session), isNew: file.isNew, at: file.at, sessions: [who] });
      }
      if (others.length) {
        const at = others.reduce((last, file) => (String(file.at ?? '') > last ? String(file.at) : last), '') || null;
        code.push({ id: idOf(`code:${session.id}`), kind: 'code', path: null, root: copyRoot, name: who.name, rel: null, project: this.projectOf(session), isNew: false, at, sessions: [who],
          files: others.map((file) => ({ rel: file.rel, isNew: file.isNew })) });
      }
    }
    this.#saveCache(new Set(rows.map((row) => row.id)));
    const all = [...byPath.values(), ...code].sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')));
    this.known = new Map(all.map((creation) => [creation.id, creation]));
    return { all, outside };
  }

  /**
   * Creations, newest first. `project`: a project id, 'none' for chats without a folder; `session`: one session's.
   * `counts` is by kind before the `kind` filter, so tabs can show it; `outside` counts files left out because they
   * are not in the folder of their session.
   */
  async list({ project = null, session = null, kind = null, limit = DEFAULT_LIMIT } = {}) {
    const { all, outside } = await this.#all();
    const scope = all.filter((c) => (!project || (project === 'none' ? !c.project : c.project === project)) && (!session || c.sessions.some((s) => s.id === session)));
    const counts = {};
    for (const creation of scope) counts[creation.kind] = (counts[creation.kind] ?? 0) + 1;
    const picked = kind ? scope.filter((c) => c.kind === kind) : scope;
    const shown = picked.slice(0, Math.min(MAX_LIMIT, Math.max(1, limit)));
    return { creations: await Promise.all(shown.map((c) => this.#card(c))), total: picked.length, counts, outside: project || session ? null : outside };
  }

  async #card(creation) {
    const { path, root, ...card } = creation;
    if (creation.kind === 'code') return { ...card, files: card.files.slice(0, 40), fileCount: card.files.length, missing: false };
    const ext = extname(path).toLowerCase();
    let size = null; let excerpt = null; let missing = false;
    try {
      // A file swapped for a link since the listing shows nothing, not even its first lines.
      if (!isInside(root, realPathOf(path) ?? '')) throw new Error('moved');
      size = statSync(path).size;
      if (TEXT_EXT.has(ext) && ext !== '.svg') {
        const head = await readHead(path, EXCERPT_BYTES);
        if (isText(head)) excerpt = redactSecrets(head.toString('utf8').replace(/\uFFFD+$/, '')).text;
      }
    } catch { missing = true; }
    return { ...card, size, excerpt, missing, picture: !missing && ext in PICTURE_MIME && size <= MAX_PREVIEW_PICTURE };
  }

  /** A deleted session leaves nothing behind here either. */
  forget(sessionId) {
    if (!this.#readCache().delete(sessionId)) return;
    this.dirty = true;
    this.known.clear();
    this.#saveCache(new Set(this.cache.keys()));
  }

  async #find(id) {
    let creation = this.known.get(id);
    if (!creation) { await this.#all(); creation = this.known.get(id); }
    return creation ?? null;
  }

  /**
   * The file behind a creation, checked again at this moment: still there, a plain file, really inside the
   * folder of its session. Only files listed as creations can be asked for: a request never names a path.
   */
  async file(id) {
    const creation = await this.#find(id);
    if (!creation || !creation.path) return null;
    const real = realPathOf(creation.path);
    let stat = null;
    try { stat = real ? statSync(real) : null; } catch { stat = null; }
    if (!stat?.isFile() || !isInside(creation.root, real)) return { creation, path: null, size: null };
    return { creation, path: real, size: stat.size };
  }

  /** What the screen shows of one creation: text (secret-like values masked), a picture, or why there is nothing to show. */
  async read(id) {
    const found = await this.file(id);
    if (!found) return null;
    const { creation, path, size } = found;
    const card = await this.#card(creation);
    if (!path) return { creation: { ...card, missing: true }, content: { as: 'none', why: 'missing' } };
    const ext = extname(path).toLowerCase();
    if (ext in PICTURE_MIME) {
      if (size > MAX_PREVIEW_PICTURE) return { creation: card, content: { as: 'none', why: 'large' } };
      return { creation: card, content: { as: 'picture', data: `data:${PICTURE_MIME[ext]};base64,${(await readHead(path, size)).toString('base64')}` } };
    }
    if (!TEXT_EXT.has(ext)) return { creation: card, content: { as: 'none', why: 'format' } };
    const head = await readHead(path, Math.min(size, MAX_PREVIEW_TEXT));
    if (!isText(head)) return { creation: card, content: { as: 'none', why: 'format' } };
    const { text, count } = redactSecrets(head.toString('utf8'));
    return { creation: card, content: { as: TEXT_AS[ext] ?? 'text', text, cut: size > MAX_PREVIEW_TEXT, masked: count, separator: ext === '.tsv' ? '\t' : ',' } };
  }
}
