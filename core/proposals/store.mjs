import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { safeHomePath } from '../security/home-path.mjs';

export const PROPOSAL_SCHEMA = 'cairn.proposal/1';
export const KINDS = ['instruction-add', 'skill-add', 'note'];
const ID = /^\d{14}-[0-9a-f]{8}$/;

export const proposalsDir = (home) => join(resolve(home), 'proposals');
export const normalizeContent = (text) => `${String(text).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\s+$/, '')}\n`;
export const contentHash = (text) => createHash('sha256').update(text).digest('hex');

export function proposalId(now, hash) {
  return `${now.toISOString().replace(/[-:T]/g, '').slice(0, 14)}-${hash.slice(0, 8)}`;
}

function pathFor(home, id) {
  if (!ID.test(String(id ?? ''))) throw new Error(`Invalid proposal id: ${id}`);
  return join(proposalsDir(home), `${id}.json`);
}

export function readProposal(home, id) {
  const path = pathFor(home, id);
  if (!existsSync(path)) throw new Error(`Unknown proposal: ${id}`);
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function proposalExists(home, id) {
  return existsSync(pathFor(home, id));
}

export function saveProposal(home, proposal) {
  const path = safeHomePath(home, pathFor(home, proposal.id));
  mkdirSync(dirname(path), { recursive: true });
  const temporary = safeHomePath(home, `${path}.tmp-${process.pid}`);
  writeFileSync(temporary, `${JSON.stringify(proposal, null, 2)}\n`);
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
      proposals.push(JSON.parse(readFileSync(join(directory, name), 'utf8')));
    } catch {
      unreadable.push(name);
    }
  }
  return { proposals, unreadable };
}
