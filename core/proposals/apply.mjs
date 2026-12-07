import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { personalRoot } from '../personal/pack.mjs';
import { safeHomePath } from '../security/home-path.mjs';
import { assertNoSecret, validateContent } from './intake.mjs';
import { contentHash, readProposal, saveProposal } from './store.mjs';

const refuse = (message) => { throw new Error(`Refused: ${message}`); };

// Every write stays inside ~/.cairn/packs/personal (never through a link): never repo packs, never core contracts.
function personalPath(home, file) {
  const root = personalRoot(home);
  const path = resolve(root, file);
  const rel = relative(root, path);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) refuse(`path ${file} is outside the personal pack`);
  return safeHomePath(home, rel, root);
}

// Directories mkdir would create for `path`, outermost first, relative to the Cairn home.
function missingDirectories(home, path) {
  const missing = [];
  for (let directory = dirname(path); !existsSync(directory); directory = dirname(directory)) missing.unshift(directory);
  return missing.map((directory) => relative(resolve(home), directory).split(sep).join('/'));
}

function makeParent(home, path) {
  const directories = missingDirectories(home, path);
  mkdirSync(dirname(path), { recursive: true });
  return directories;
}

// The leading newline belongs to the block, so removing any block in any order restores the bytes around it.
const block = (id, content) => `\n<!-- proposal:${id} -->\n${content}<!-- /proposal:${id} -->\n`;

function requireStatus(proposal, expected, action) {
  if (proposal.status !== expected) refuse(`proposal ${proposal.id} is ${proposal.status}; only a ${expected} proposal can be ${action}`);
}

export function acceptProposal({ home, id, now = new Date() }) {
  const proposal = readProposal(home, id);
  requireStatus(proposal, 'proposed', 'accepted');
  if (contentHash(proposal.content) !== proposal.contentHash) refuse(`proposal ${id} content changed since intake (hash mismatch)`);
  const validated = validateContent({ home, kind: proposal.kind, content: proposal.content });
  const written = [];
  if (proposal.kind === 'instruction-add') {
    const file = 'instructions.md';
    const path = personalPath(home, file);
    const existed = existsSync(path);
    const previous = existed ? readFileSync(path, 'utf8') : '';
    const added = block(id, proposal.content);
    const directories = makeParent(home, path);
    writeFileSync(path, `${previous}${added}`);
    written.push({ file, operation: 'append-block', created: !existed, directories, hash: contentHash(added) });
  } else {
    // The skill folder comes from the validated content (covered by contentHash), never from the stored target alone.
    if (proposal.kind === 'skill-add' && proposal.target?.skill !== validated.skill) {
      refuse(`proposal ${id} targets skill "${proposal.target?.skill}" but its content names "${validated.skill}"`);
    }
    const file = proposal.kind === 'skill-add' ? `skills/${validated.skill}/SKILL.md` : `notes/${id}.md`;
    const path = personalPath(home, file);
    if (existsSync(path)) refuse(`${file} already exists in the personal pack`);
    const directories = makeParent(home, path);
    writeFileSync(path, proposal.content);
    written.push({ file, operation: 'create-file', directories, hash: contentHash(proposal.content) });
  }
  const accepted = { ...proposal, status: 'accepted', decided: now.toISOString(), written };
  saveProposal(home, accepted);
  return { proposal: accepted, root: personalRoot(home) };
}

export function rejectProposal({ home, id, reason = null, now = new Date() }) {
  const proposal = readProposal(home, id);
  requireStatus(proposal, 'proposed', 'rejected');
  if (reason) assertNoSecret(reason, 'the reason');
  const rejected = { ...proposal, status: 'rejected', decided: now.toISOString(), reason };
  saveProposal(home, rejected);
  return { proposal: rejected };
}

// Remove only the directories accept recorded as created, innermost first, and only while empty.
function removeCreatedDirectories(home, directories = []) {
  for (const directory of [...directories].reverse()) {
    const path = safeHomePath(home, directory);
    if (existsSync(path) && readdirSync(path).length === 0) rmdirSync(path);
  }
}

// Undo exactly what accept recorded; refuse (and change nothing) when a written file was edited since.
export function revertProposal({ home, id, now = new Date() }) {
  const proposal = readProposal(home, id);
  requireStatus(proposal, 'accepted', 'reverted');
  const steps = [...proposal.written].reverse().map((entry) => {
    const path = personalPath(home, entry.file);
    for (const directory of entry.directories ?? []) safeHomePath(home, directory);
    if (!existsSync(path)) return { entry, path, missing: true };
    const text = readFileSync(path, 'utf8');
    if (entry.operation === 'create-file') {
      if (contentHash(text) !== entry.hash) refuse(`${entry.file} was edited since accept; restore it by hand`);
      return { entry, path };
    }
    const added = block(id, proposal.content);
    if (contentHash(added) !== entry.hash || !text.includes(added)) refuse(`the proposal block in ${entry.file} was edited or removed since accept; restore it by hand`);
    return { entry, path, next: text.replace(added, '') };
  });
  const restored = [];
  for (const step of steps) {
    if (step.missing) {
      removeCreatedDirectories(home, step.entry.directories);
      restored.push({ file: step.entry.file, result: 'already-absent' });
      continue;
    }
    // A file accept created goes away; a file that existed before keeps its previous bytes, even when empty.
    if (step.entry.operation === 'create-file' || (step.entry.created === true && step.next === '')) {
      rmSync(step.path, { force: true });
      removeCreatedDirectories(home, step.entry.directories);
      restored.push({ file: step.entry.file, result: 'removed' });
    } else {
      writeFileSync(step.path, step.next);
      restored.push({ file: step.entry.file, result: 'block-removed' });
    }
  }
  const reverted = { ...proposal, status: 'reverted', reverted: now.toISOString(), restored };
  saveProposal(home, reverted);
  return { proposal: reverted };
}