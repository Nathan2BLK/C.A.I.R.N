import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { safeHomePath } from '../security/home-path.mjs';
import { scanText } from '../security/scan.mjs';
import { contentHash as canonicalFilesHash } from '../spec/hash.mjs';
import { parseJson } from '../fs/json.mjs';

// Proposal store. `cairn.proposal/2` is written for every new proposal; `cairn.proposal/1` files
// (one `content` string) are read, normalised in memory and, when a decision changes them, saved
// back in their own /1 shape: they are never migrated or rewritten into /2.
export const PROPOSAL_SCHEMA = 'cairn.proposal/2';
export const LEGACY_PROPOSAL_SCHEMA = 'cairn.proposal/1';
export const SUPPORTED_SCHEMAS = Object.freeze([LEGACY_PROPOSAL_SCHEMA, PROPOSAL_SCHEMA]);
export const STATUSES = Object.freeze(['proposed', 'accepted', 'rejected', 'reverted']);
const ID = /^\d{14}-[0-9a-f]{8}$/;

// Fields a /1 file does not store: derived on read, dropped on save.
const DERIVED_FOR_LEGACY = ['files', 'config', 'history', 'protected', 'author', 'checks', 'bytesHash'];
// Field a /2 file does not store: `content` is the single file's text, derived for readers of /1.
const DERIVED_FOR_V2 = ['content'];

export const proposalsDir = (home) => join(resolve(home), 'proposals');
export const normalizeContent = (text) => `${String(text).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\s+$/, '')}\n`;

/** sha256 of a string: the /1 proposal hash and the hash recorded for every written file. */
export const textHash = (text) => createHash('sha256').update(text).digest('hex');

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

const configEntries = (config) => config.map(({ key, value }) => ({ path: `config:${key}`, content: canonicalJson(value) }));

/**
 * Canonical `contentHash` of a /2 proposal: core/spec/hash.mjs over the files plus one virtual
 * file `config:<key>` (canonical JSON, sorted keys) per config change. Files are sorted by path,
 * each fed as `path\0content\0`, text normalised (LF, no BOM, no trailing whitespace).
 */
export function proposalContentHash(files = [], config = []) {
  return canonicalFilesHash([...files.map(({ path, content }) => ({ path, content })), ...configEntries(config)]);
}

/** Exact-byte companion hash: the canonical hash ignores trailing whitespace on a line, this one does not. */
export function proposalBytesHash(files = [], config = []) {
  const entries = [...files.map(({ path, content }) => ({ path, content })), ...configEntries(config)]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const hash = createHash('sha256');
  for (const { path, content } of entries) {
    hash.update(path, 'utf8');
    hash.update('\0');
    hash.update(content, 'utf8');
    hash.update('\0');
  }
  return hash.digest('hex');
}

/** The same content proposed twice, whatever the id in its paths: file paths with the id replaced by {id}. */
export function dedupeKey(proposal) {
  const files = (proposal.files ?? []).map(({ path, content }) => ({ path: path.split(proposal.id).join('{id}'), content }));
  return proposalContentHash(files, proposal.config ?? []);
}

/** Why a proposed file path is not acceptable (null when it is). */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
export function pathProblem(path) {
  if (typeof path !== 'string' || path === '') return 'empty path';
  if (path.length > 200) return 'path longer than 200 characters';
  if (/[\\\0:<>"|?*\x00-\x1f]/.test(path)) return 'path contains a backslash, colon, control character or one of < > " | ? *';
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) return 'absolute path';
  const parts = path.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return 'path has an empty, "." or ".." segment';
  if (parts.some((part) => WINDOWS_RESERVED.test(part))) return 'path uses a name Windows reserves (CON, PRN, AUX, NUL, COM1-9, LPT1-9)';
  if (parts.some((part) => /[. ]$/.test(part))) return 'a path segment ends with a dot or a space';
  return null;
}

/** Hash over what accept recorded: binds `written` (and the directories and bytes in it) to the proposal. */
export const recordHash = (proposal) => textHash(canonicalJson({ id: proposal.id, contentHash: proposal.contentHash, written: proposal.written ?? [] }));

/** null when the stored hashes match the content (and, once accepted, the undo record); otherwise the reason. */
export function integrityProblem(proposal) {
  if (proposal.schema === LEGACY_PROPOSAL_SCHEMA) {
    return typeof proposal.content === 'string' && textHash(proposal.content) === proposal.contentHash ? null : 'hash mismatch';
  }
  if (proposalContentHash(proposal.files, proposal.config) !== proposal.contentHash) return 'hash mismatch';
  if (proposalBytesHash(proposal.files, proposal.config) !== proposal.bytesHash) return 'hash mismatch (bytes)';
  if (['accepted', 'reverted'].includes(proposal.status) && proposal.recordHash !== recordHash(proposal)) return 'record hash mismatch';
  return null;
}

export const REDACTED = '[redacted: looks like a secret]';
const looksSecret = (value) => value !== null && value !== undefined && scanText(typeof value === 'string' ? value : JSON.stringify(value, null, 2)).length > 0;

/** The value, or a marker when it looks like a secret. Used wherever a value leaves the store for a screen or a CLI. */
export const redactValue = (value) => (looksSecret(value) ? REDACTED : value);

/** A copy that is safe to show: file text, config values and recorded previous values/bytes with secrets replaced. */
export function redactProposal(proposal) {
  const view = { ...proposal };
  if (typeof view.content === 'string') view.content = redactValue(view.content);
  if (Array.isArray(view.files)) view.files = view.files.map((file) => ({ ...file, content: redactValue(file.content) }));
  if (Array.isArray(view.config)) view.config = view.config.map((change) => ({ ...change, value: redactValue(change.value) }));
  if (Array.isArray(view.written)) {
    view.written = view.written.map((entry) => {
      const copy = { ...entry };
      for (const field of ['previous', 'value']) if (field in copy) copy[field] = redactValue(copy[field]);
      if (typeof copy.bytes === 'string' && looksSecret(Buffer.from(copy.bytes, 'base64').toString('utf8'))) copy.bytes = REDACTED;
      return copy;
    });
  }
  return view;
}

export function proposalId(now, hash) {
  return `${now.toISOString().replace(/[-:T]/g, '').slice(0, 14)}-${hash.slice(0, 8)}`;
}

function pathFor(home, id) {
  if (!ID.test(String(id ?? ''))) throw new Error(`Invalid proposal id: ${id}`);
  return join(proposalsDir(home), `${id}.json`);
}

function deriveHistory(p) {
  const history = [{ status: 'proposed', at: p.created ?? null, reason: null }];
  if (p.status === 'accepted' || p.status === 'reverted') history.push({ status: 'accepted', at: p.decided ?? null, reason: null });
  if (p.status === 'rejected') history.push({ status: 'rejected', at: p.decided ?? null, reason: p.reason ?? null });
  if (p.status === 'reverted') history.push({ status: 'reverted', at: p.reverted ?? null, reason: null });
  return history;
}

// The file a /1 proposal wrote, from its kind. Only the three /1 kinds exist; others have no files.
function legacyFiles(p) {
  const content = String(p.content ?? '');
  if (p.kind === 'instruction-add') return [{ path: 'instructions.md', content }];
  if (p.kind === 'note') return [{ path: `notes/${p.id}.md`, content }];
  if (p.kind === 'skill-add') return [{ path: `skills/${typeof p.target?.skill === 'string' && p.target.skill ? p.target.skill : 'unnamed'}/SKILL.md`, content }];
  return [];
}

const joinedContent = (files) => (files.length === 1 ? files[0].content : files.map(({ path, content }) => `--- ${path} ---\n${content}`).join('\n'));

/** Parsed file to the /2 view readers use. Throws for a shape that cannot be a proposal. */
export function normalizeProposal(raw, expectedId = null) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('proposal is not an object');
  if (typeof raw.id !== 'string' || !ID.test(raw.id)) throw new Error(`Invalid proposal id: ${raw.id}`);
  if (expectedId && raw.id !== expectedId) throw new Error(`proposal file ${expectedId} holds proposal ${raw.id}`);
  if (typeof raw.kind !== 'string' || !raw.kind) throw new Error('proposal has no kind');
  if (!STATUSES.includes(raw.status)) throw new Error(`proposal status "${raw.status}" is unknown`);
  if (raw.schema === LEGACY_PROPOSAL_SCHEMA) {
    return {
      ...raw,
      files: legacyFiles(raw),
      config: [],
      history: deriveHistory(raw),
      author: 'audit',
      protected: false,
      checks: [],
      written: raw.written ?? [],
    };
  }
  if (raw.schema !== PROPOSAL_SCHEMA) throw new Error(`Unsupported proposal schema: ${raw.schema} (this Cairn reads ${SUPPORTED_SCHEMAS.join(' and ')})`);
  if (!Array.isArray(raw.files)) throw new Error('proposal files must be an array');
  const seen = new Set();
  for (const file of raw.files) {
    const problem = file && typeof file.content === 'string' ? pathProblem(file.path) : 'file needs a string path and content';
    if (problem) throw new Error(`proposal file ${JSON.stringify(file?.path)}: ${problem}`);
    if (seen.has(file.path)) throw new Error(`proposal lists ${file.path} twice`);
    seen.add(file.path);
  }
  const config = raw.config ?? [];
  if (!Array.isArray(config) || config.some((change) => !change || typeof change.key !== 'string' || !('value' in change))) throw new Error('proposal config must be a list of { key, value }');
  if (typeof raw.contentHash !== 'string' || typeof raw.bytesHash !== 'string') throw new Error('proposal has no contentHash and bytesHash');
  return {
    author: 'audit',
    protected: false,
    checks: [],
    ...raw,
    config,
    written: raw.written ?? [],
    history: Array.isArray(raw.history) ? raw.history : deriveHistory(raw),
    content: joinedContent(raw.files),
  };
}

function toStored(proposal) {
  const stored = { ...proposal };
  for (const key of proposal.schema === LEGACY_PROPOSAL_SCHEMA ? DERIVED_FOR_LEGACY : DERIVED_FOR_V2) delete stored[key];
  return stored;
}

export function readProposal(home, id) {
  const path = pathFor(home, id);
  if (!existsSync(path)) throw new Error(`Unknown proposal: ${id}`);
  return normalizeProposal(parseJson(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')), id);
}

export function proposalExists(home, id) {
  return existsSync(pathFor(home, id));
}

export function saveProposal(home, proposal) {
  const path = safeHomePath(home, pathFor(home, proposal.id));
  mkdirSync(dirname(path), { recursive: true });
  const temporary = safeHomePath(home, `${path}.tmp-${process.pid}`);
  writeFileSync(temporary, `${JSON.stringify(toStored(proposal), null, 2)}\n`);
  renameSync(temporary, path);
  return path;
}

// Unreadable proposal files are listed, never skipped silently.
export function listProposals(home) {
  const directory = proposalsDir(home);
  const proposals = [];
  const unreadable = [];
  if (!existsSync(directory)) return { proposals, unreadable };
  for (const name of readdirSync(directory).filter((file) => file.endsWith('.json')).sort()) {
    try {
      proposals.push(normalizeProposal(parseJson(readFileSync(join(directory, name), 'utf8').replace(/^\uFEFF/, '')), name.slice(0, -'.json'.length)));
    } catch {
      unreadable.push(name);
    }
  }
  return { proposals, unreadable };
}
