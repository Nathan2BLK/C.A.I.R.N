// The candidate: ONE new definition under test, added to the `cairn` profile to make the `candidate` arm.
//
//   skill        a SKILL.md, or the folder that holds it (only SKILL.md is rendered by the adapters)
//   agent        a Markdown file with front matter (name, description, and optionally tools, roster, tier) whose
//                body is the contract, or an agents.json entry as a .json file. The coordinator may dispatch it
//                (it joins the roster); the entry agent of the session stays the same in both arms.
//   instruction  a Markdown file with one rule per line (a leading "-" is fine): added to the personal rules
//
// Nothing here is written by hand: the candidate is read into the same draft `cairn new` builds, checked with
// the same definition lint (`core/author/check.mjs`, which uses `core/lint/definitions.mjs`) and then saved
// into a throw-away Cairn home through `saveDraft`, so the adapters render it exactly as they would render a
// definition you created. An invalid candidate (a lint error, a name Cairn already ships) is refused; its
// warnings are listed and recorded, never hidden.
import { createHash } from 'node:crypto';
import { lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { agentDraft, skillDraft } from '../author/build.mjs';
import { checkDraft } from '../author/check.mjs';
import { authorContext } from '../author/context.mjs';
import { saveDraft } from '../author/save.mjs';
import { parseJson } from '../fs/json.mjs';
import { skillFrontmatter } from '../lint/definitions.mjs';

export const CANDIDATE_PACK = 'experiment-candidate';
export const MAX_CANDIDATE_BYTES = 64 * 1024;
export const MAX_RULES = 10;

export class CandidateError extends Error {}

const clean = (text) => String(text).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const list = (value) => String(value ?? '').replace(/^\[|\]$/g, '').split(',').map((item) => item.trim().replace(/^["']|["']$/g, '')).filter(Boolean);

function readRegularFile(path) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new CandidateError(`${basename(path)} is not a regular file (links are not followed).`);
  if (stat.size > MAX_CANDIDATE_BYTES) throw new CandidateError(`${basename(path)} is larger than ${MAX_CANDIDATE_BYTES} bytes.`);
  return clean(readFileSync(path, 'utf8'));
}

/**
 * Read a candidate path into its drafts. Throws CandidateError with the reason when it is not one of the forms above.
 * @returns {{ kind: 'skill'|'agent'|'instruction', name: string, drafts: Array<{ kind: 'skill'|'agent'|'rule', draft: object }>, sha256: string, notes: string[] }}
 */
export function readCandidate(input) {
  const path = resolve(String(input ?? ''));
  let stat;
  try { stat = lstatSync(path); } catch { throw new CandidateError(`No candidate at ${input}.`); }
  if (stat.isSymbolicLink()) throw new CandidateError('The candidate is a link; give the real file or folder.');
  const notes = [];
  let file = path;
  if (stat.isDirectory()) {
    const skill = join(path, 'SKILL.md');
    let found = false;
    try { found = lstatSync(skill).isFile(); } catch { found = false; }
    if (!found) throw new CandidateError(`A candidate folder must hold a SKILL.md (a skill). ${basename(path)}/ does not.`);
    const others = readdirSync(path).filter((name) => name !== 'SKILL.md');
    if (others.length) notes.push(`only SKILL.md is rendered; ${others.length} other file(s) in the folder are not part of the candidate: ${others.slice(0, 5).join(', ')}`);
    file = skill;
  }
  const text = readRegularFile(file);
  const sha256 = createHash('sha256').update(text).digest('hex');
  const name = basename(file).toLowerCase();
  const ext = extname(name);
  if (name === 'skill.md') {
    const draft = skillDraft(text);
    if (!draft.name) throw new CandidateError('SKILL.md has no name in its front matter.');
    return { kind: 'skill', name: draft.name, drafts: [{ kind: 'skill', draft }], sha256, notes };
  }
  if (ext === '.json') {
    let value;
    try { value = parseJson(text); } catch (error) { throw new CandidateError(`${basename(file)} is not valid JSON: ${error.message}`); }
    const entry = Array.isArray(value?.agents) ? (value.agents.length === 1 ? value.agents[0] : null) : value;
    if (!entry || typeof entry !== 'object' || typeof entry.name !== 'string' || typeof entry.contract !== 'string') {
      throw new CandidateError('A JSON candidate is one agents.json entry ({ name, description, tools, roster, contract }), or { "agents": [one entry] }.');
    }
    return { kind: 'agent', name: entry.name, drafts: [{ kind: 'agent', draft: agentDraft(entry) }], sha256, notes };
  }
  if (!['.md', '.markdown', '.txt'].includes(ext)) throw new CandidateError(`Do not know what ${basename(file)} is: a candidate is a skill (SKILL.md or its folder), an agent (.md with front matter, or .json) or instructions (.md, one rule per line).`);
  const meta = skillFrontmatter(text) ?? {};
  if (meta.name && meta.description) {
    const contract = text.replace(/^---\n[\s\S]*?\n---\n?/, '').trim();
    const roster = /^false$/i.test(String(meta.roster ?? '')) ? false : (meta.roster ?? meta.description);
    const draft = { name: meta.name, description: meta.description, roster, tier: meta.tier || 'standard', tools: list(meta.tools), contract };
    return { kind: 'agent', name: meta.name, drafts: [{ kind: 'agent', draft }], sha256, notes };
  }
  const rules = text.split('\n').map((line) => line.trim().replace(/^[-*+]\s+/, '')).filter((line) => line && !line.startsWith('#'));
  if (!rules.length) throw new CandidateError(`${basename(file)} has no rule: write one rule per line.`);
  if (rules.length > MAX_RULES) throw new CandidateError(`${basename(file)} has ${rules.length} rules; a candidate is ONE change (at most ${MAX_RULES} lines of one rule set). Split it, or move a procedure into a skill.`);
  return { kind: 'instruction', name: basename(file), drafts: rules.map((line) => ({ kind: 'rule', draft: { text: line } })), sha256, notes };
}

const targetOf = (kind) => (kind === 'agent' ? { kind: 'pack', pack: CANDIDATE_PACK } : { kind: 'personal' });

/**
 * The candidate checked with Cairn's own definition lint, in a throw-away Cairn home (so names are compared with
 * what Cairn ships, never with your own definitions).
 * @returns {{ kind, name, sha256, notes: string[], errors: string[], warnings: string[] }} errors refuse the candidate
 */
export function checkCandidate(input) {
  const candidate = readCandidate(input);
  const home = mkdtempSync(join(tmpdir(), 'cairn-eval-cand-'));
  try {
    const context = authorContext({ home });
    const errors = [];
    const warnings = [];
    for (const { kind, draft } of candidate.drafts) {
      const verdict = checkDraft({ kind, draft, context, target: targetOf(kind) });
      for (const finding of verdict.findings) {
        const line = `${finding.rule}${finding.field ? ` (${finding.field})` : ''}: ${finding.message}`;
        if (finding.severity === 'error') errors.push(line);
        else if (finding.severity === 'warn') warnings.push(line);
      }
    }
    return { kind: candidate.kind, name: candidate.name, sha256: candidate.sha256, notes: candidate.notes, errors, warnings };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

/** Save the candidate into the Cairn home `home` (a throw-away one) the way `cairn new` would. */
export function stageCandidate({ home, input }) {
  const candidate = readCandidate(input);
  for (const { kind, draft } of candidate.drafts) saveDraft({ home, kind, draft, target: targetOf(kind), publish: true });
  return { kind: candidate.kind, name: candidate.name, sha256: candidate.sha256 };
}
