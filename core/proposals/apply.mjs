import { createContext } from './context.mjs';
import { assertNoSecret, refuse } from './guards.mjs';
import { getKind } from './kinds/index.mjs';
import { previewProposal } from './preview.mjs';
import {
  PROPOSAL_SCHEMA, integrityProblem, readProposal, recordHash, saveProposal,
} from './store.mjs';

function requireStatus(proposal, expected, action) {
  if (proposal.status !== expected) refuse(`proposal ${proposal.id} is ${proposal.status}; only a ${expected} proposal can be ${action}`);
}

const history = (proposal, status, now, reason = null) => [...(proposal.history ?? []), { status, at: now.toISOString(), reason }];

// A kind may only report what went through ctx: a record that disagrees with the journal is refused.
function checkRecord(mod, record, ctx) {
  const written = record?.written;
  if (!Array.isArray(written) || written.length !== ctx.journal.length || written.some((entry, index) => entry !== ctx.journal[index])) {
    refuse(`kind ${mod.kind} reported writes that do not match the ones it made through its context`);
  }
}

// Never leave half a proposal behind: undo what this accept already wrote. If the undo itself fails, the
// original error stays first and says so; the proposal stays `proposed`.
function rollBack(ctx, error, home) {
  try {
    ctx.rollback();
  } catch (rollbackError) {
    error.message = `${error.message} (and the rollback failed: ${rollbackError.message}; check ${home})`;
  }
}

export function acceptProposal({ home, id, now = new Date() }) {
  const proposal = readProposal(home, id);
  requireStatus(proposal, 'proposed', 'accepted');
  const problem = integrityProblem(proposal);
  if (problem) refuse(`proposal ${id} content changed since intake (${problem})`);
  const mod = getKind(proposal.kind);
  const ctx = createContext({ home, mod, proposal, phase: 'accept', now });
  mod.validate(proposal, ctx);
  // Whatever blocks the preview (including a kind that cannot describe itself) blocks accept.
  const descriptor = previewProposal({ home, proposal });
  if (descriptor.blocked) refuse(descriptor.blocked.replace(/^(Error: )?Refused: /, ''));
  let record;
  try {
    record = mod.apply(proposal, ctx);
    checkRecord(mod, record, ctx);
  } catch (error) {
    // Never leave half a proposal behind: undo what this accept already wrote, then report the failure.
    rollBack(ctx, error, home);
    throw error;
  }
  const accepted = { ...proposal, status: 'accepted', decided: now.toISOString(), written: record.written, history: history(proposal, 'accepted', now) };
  if (proposal.schema === PROPOSAL_SCHEMA) accepted.recordHash = recordHash(accepted);
  try {
    saveProposal(home, accepted);
  } catch (error) {
    rollBack(ctx, error, home);
    throw error;
  }
  return { proposal: accepted, root: mod.writeRoot === 'config' ? ctx.config.path() : ctx.personal.root, writeRoot: mod.writeRoot };
}

export function rejectProposal({ home, id, reason = null, now = new Date() }) {
  const proposal = readProposal(home, id);
  requireStatus(proposal, 'proposed', 'rejected');
  if (reason) assertNoSecret(reason, 'the reason');
  const rejected = { ...proposal, status: 'rejected', decided: now.toISOString(), reason, history: history(proposal, 'rejected', now, reason) };
  saveProposal(home, rejected);
  return { proposal: rejected };
}

// Undo exactly what accept recorded. Every step is checked first (the record's own hash, the recorded bytes and
// directories, and the current state of each file or key): if anything is off, nothing changes and the proposal
// stays `accepted`. The checked steps then run one after the other, last write first. If the disk fails in the
// middle (an I/O error, not a refusal), the steps already done stay done, the proposal stays `accepted`, and the
// error is reported; look at the files named in `cairn propose show` before trying again, because a block or file
// that was already undone is then reported as edited or absent.
// Works even when the kind module is no longer installed: the record itself says what to undo
// (config keys are then refused, because their allowlist belongs to the module).
export function revertProposal({ home, id, now = new Date() }) {
  const proposal = readProposal(home, id);
  requireStatus(proposal, 'accepted', 'reverted');
  const problem = integrityProblem(proposal);
  if (problem) refuse(`proposal ${id} changed since accept (${problem}); restore it by hand`);
  const mod = getKind(proposal.kind, { optional: true });
  const ctx = createContext({ home, mod: mod ?? { kind: proposal.kind, writeRoot: null }, proposal, phase: 'revert', now });
  const result = mod ? mod.revert(proposal, ctx) : ctx.undo(proposal);
  if (!Array.isArray(result?.restored)) refuse(`kind ${proposal.kind} did not report what it restored`);
  const { restored } = result;
  const reverted = { ...proposal, status: 'reverted', reverted: now.toISOString(), restored, history: history(proposal, 'reverted', now) };
  saveProposal(home, reverted);
  return { proposal: reverted };
}
