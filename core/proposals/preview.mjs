import { createContext } from './context.mjs';
import { composeDescriptor } from './descriptor.mjs';
import { getKind } from './kinds/index.mjs';
import { integrityProblem, readProposal, redactProposal } from './store.mjs';

/**
 * `protected` and `checks` are computed, never read from disk: a stored value is only a snapshot
 * taken at intake and is overwritten here. A kind that cannot be described fails closed (protected).
 */
export function annotateProposal({ home, proposal }) {
  try {
    const descriptor = previewProposal({ home, proposal });
    return { ...proposal, protected: descriptor.protected, checks: descriptor.checks.map(({ name, status }) => ({ name, status })) };
  } catch {
    return { ...proposal, protected: true, checks: [{ name: 'preview', status: 'fail' }] };
  }
}

/** What readers (CLI, hub) may show: recomputed protected/checks, and no secret in any text or value. */
export const viewProposal = ({ home, proposal }) => redactProposal(annotateProposal({ home, proposal }));

/**
 * The frozen preview descriptor of a proposal (see descriptor.mjs): what it would change, which
 * files and keys it touches, whether it is protected, and how it is undone. Reads and validates;
 * writes nothing. A proposal that cannot be applied still gets a descriptor, with `blocked` set.
 */
export function previewProposal({ home, id, proposal = readProposal(home, id) }) {
  const mod = getKind(proposal.kind);
  const ctx = createContext({ home, mod, proposal, phase: 'preview' });
  const checks = [{ name: 'schema', status: 'pass', detail: proposal.schema }];
  let blocked = null;
  const problem = integrityProblem(proposal);
  checks.push({ name: 'content-hash', status: problem ? 'fail' : 'pass', detail: problem });
  if (problem) blocked = `proposal ${proposal.id} content changed since intake (${problem})`;
  if (proposal.status !== 'proposed') {
    checks.push({ name: 'validate', status: 'skipped', detail: `proposal is ${proposal.status}` });
  } else {
    try {
      mod.validate(proposal, ctx);
      checks.push({ name: 'validate', status: 'pass', detail: null });
    } catch (error) {
      checks.push({ name: 'validate', status: 'fail', detail: error.message });
      blocked ??= error.message;
    }
  }
  let body;
  try {
    body = mod.preview(proposal, ctx);
  } catch (error) {
    body = { summary: `${mod.title}: cannot be described`, changes: [], undo: 'Nothing was written.' };
    blocked ??= error.message;
  }
  return composeDescriptor({ mod, proposal, body, blocked, checks });
}
