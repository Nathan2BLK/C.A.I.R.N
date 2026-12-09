import { PROPOSAL_SCHEMA } from '../store.mjs';

// Helpers shared by the kinds that write one file of the personal pack.

export const followUpRender = 'Run `cairn install --apply` to render the personal pack.';

/** The one file of a single-file proposal; refuses any other shape. */
export function singleFile(proposal, ctx) {
  const files = proposal.files ?? [];
  if (files.length !== 1 || (proposal.config ?? []).length > 0) ctx.refuse(`a ${proposal.kind} proposal carries exactly one file and no config change`);
  return files[0];
}

/** /2 proposals must name the exact path the kind writes; /1 paths are derived, so they match by construction. */
export function expectPath(proposal, ctx, expected) {
  if (proposal.schema !== PROPOSAL_SCHEMA) return;
  const { path } = singleFile(proposal, ctx);
  if (path !== expected) ctx.refuse(`the file ${path} is not where a ${proposal.kind} proposal writes (${expected})`);
}
