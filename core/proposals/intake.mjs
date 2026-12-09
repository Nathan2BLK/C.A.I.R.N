import { readLatestAudit } from '../audit/audit.mjs';
import { parseKey } from './config-root.mjs';
import { createContext } from './context.mjs';
import { assertNoSecret, refuse } from './guards.mjs';
import { getKind } from './kinds/index.mjs';
import { previewProposal } from './preview.mjs';
import {
  LEGACY_PROPOSAL_SCHEMA, PROPOSAL_SCHEMA, dedupeKey, listProposals, normalizeContent, pathProblem, proposalBytesHash,
  proposalContentHash, proposalExists, proposalId, readProposal, saveProposal,
} from './store.mjs';

export { assertNoSecret };

/**
 * Checks shared by intake and accept for a single draft: the kind's validation (secrets, markers,
 * for skills a valid, non-colliding name). Returns the kind's target. Kept for callers of /1.
 */
export function validateContent({ home, kind, content }) {
  const mod = getKind(kind);
  if (!mod.draft) refuse(`kind ${kind} cannot be drafted from one file`);
  const proposal = { schema: LEGACY_PROPOSAL_SCHEMA, id: null, kind, files: mod.draft({ content }), config: [] };
  return mod.validate(proposal, createContext({ home, mod, proposal, phase: 'intake' }));
}

function draftFiles(mod, { content, files }) {
  if (files !== undefined) {
    if (!Array.isArray(files)) refuse('files must be a list of { path, content }');
    return files.map((file) => ({ path: String(file?.path ?? ''), content: normalizeContent(file?.content ?? '') }));
  }
  if (content === undefined) refuse('a proposal needs content or files');
  if (!mod.draft) refuse(`kind ${mod.kind} cannot be drafted from one file; give its files`);
  return mod.draft({ content: normalizeContent(content) }).map((file) => ({ path: file.path, content: normalizeContent(file.content) }));
}

/**
 * Intake: a proposal must cite a finding from the saved audit, pass the kind's validation and
 * the secret scan. `content` builds the files of a single-file kind through its `draft`; kinds
 * with several files or config changes pass `files` and `config` ({ key, value }). The id is
 * derived from the content (paths may contain `{id}`, replaced once it is known).
 */
export function createProposal({ home, findingId, kind, content, files, config = [], author = 'audit', now = new Date() }) {
  if (!findingId) refuse('a proposal needs evidence; pass --from-audit <finding-id> from `cairn audit`');
  const audit = readLatestAudit(home);
  if (!audit) refuse('no saved audit; run `cairn audit` first, then cite one of its finding ids');
  const source = (audit.findings ?? []).find(({ id }) => id === findingId);
  if (!source) refuse(`finding ${findingId} is not in the latest audit (${audit.generated}); run \`cairn audit\` and use a current id`);
  const mod = getKind(kind);
  if (!Array.isArray(config)) refuse('config must be a list of { key, value }');
  const drafted = draftFiles(mod, { content, files });
  // Shape checks before anything is hashed: the canonical hash refuses odd paths and duplicates with its own message.
  for (const file of drafted) {
    const problem = pathProblem(file.path.split('{id}').join('00000000000000-00000000'));
    if (problem) refuse(`file ${JSON.stringify(file.path)}: ${problem}`);
  }
  if (new Set(drafted.map(({ path }) => path)).size !== drafted.length) refuse('the proposal lists the same file twice');
  const keys = config.map((change) => change?.key);
  keys.forEach((key) => parseKey(key));
  keys.forEach((key, index) => {
    if (keys.indexOf(key) !== index) refuse(`config keys "${key}" and "${key}" overlap in one proposal`);
  });
  if (config.some((change) => !change || typeof change !== 'object' || !('value' in change))) refuse('config must be a list of { key, value }');
  const seed = proposalContentHash(drafted, config);
  const id = proposalId(now, seed);
  const resolved = drafted.map((file) => ({ path: file.path.split('{id}').join(id), content: file.content }));
  const draft = {
    schema: PROPOSAL_SCHEMA, id, kind, status: 'proposed', files: resolved, config: structuredClone(config), target: null,
  };
  const target = mod.validate(draft, createContext({ home, mod, proposal: draft, phase: 'intake', now }));
  const open = listProposals(home).proposals
    .find((item) => item.kind === kind && ['proposed', 'accepted'].includes(item.status) && dedupeKey(item) === seed);
  if (open) refuse(`the same ${kind} is already ${open.status} as ${open.id}`);
  if (proposalExists(home, id)) refuse(`proposal ${id} already exists`);
  const created = now.toISOString();
  const proposal = {
    schema: PROPOSAL_SCHEMA,
    id,
    kind,
    author,
    status: 'proposed',
    created,
    decided: null,
    reverted: null,
    reason: null,
    history: [{ status: 'proposed', at: created, reason: null }],
    contentHash: proposalContentHash(resolved, config),
    bytesHash: proposalBytesHash(resolved, config),
    target: target ?? {},
    evidence: {
      findingId: source.id,
      check: source.check,
      rule: source.rule,
      severity: source.severity,
      subject: source.subject,
      message: source.message,
      evidence: source.evidence ?? {},
      audit: { generated: audit.generated, days: audit.days },
    },
    files: resolved,
    config: structuredClone(config),
    protected: false,
    checks: [],
    written: [],
  };
  // `protected` and `checks` are computed from the kind's preview, never authored.
  const descriptor = previewProposal({ home, proposal });
  proposal.protected = descriptor.protected;
  proposal.checks = descriptor.checks.map(({ name, status }) => ({ name, status }));
  const file = saveProposal(home, proposal);
  return { proposal: readProposal(home, id), file };
}
