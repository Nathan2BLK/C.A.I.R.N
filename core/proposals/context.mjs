import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, posix, relative, resolve, sep } from 'node:path';
import { personalRoot, PROPOSAL_MARKER } from '../personal/pack.mjs';
import { safeHomePath } from '../security/home-path.mjs';
import {
  CONFIG_FILE, assertJsonValue, deleteKey, getKey, keyAllowed, parseKey, readConfig, setKey, withConfigLock, writeConfig,
} from './config-root.mjs';
import { assertNoSecret, refuse } from './guards.mjs';
import { canonicalJson, redactValue, textHash } from './store.mjs';

// What a kind module gets as `ctx`: the only way to write. Every personal write goes through
// safeHomePath (no link below the Cairn home, nothing outside the personal pack); every config
// write is limited to the kind's `configKeys`; both are journalled so a failed accept is rolled
// back and revert knows exactly what to undo. A kind can only write to the root it declares.
const MAX_FILE_BYTES = 256 * 1024;
const MAX_FILES = 64;
const byteHash = (buffer) => createHash('sha256').update(buffer).digest('hex');

// The leading newline belongs to the block, so removing any block in any order restores the bytes around it.
export const block = (id, content) => `\n<!-- proposal:${id} -->\n${content}<!-- /proposal:${id} -->\n`;

export function createContext({ home, mod, proposal = null, phase = 'accept', now = new Date() }) {
  const journal = [];
  const claimed = new Set();
  // One proposal writes each file or key once: revert plans every step against the state accept left.
  const claim = (name) => {
    if (claimed.has(name)) refuse(`${name} was already written by this proposal; one proposal writes each file or config key once`);
    claimed.add(name);
  };
  const root = personalRoot(home);
  const id = proposal?.id ?? null;
  const requireRoot = (name) => {
    if (mod.writeRoot !== name) refuse(`kind ${mod.kind} writes to the ${mod.writeRoot} root, not the ${name} root`);
  };

  // Every write stays inside ~/.cairn/packs/personal (never through a link): never repo packs, never core contracts.
  function personalPath(file) {
    const path = resolve(root, file);
    const rel = relative(root, path);
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) refuse(`path ${file} is outside the personal pack`);
    return safeHomePath(home, rel, root);
  }

  // Directories mkdir would create for `path`, outermost first, relative to the Cairn home.
  function makeParent(path) {
    const missing = [];
    for (let directory = dirname(path); !existsSync(directory); directory = dirname(directory)) missing.unshift(directory);
    mkdirSync(dirname(path), { recursive: true });
    return missing.map((directory) => relative(resolve(home), directory).split(sep).join('/'));
  }

  function removeCreatedDirectories(directories = []) {
    for (const directory of [...directories].reverse()) {
      const path = safeHomePath(home, directory);
      if (existsSync(path) && readdirSync(path).length === 0) rmdirSync(path);
    }
  }

  const personal = {
    root,
    path: personalPath,
    exists: (file) => existsSync(personalPath(file)),
    read: (file) => readFileSync(personalPath(file), 'utf8'),
    createFile(file, content) {
      requireRoot('personal');
      claim(file);
      const path = personalPath(file);
      if (existsSync(path)) refuse(`${file} already exists in the personal pack`);
      const directories = makeParent(path);
      writeFileSync(path, content);
      const entry = { file, operation: 'create-file', directories, hash: textHash(content) };
      journal.push(entry);
      return entry;
    },
    appendBlock(file, content) {
      requireRoot('personal');
      if (!id) refuse('a proposal block needs a proposal id');
      // Revert rebuilds the block from the proposal's own file, so it must be that file's text.
      if (!(proposal?.files ?? []).some((item) => item.path === file && item.content === content)) refuse(`appendBlock must append the text of the proposal's own file ${file}, so that revert can find the block`);
      claim(file);
      const path = personalPath(file);
      const existed = existsSync(path);
      const previous = existed ? readFileSync(path, 'utf8') : '';
      const added = block(id, content);
      const directories = makeParent(path);
      writeFileSync(path, `${previous}${added}`);
      const entry = { file, operation: 'append-block', created: !existed, directories, hash: textHash(added) };
      journal.push(entry);
      return entry;
    },
    // The removed bytes are recorded in the entry (base64) so revert can put the file back exactly.
    removeFile(file) {
      requireRoot('personal');
      claim(file);
      const path = personalPath(file);
      if (!existsSync(path)) refuse(`${file} does not exist in the personal pack`);
      const stat = lstatSync(path);
      if (!stat.isFile()) refuse(`${file} is not a regular file`);
      if (stat.size > MAX_FILE_BYTES) refuse(`${file} is larger than ${MAX_FILE_BYTES / 1024} KiB; Cairn will not record its bytes for an undo`);
      const bytes = readFileSync(path);
      assertNoSecret(bytes.toString('utf8'), `${file} (Cairn would copy its bytes into the proposal record)`);
      rmSync(path);
      const entry = { file, operation: 'remove-file', hash: byteHash(bytes), size: bytes.length, bytes: bytes.toString('base64') };
      journal.push(entry);
      return entry;
    },
  };

  const patterns = mod.configKeys ?? [];
  const config = {
    path: () => safeHomePath(home, CONFIG_FILE),
    allows: (key) => { try { return keyAllowed(patterns, key); } catch { return false; } },
    get(key) {
      const { exists, value } = getKey(readConfig(home).data, parseKey(key));
      // A value that looks like a secret is never handed to a kind (which would put it in a preview).
      return { exists, value: exists ? redactValue(structuredClone(value)) : undefined };
    },
    set(key, value) {
      requireRoot('config');
      claim(`config key ${key}`);
      const segments = parseKey(key);
      if (!keyAllowed(patterns, key)) refuse(`config key "${key}" is not in the allowlist of kind ${mod.kind} (${patterns.join(', ') || 'none'})`);
      assertJsonValue(value, `the value for config key ${key}`);
      const { before, previous, createdParents } = withConfigLock(home, () => {
        const state = readConfig(home);
        const found = getKey(state.data, segments);
        if (found.exists) assertNoSecret(JSON.stringify(found.value, null, 2), `the current value of config key ${key}`);
        if (found.exists && canonicalJson(found.value) === canonicalJson(value)) refuse(`config key "${key}" already holds that value`);
        const kept = found.exists ? structuredClone(found.value) : null;
        const parents = setKey(state.data, segments, structuredClone(value));
        writeConfig(home, state.data, state);
        return { before: found, previous: kept, createdParents: parents };
      });
      const entry = { file: CONFIG_FILE, root: 'config', operation: 'set-key', key, existed: before.exists, previous, value, hash: textHash(canonicalJson(value)), createdParents };
      journal.push(entry);
      return entry;
    },
    unset(key) {
      requireRoot('config');
      claim(`config key ${key}`);
      const segments = parseKey(key);
      if (!keyAllowed(patterns, key)) refuse(`config key "${key}" is not in the allowlist of kind ${mod.kind} (${patterns.join(', ') || 'none'})`);
      const before = withConfigLock(home, () => {
        const state = readConfig(home);
        const found = getKey(state.data, segments);
        if (!found.exists) refuse(`config key "${key}" is not set`);
        assertNoSecret(JSON.stringify(found.value, null, 2), `the current value of config key ${key}`);
        deleteKey(state.data, segments);
        writeConfig(home, state.data, state);
        return found;
      });
      const entry = { file: CONFIG_FILE, root: 'config', operation: 'unset-key', key, existed: true, previous: structuredClone(before.value), value: null, hash: null, createdParents: [] };
      journal.push(entry);
      return entry;
    },
  };

  // Generic content gate for the files of a proposal; kinds call it from validate().
  function checkFiles(target, { allowEmpty = false } = {}) {
    const files = target.files ?? [];
    for (const { key } of target.config ?? []) {
      if (mod.writeRoot !== 'config') refuse(`kind ${mod.kind} writes to the ${mod.writeRoot} root and cannot change config key "${key}"`);
    }
    if (files.length === 0 && (target.config ?? []).length === 0 && !allowEmpty) refuse('the proposal has no files and no config changes');
    if (files.length > MAX_FILES) refuse(`the proposal lists ${files.length} files; the limit is ${MAX_FILES}`);
    if (files.length > 0 && mod.writeRoot !== 'personal') refuse(`kind ${mod.kind} writes to the ${mod.writeRoot} root and cannot carry files`);
    const single = files.length === 1;
    for (const file of files) {
      const name = single ? 'the draft' : file.path;
      if (!file.content.trim()) refuse(`${name} is empty`);
      if (file.content.includes('\0')) refuse(`${name} contains a NUL byte; proposals carry text only`);
      if (Buffer.byteLength(file.content) > MAX_FILE_BYTES) refuse(`${name} is larger than ${MAX_FILE_BYTES / 1024} KiB`);
      assertNoSecret(file.content, single ? 'content' : `content of ${file.path}`);
      if (new RegExp(PROPOSAL_MARKER.source, 'm').test(file.content)) refuse(`${single ? 'the draft' : file.path} contains a proposal marker comment`);
    }
  }

  // Generic gate for the config changes of a proposal: allowlist, plain JSON, no secret, no overlap.
  function checkConfig(target) {
    if ((target.files ?? []).length > 0 && mod.writeRoot === 'config') refuse(`kind ${mod.kind} writes to the config root and cannot carry files`);
    const keys = [];
    for (const { key, value } of target.config ?? []) {
      parseKey(key);
      if (mod.writeRoot !== 'config') refuse(`kind ${mod.kind} writes to the ${mod.writeRoot} root and cannot change config key "${key}"`);
      if (!keyAllowed(patterns, key)) refuse(`config key "${key}" is not in the allowlist of kind ${mod.kind} (${patterns.join(', ') || 'none'})`);
      assertJsonValue(value, `the value for config key ${key}`);
      for (const other of keys) {
        if (other === key || other.startsWith(`${key}.`) || key.startsWith(`${other}.`)) refuse(`config keys "${other}" and "${key}" overlap in one proposal`);
      }
      keys.push(key);
    }
  }

  // ---- undo --------------------------------------------------------------------------------

  const configProblem = (entry) => {
    if (!mod.configKeys) refuse(`kind ${entry.kind ?? 'of this proposal'} is not installed, so the config key "${entry.key}" cannot be checked against its allowlist; restore it by hand`);
    parseKey(entry.key);
    if (!keyAllowed(patterns, entry.key)) refuse(`config key "${entry.key}" is not in the allowlist of kind ${mod.kind}`);
  };

  function planConfig(entry) {
    configProblem(entry);
    const segments = parseKey(entry.key);
    if (!Array.isArray(entry.createdParents ?? []) || (entry.createdParents ?? []).some((dotted) => typeof dotted !== 'string' || !entry.key.startsWith(`${dotted}.`) || (parseKey(dotted), false))) {
      refuse(`the recorded createdParents of config key "${entry.key}" are not parents of it`);
    }
    if (entry.existed === true) assertJsonValue(entry.previous, `the recorded previous value of config key ${entry.key}`);
    if (entry.operation === 'set-key' && typeof entry.hash !== 'string') refuse(`the record of config key "${entry.key}" has no hash`);
    if (!['set-key', 'unset-key'].includes(entry.operation)) refuse(`unknown recorded operation ${entry.operation}`);
    const current = getKey(readConfig(home).data, segments);
    if (entry.operation === 'unset-key') {
      if (current.exists) refuse(`config key "${entry.key}" was set again since accept; restore it by hand`);
      return { entry, restore: true };
    }
    if (!current.exists) {
      if (entry.existed) refuse(`config key "${entry.key}" was removed since accept; restore it by hand`);
      return { entry, missing: true };
    }
    if (textHash(canonicalJson(current.value)) !== entry.hash) refuse(`config key "${entry.key}" changed since accept; restore it by hand`);
    return { entry };
  }

  // A listed directory counts only when it is a parent of the file the entry wrote (inside the pack, or `packs`
  // above it); removal then still requires it to be empty. A forged list cannot point elsewhere.
  function assertRecordedDirectories(entry) {
    const base = relative(resolve(home), root).split(sep).join('/');
    const allowed = new Set();
    for (let directory = posix.dirname(`${base}/${entry.file}`); directory && directory !== '.'; directory = posix.dirname(directory)) allowed.add(directory);
    for (const directory of entry.directories ?? []) {
      if (typeof directory !== 'string' || !allowed.has(directory)) refuse(`the recorded directory ${JSON.stringify(directory)} is not a parent of ${entry.file}; restore by hand`);
      safeHomePath(home, directory);
    }
  }

  function assertRecordedBytes(entry) {
    if (typeof entry.bytes !== 'string') refuse(`the record of ${entry.file} has no bytes`);
    const bytes = Buffer.from(entry.bytes, 'base64');
    if (bytes.toString('base64') !== entry.bytes) refuse(`the recorded bytes of ${entry.file} are not valid base64`);
    if (bytes.length > MAX_FILE_BYTES) refuse(`the recorded bytes of ${entry.file} are larger than ${MAX_FILE_BYTES / 1024} KiB`);
    if (byteHash(bytes) !== entry.hash) refuse(`the recorded bytes of ${entry.file} do not match their hash`);
    if (bytes.length !== entry.size) refuse(`the recorded size of ${entry.file} does not match its bytes`);
    assertNoSecret(bytes.toString('utf8'), `the recorded bytes of ${entry.file}`);
  }

  function planPersonal(record, entry) {
    const path = personalPath(entry.file);
    assertRecordedDirectories(entry);
    if (entry.operation === 'remove-file') {
      assertRecordedBytes(entry);
      if (!existsSync(path)) return { entry, path, restore: true };
      if (byteHash(readFileSync(path)) !== entry.hash) refuse(`${entry.file} exists again with other content since accept; restore it by hand`);
      return { entry, path, present: true };
    }
    if (!existsSync(path)) return { entry, path, missing: true };
    const text = readFileSync(path, 'utf8');
    if (entry.operation === 'create-file') {
      if (textHash(text) !== entry.hash) refuse(`${entry.file} was edited since accept; restore it by hand`);
      return { entry, path };
    }
    if (entry.operation !== 'append-block') refuse(`unknown recorded operation ${entry.operation}`);
    const source = (record.files ?? []).find(({ path: name }) => name === entry.file);
    const added = source ? block(record.id, source.content) : null;
    if (!added || textHash(added) !== entry.hash || !text.includes(added)) refuse(`the proposal block in ${entry.file} was edited or removed since accept; restore it by hand`);
    return { entry, path, next: text.replace(added, '') };
  }

  // Undo exactly what accept recorded; refuse (and change nothing) when anything it wrote changed since.
  function undo(record) {
    const written = [...(record.written ?? [])];
    const seen = [];
    for (const entry of written) {
      const name = entry.root === 'config' ? `config key ${entry.key}` : `file ${entry.file}`;
      const clash = seen.find((other) => other === name || (entry.root === 'config' && (other.startsWith(`${name}.`) || name.startsWith(`${other}.`))));
      if (clash) refuse(`the record lists ${name} twice (or overlapping with ${clash}); Cairn never writes that, so restore by hand`);
      seen.push(name);
    }
    const steps = written.reverse().map((entry) => (entry.root === 'config' ? planConfig(entry) : planPersonal(record, entry)));
    const restored = [];
    for (const step of steps) {
      const { entry } = step;
      if (entry.root === 'config') {
        if (step.missing) { restored.push({ file: entry.file, key: entry.key, result: 'already-absent' }); continue; }
        withConfigLock(home, () => {
          const state = readConfig(home);
          const segments = parseKey(entry.key);
          if (entry.existed) setKey(state.data, segments, structuredClone(entry.previous));
          else deleteKey(state.data, segments, entry.createdParents);
          writeConfig(home, state.data, state);
        });
        restored.push({ file: entry.file, key: entry.key, result: entry.existed ? 'restored' : 'removed' });
        continue;
      }
      if (entry.operation === 'remove-file') {
        if (step.present) { restored.push({ file: entry.file, result: 'already-restored' }); continue; }
        makeParent(step.path);
        writeFileSync(step.path, Buffer.from(entry.bytes, 'base64'));
        restored.push({ file: entry.file, result: 'restored' });
        continue;
      }
      if (step.missing) {
        removeCreatedDirectories(entry.directories);
        restored.push({ file: entry.file, result: 'already-absent' });
        continue;
      }
      // A file accept created goes away; a file that existed before keeps its previous bytes, even when empty.
      if (entry.operation === 'create-file' || (entry.created === true && step.next === '')) {
        rmSync(step.path, { force: true });
        removeCreatedDirectories(entry.directories);
        restored.push({ file: entry.file, result: 'removed' });
      } else {
        writeFileSync(step.path, step.next);
        restored.push({ file: entry.file, result: 'block-removed' });
      }
    }
    return { restored };
  }

  return {
    home, now, phase, id, kind: mod.kind, proposal, refuse, assertNoSecret, personal, config, checkFiles, checkConfig, undo,
    journal,
    // Undo what this context wrote so far (a failed accept); never leaves a half-applied proposal.
    rollback() {
      const written = [...journal];
      journal.length = 0;
      return undo({ id, files: proposal?.files ?? [], written });
    },
  };
}
