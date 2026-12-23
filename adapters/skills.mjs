import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASE_PACK, getPacksRoot, readPackSkills, resolvePackSet } from '../core/packs.mjs';
import {
  PERSONAL_PACK, appendPersonalRules, personalInstructions, personalSkillPlan,
} from '../core/personal/pack.mjs';

const read = (path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');

// Every skill of one pack folder, whether or not the pack is enabled (inventory, shipped names).
export function packSkills(pack) {
  return readPackSkills(join(getPacksRoot(), pack)).skills.map(({ name, file }) => ({ name, content: read(file) }));
}

// The skills of every enabled pack that loads, in layer order (then pack id). When two packs ship a
// skill with the same name the earlier layer wins and the later copy is skipped with a finding
// (`packFindings`); two packs of one layer never both load. Every skill has one install target.
export function selectedSkills(packs) {
  return resolvePackSet([...packs]).skills
    .filter(({ installed }) => installed)
    .map(({ pack, name, file }) => ({ name, content: read(file), pack }));
}

export function skillFile(content) {
  return content.replace('\n---\n', '\n---\n\n<!-- cairn:managed-file -->\n', 1);
}

// Core skills first, then personal skills (when the personal pack is selected) that do not collide; core wins.
/** A skill only the person starts (`disable-model-invocation: true` in its front matter). */
export function isUserOnlySkill(content) {
  const head = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(String(content))?.[1] ?? '';
  return /^disable-model-invocation:\s*["']?true["']?\s*$/im.test(head);
}

export function renderedSkills(home, packs) {
  const core = selectedSkills(packs);
  if (!packs.has(PERSONAL_PACK)) return { skills: core, collisions: [], invalid: [], reserved: [] };
  const { skills, collisions, invalid, reserved } = personalSkillPlan(home, core);
  return { skills: [...core, ...skills], collisions, invalid, reserved };
}

// Base instructions (core pack) with the personal addendum appended under its own heading.
export function renderedInstructions(home, packs, core) {
  const addendum = packs.has(PERSONAL_PACK) ? personalInstructions(home) : null;
  return appendPersonalRules(packs.has(BASE_PACK) ? core : '', addendum) || null;
}
