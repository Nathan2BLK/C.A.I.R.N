import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const packsRoot = fileURLToPath(new URL('../packs/', import.meta.url));

// Skill packs in precedence order. When two enabled packs ship a skill with the
// same name, the first pack wins and later copies are skipped, so every skill
// has exactly one install target.
const SKILL_PACKS = ['brain-skill', 'team', 'example-org'];

const read = (path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');

function packSkills(pack) {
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
