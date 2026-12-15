import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { KEBAB } from '../lint/definitions.mjs';
import { canonicalName, protectedNames, skillFrontmatterName, skillIdentityProblem } from '../spec/protected.mjs';

// The personal pack is the user layer: it lives in the Cairn home, never in the
// repository, and can add instructions and skills but never replace core ones.
export const PERSONAL_PACK = 'personal';
export const PERSONAL_HEADING = '## Personal rules';

// Proposal blocks in instructions.md are delimited so revert can remove exactly one.
export const PROPOSAL_MARKER = /^<!-- \/?proposal:[A-Za-z0-9-]+ -->[ \t]*\r?\n?/gm;

const read = (path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');

// `home` is the Cairn home (~/.cairn).
export function personalRoot(home) {
  return join(resolve(home), 'packs', PERSONAL_PACK);
}

// What is at a path: 'file', 'dir', 'missing', 'other' or 'unreadable'. Never throws.
function probe(path) {
  try {
    const stat = statSync(path);
    return stat.isDirectory() ? 'dir' : stat.isFile() ? 'file' : 'other';
  } catch (error) {
    return error.code === 'ENOENT' || error.code === 'ENOTDIR' ? 'missing' : 'unreadable';
  }
}

const attempt = (action, fallback) => {
  try { return action(); } catch { return fallback; }
};

// What the personal pack folder should hold at each path; anything else is reported, never thrown on.
const EXPECTED = [
  ['instructions', 'instructions.md', 'file'], ['skill', 'skills', 'dir'], ['mcp', 'mcp', 'dir'],
  ['builtins', 'builtins.json', 'file'], ['builtins', 'builtins.d', 'dir'], ['template', 'templates', 'dir'],
  ['note', 'notes', 'dir'], ['manifest', 'pack.json', 'file'],
];

/**
 * Entries of the personal pack folder that are not what their kind needs (a file where a folder
 * belongs, an unreadable folder): `{kind, path, message}`. Such a kind counts as absent, so one
 * stray file cannot crash install, doctor or check.
 */
export function personalProblems(home) {
  const root = personalRoot(home);
  const problems = [];
  for (const [kind, name, expected] of EXPECTED) {
    const found = probe(join(root, name));
    if (found === 'missing' || found === expected) continue;
    problems.push({
      kind, path: `packs/personal/${name}`,
      message: found === 'unreadable' ? `packs/personal/${name} cannot be read; the ${kind} kind is left out.` : `packs/personal/${name} is a ${found === 'dir' ? 'folder' : found === 'file' ? 'file' : 'special file'}, not a ${expected === 'dir' ? 'folder' : 'file'}; the ${kind} kind is left out.`,
    });
  }
  return problems;
}

export function personalInstructions(home) {
  const path = join(personalRoot(home), 'instructions.md');
  if (probe(path) !== 'file') return null;
  const text = attempt(() => read(path), '').replace(PROPOSAL_MARKER, '').replace(/\n{3,}/g, '\n\n').trim();
  return text || null;
}

/**
 * Personal skills, by folder. `declared` is the frontmatter name; a skill whose declared name differs
 * from its folder has an `identityProblem` (it is never rendered, and `protectedNames` looks at both).
 */
export function personalSkills(home) {
  const root = join(personalRoot(home), 'skills');
  if (probe(root) !== 'dir') return [];
  return attempt(() => readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && probe(join(root, entry.name, 'SKILL.md')) === 'file')
    .map(({ name }) => name)
    .sort((left, right) => left.localeCompare(right))
    .flatMap((name) => {
      const content = attempt(() => read(join(root, name, 'SKILL.md')), null);
      if (content === null) return [];
      return [{ name, content, pack: PERSONAL_PACK, declared: skillFrontmatterName(content), identityProblem: skillIdentityProblem(name, content) }];
    }), []);
}

export function hasPersonalPack(home) {
  return personalKinds(home).length > 0;
}

const hasJson = (directory) => probe(directory) === 'dir'
  && attempt(() => readdirSync(directory, { withFileTypes: true }).some((entry) => entry.isFile() && entry.name.endsWith('.json')), false);

/**
 * The kinds the personal pack has content for, in registry order. Every kind the registry allows in
 * the personal layer counts (instructions, skill, mcp, builtins, template, note), not only the two
 * that adapters render today, so a pack with only notes or a builtins file is not reported as empty.
 * A kind whose path is the wrong type or unreadable counts as absent (see `personalProblems`).
 */
export function personalKinds(home) {
  const root = personalRoot(home);
  const present = [];
  if (personalInstructions(home) !== null) present.push('instructions');
  if (personalSkills(home).length > 0) present.push('skill');
  if (hasJson(join(root, 'mcp'))) present.push('mcp');
  if (probe(join(root, 'builtins.json')) === 'file' || hasJson(join(root, 'builtins.d'))) present.push('builtins');
  const templates = join(root, 'templates');
  if (probe(templates) === 'dir' && attempt(() => readdirSync(templates, { withFileTypes: true }).some((entry) => entry.isDirectory()), false)) present.push('template');
  const notes = join(root, 'notes');
  if (probe(notes) === 'dir' && attempt(() => readdirSync(notes, { withFileTypes: true, recursive: true }).some((entry) => entry.isFile() && entry.name.endsWith('.md')), false)) present.push('note');
  return present;
}
// The `cairn` range the personal pack gets. Cairn writes the personal pack.json itself, so a range
// it wrote in an older version (LEGACY_PERSONAL_RANGES) is upgraded in place by `cairn install`
// (core/install/lock.mjs): the user's own rules and skills must keep loading after a major update.
export const PERSONAL_CAIRN_RANGE = '>=0.8 <2';
export const LEGACY_PERSONAL_RANGES = Object.freeze(['>=0.8 <1']);
const MANIFEST_KEYS = { instructions: ['instructions', 'instructions.md'], skill: ['skills', 'skills/'], mcp: ['mcp', 'mcp/'], builtins: ['builtins', 'builtins.json'], template: ['templates', 'templates/'], note: ['notes', 'notes/'] };

/**
 * The pack.json the personal pack gets when it has none (docs/SPEC.md, "Personal pack"): schema
 * cairn.pack/2, layer personal, `contributes` for what is there. Pure: the caller writes it.
 */
export function defaultPersonalManifest(home) {
  const root = personalRoot(home);
  const contributes = {};
  for (const kind of personalKinds(home)) {
    let [key, path] = MANIFEST_KEYS[kind];
    if (kind === 'builtins' && !existsSync(join(root, 'builtins.json'))) path = 'builtins.d/';
    contributes[key] = path;
  }
  return {
    schema: 'cairn.pack/2',
    name: PERSONAL_PACK,
    version: '0.1.0',
    cairn: PERSONAL_CAIRN_RANGE,
    layer: 'personal',
    title: 'Personal pack',
    description: 'Your accepted rules and skills; lives in your Cairn home, never in the repository.',
    contributes,
  };
}

// Personal skills that do not collide with the given core skills. Names compare case-insensitively
// (Windows folders do) and must be kebab-case; collisions, invalid names and protected names (the
// coach's skills belong to the core pack) are returned, never dropped silently.
export function personalSkillPlan(home, coreSkills) {
  const taken = new Map(coreSkills.map(({ name, pack }) => [canonicalName(name), pack]));
  const skills = [];
  const collisions = [];
  const invalid = [];
  const reserved = [];
  for (const skill of personalSkills(home)) {
    const key = canonicalName(skill.name);
    if (protectedNames('skill', [skill.name, skill.declared ?? skill.name]).length > 0) reserved.push({ name: skill.name });
    else if (skill.identityProblem || !KEBAB.test(skill.name)) invalid.push({ name: skill.name, reason: skill.identityProblem ?? 'not kebab-case' });
    else if (taken.has(key)) collisions.push({ name: skill.name, corePack: taken.get(key) });
    else {
      taken.set(key, PERSONAL_PACK);
      skills.push(skill);
    }
  }
  return { skills, collisions, invalid, reserved };
}
export function appendPersonalRules(core, addendum) {
  if (!addendum) return core;
  const section = `${PERSONAL_HEADING}\n\n${addendum}`;
  return core ? `${core}\n\n${section}` : section;
}
