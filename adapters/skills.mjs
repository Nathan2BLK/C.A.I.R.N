import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PERSONAL_PACK, appendPersonalRules, personalInstructions, personalSkillPlan,
} from '../core/personal/pack.mjs';

const packsRoot = fileURLToPath(new URL('../packs/', import.meta.url));

// Skill packs in precedence order. When two enabled packs ship a skill with the
// same name, the first pack wins and later copies are skipped, so every skill
// has exactly one install target.
export const SKILL_PACKS = ['brain-skill', 'team', 'example-org'];

const read = (path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');

export function packSkills(pack) {
  const root = join(packsRoot, pack);
  if (existsSync(join(root, 'SKILL.md'))) return [{ name: 'cairn', content: read(join(root, 'SKILL.md')) }];
  const skills = join(root, 'skills');
  if (!existsSync(skills)) return [];
  return readdirSync(skills, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(skills, entry.name, 'SKILL.md')))
    .map(({ name }) => name)
    .sort((left, right) => left.localeCompare(right))
    .map((name) => ({ name, content: read(join(skills, name, 'SKILL.md')) }));
}

export function selectedSkills(packs) {
  const seen = new Set();
  const selected = [];
  for (const pack of SKILL_PACKS.filter((name) => packs.has(name))) {
    for (const skill of packSkills(pack)) {
      if (seen.has(skill.name)) continue;
      seen.add(skill.name);
      selected.push({ ...skill, pack });
    }
  }
  return selected;
}

export function skillFile(content) {
  return content.replace('\n---\n', '\n---\n\n<!-- cairn:managed-file -->\n', 1);
}

// Core skills first, then personal skills (when the personal pack is selected) that do not collide; core wins.
export function renderedSkills(home, packs) {
  const core = selectedSkills(packs);
  if (!packs.has(PERSONAL_PACK)) return { skills: core, collisions: [], invalid: [] };
  const { skills, collisions, invalid } = personalSkillPlan(home, core);
  return { skills: [...core, ...skills], collisions, invalid };
}

// Core instructions (team pack) with the personal addendum appended under its own heading.
export function renderedInstructions(home, packs, core) {
  const addendum = packs.has(PERSONAL_PACK) ? personalInstructions(home) : null;
  return appendPersonalRules(packs.has('team') ? core : '', addendum) || null;
}
