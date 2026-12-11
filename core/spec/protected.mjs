// Names only the base pack (`core`) may define (docs/SPEC.md, "Coach protection"). Protected: changes
// need a code-owner review. The coach reviews proposals before they change anyone's install, so no
// other pack, no personal skill and no overlay may define, replace or shadow it. A pack that tries is
// skipped whole (fail closed) and `cairn lint` reports `coach-protected` as an error.
export const PROTECTED_OWNER = 'core';
export const PROTECTED_AGENTS = Object.freeze(['coach']);
export const PROTECTED_SKILLS = Object.freeze(['proposal-review']);
// Kinds that would modify another pack's agent instead of adding one; none is loaded yet, and a
// protected name in one of them is refused as soon as the kind exists.
export const OVERLAY_KINDS = Object.freeze(['agent-overlay', 'agent-declare']);

// Agent and skill names are kebab-case ASCII. Anything else (case variants, Unicode look-alikes,
// trailing dots or spaces that NTFS ignores) is refused at load, never compared loosely.
export const NAME_GRAMMAR = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * The key every name comparison uses: NFKC, format, control and combining characters removed,
 * lower case, trailing dots and spaces dropped (Windows ignores them). `Coach`, `coach\u200b`,
 * `coach.`, fullwidth `ｃoach` and `coach\u0301` all give `coach`. Cyrillic look-alikes do not
 * normalise; the grammar above refuses them.
 */
export function canonicalName(name) {
  return String(name).normalize('NFKC').replace(/[\p{Cf}\p{Cc}\p{M}]/gu, '').replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/gu, '-').toLowerCase().replace(/[\s.]+$/u, '').replace(/^\s+/u, '');
}

/** The protected names among `names` of `kind` ('agent' | 'skill'), compared by canonical name. */
export function protectedNames(kind, names) {
  const list = kind === 'agent' ? PROTECTED_AGENTS : kind === 'skill' ? PROTECTED_SKILLS : [];
  return [...names].filter((name) => list.includes(canonicalName(name)));
}

/** The `name:` of a SKILL.md frontmatter, or null. A skill's identity is this name, and it must equal its folder. */
export function skillFrontmatterName(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(text).replace(/^\uFEFF/, ''));
  const pair = match ? /^name:[ \t]*(.*)$/m.exec(match[1]) : null;
  return pair ? pair[1].trim().replace(/^["']|["']$/g, '') : null;
}

/** Why a skill folder and its SKILL.md text disagree about identity, or null. */
export function skillIdentityProblem(folder, text) {
  const declared = skillFrontmatterName(text);
  if (!NAME_GRAMMAR.test(folder)) return `skill folder ${JSON.stringify(folder)} is not a kebab-case name`;
  if (declared !== null && declared !== '' && declared !== folder) return `skill folder ${folder} declares name ${JSON.stringify(declared)}; the name must equal the folder`;
  return null;
}