import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readLatestAudit } from '../audit/audit.mjs';
import { shippedNames } from '../audit/inventory.mjs';
import { KEBAB } from '../lint/definitions.mjs';
import { PROPOSAL_MARKER, personalRoot } from '../personal/pack.mjs';
import { scanText } from '../security/scan.mjs';
import {
  KINDS, PROPOSAL_SCHEMA, contentHash, listProposals, normalizeContent, proposalExists, proposalId, saveProposal,
} from './store.mjs';

const refuse = (message) => { throw new Error(`Refused: ${message}`); };

export function assertNoSecret(text, label = 'content') {
  const found = scanText(text);
  if (found.length > 0) {
    const categories = [...new Set(found.map(({ category }) => category))].join(', ');
    refuse(`${label} looks like it contains a secret (${categories}, line ${found.map(({ line }) => line).join(', ')}). Remove it or reference where it is stored.`);
  }
}

function skillMeta(content) {
  const header = /^---\n([\s\S]*?)\n---\n/.exec(content);
  const field = (name) => (header ? new RegExp(`^${name}:\\s*(.*)$`, 'm').exec(header[1])?.[1]?.trim().replace(/^["']|["']$/g, '') : undefined);
  return { name: field('name'), description: field('description') };
}

// Checks shared by intake and accept: secrets, markers, and for skills a valid,
// non-colliding name. The personal layer can add, never replace.
export function validateContent({ home, kind, content }) {
  if (!KINDS.includes(kind)) refuse(`unknown kind "${kind}" (expected ${KINDS.join(', ')})`);
  if (!content.trim()) refuse('the draft is empty');
  assertNoSecret(content);
  if (new RegExp(PROPOSAL_MARKER.source, 'm').test(content)) refuse('the draft contains a proposal marker comment');
  if (kind !== 'skill-add') return {};
  const { name, description } = skillMeta(content);
  if (!name || !KEBAB.test(name)) refuse('a skill-add draft needs SKILL.md frontmatter with a kebab-case name');
  if (!description) refuse(`skill "${name}" has no description in its frontmatter`);
  if (shippedNames().skills.has(name)) refuse(`skill "${name}" collides with a core skill; the personal layer can add skills, never replace them`);
  if (existsSync(join(personalRoot(home), 'skills', name))) refuse(`personal skill "${name}" already exists`);
  return { skill: name };
}

/** Intake: a proposal must cite a finding from the saved audit and pass the secret scan. */
export function createProposal({ home, findingId, kind, content, now = new Date() }) {
  if (!findingId) refuse('a proposal needs evidence; pass --from-audit <finding-id> from `cairn audit`');
  const audit = readLatestAudit(home);
  if (!audit) refuse('no saved audit; run `cairn audit` first, then cite one of its finding ids');
  const source = (audit.findings ?? []).find(({ id }) => id === findingId);
  if (!source) refuse(`finding ${findingId} is not in the latest audit (${audit.generated}); run \`cairn audit\` and use a current id`);
  const text = normalizeContent(content);
  const target = validateContent({ home, kind, content: text });
  const hash = contentHash(text);
  const open = listProposals(home).proposals
    .find((item) => item.contentHash === hash && item.kind === kind && ['proposed', 'accepted'].includes(item.status));
  if (open) refuse(`the same ${kind} is already ${open.status} as ${open.id}`);
  const id = proposalId(now, hash);
  if (proposalExists(home, id)) refuse(`proposal ${id} already exists`);
  const proposal = {
    schema: PROPOSAL_SCHEMA,
    id,
    kind,
    status: 'proposed',
    created: now.toISOString(),
    decided: null,
    reverted: null,
    reason: null,
    contentHash: hash,
    target,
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
    content: text,
    written: [],
  };
  const file = saveProposal(home, proposal);
  return { proposal, file };
}
