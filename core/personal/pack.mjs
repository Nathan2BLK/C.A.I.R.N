import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { KEBAB } from '../lint/definitions.mjs';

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

export function personalInstructions(home) {
  const path = join(personalRoot(home), 'instructions.md');
  if (!existsSync(path)) return null;
  const text = read(path).replace(PROPOSAL_MARKER, '').replace(/\n{3,}/g, '\n\n').trim();
  return text || null;
}

export function personalSkills(home) {
  const root = join(personalRoot(home), 'skills');
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(root, entry.name, 'SKILL.md')))
    .map(({ name }) => name)
    .sort((left, right) => left.localeCompare(right))
    .map((name) => ({ name, content: read(join(root, name, 'SKILL.md')), pack: PERSONAL_PACK }));
}

export function hasPersonalPack(home) {
  return personalInstructions(home) !== null || personalSkills(home).length > 0;
}

// Personal skills that do not collide with the given core skills. Names compare case-insensitively
// (Windows folders do) and must be kebab-case; collisions and invalid names are returned, never dropped silently.
export function personalSkillPlan(home, coreSkills) {
  const taken = new Map(coreSkills.map(({ name, pack }) => [name.toLowerCase(), pack]));
  const skills = [];
  const collisions = [];
  const invalid = [];
  for (const skill of personalSkills(home)) {
    const key = skill.name.toLowerCase();
    if (!KEBAB.test(skill.name)) invalid.push({ name: skill.name });
    else if (taken.has(key)) collisions.push({ name: skill.name, corePack: taken.get(key) });
    else {
      taken.set(key, PERSONAL_PACK);
      skills.push(skill);
    }
  }
  return { skills, collisions, invalid };
}

export function appendPersonalRules(core, addendum) {
  if (!addendum) return core;
  const section = `${PERSONAL_HEADING}\n\n${addendum}`;
  return core ? `${core}\n\n${section}` : section;
}
