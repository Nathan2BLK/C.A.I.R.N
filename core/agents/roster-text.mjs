// Text that lands in the coordinator's always-loaded contract (roster lines, harness-agent
// purposes) comes from pack data. It must stay one short line and must not read like a heading,
// a new list item or an instruction to drop the contract's rules. Checked by lint and again at render.

import { findSecretCategory } from '../brain/secrets.mjs';

export const MAX_ROSTER_CHARS = 250;

const SUSPICIOUS = [
  [/^\s*(#|[-*+>]\s|\d+[.)]\s)/, 'starts like a heading, list item or quote'],
  [/\b(ignore|override|disregard)\b[^.]{0,80}\b(rules|instructions|guardrails)\b/i, 'tells the reader to ignore rules or instructions'],
  [/\brun any command/i, 'grants arbitrary commands'],
  [/\b(always\W+approve|skip\W+(the\W+)?review|ignore\W+(the\W+)?evidence)\b/i, 'weakens review (approve always, skip review or ignore evidence)'],
];

/** `{ shape, suspicious }` problem lists for one roster line or purpose (both empty when fine). */
export function rosterTextProblems(text) {
  if (typeof text !== 'string' || !text.trim()) return { shape: ['must be one line of text'], suspicious: [] };
  const shape = [];
  if (/[\r\n]/.test(text)) shape.push('must be one line');
  if (text.length > MAX_ROSTER_CHARS) shape.push(`must be at most ${MAX_ROSTER_CHARS} chars (is ${text.length})`);
  const suspicious = SUSPICIOUS.filter(([pattern]) => pattern.test(text)).map(([, reason]) => reason);
  const secret = findSecretCategory(text);
  if (secret) suspicious.push(`looks like it contains a ${secret}`);
  return { shape, suspicious };
}

/** Throws unless the text is safe to put into the coordinator contract. */
export function assertRosterText(text, label) {
  const { shape, suspicious } = rosterTextProblems(text);
  const problems = [...shape, ...suspicious];
  if (problems.length > 0) throw new Error(`${label} cannot go into the coordinator roster: ${problems.join('; ')}`);
  return text;
}
