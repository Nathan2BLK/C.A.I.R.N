import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SKILL_PACKS, packSkills } from '../../adapters/skills.mjs';
import { PERSONAL_PACK, personalSkillPlan } from '../personal/pack.mjs';

const PACKS_ROOT = fileURLToPath(new URL('../../packs/', import.meta.url));
const FRONTMATTER = /^---\n([\s\S]*?)\n---\n?/;

function splitSkill(content) {
  const text = String(content).replace(/\r\n/g, '\n');
  const header = FRONTMATTER.exec(text);
  const description = header ? /^description:\s*(.*)$/m.exec(header[1])?.[1]?.replace(/^["']|["']$/g, '') ?? '' : '';
  return { description, body: header ? text.slice(header[0].length) : text };
}

/**
 * Agents and skills of the selected packs, with their description and body text.
 * `installed` is false for a copy that loses to an earlier pack (or to core, for personal skills).
 */
export function inventory({ home, packs }) {
  const selection = new Set(packs);
  const items = [];
  for (const pack of [...selection].filter((name) => name !== PERSONAL_PACK).sort()) {
    const path = join(PACKS_ROOT, pack, 'agents.json');
    if (!existsSync(path)) continue;
    for (const agent of JSON.parse(readFileSync(path, 'utf8')).agents ?? []) {
      items.push({
        kind: 'agent', name: agent.name, pack, installed: true,
        description: String(agent.description ?? ''), body: String(agent.contract ?? ''),
      });
    }
  }
  const core = [];
  const seen = new Set();
  for (const pack of SKILL_PACKS.filter((name) => selection.has(name) && existsSync(join(PACKS_ROOT, name)))) {
    for (const skill of packSkills(pack)) {
      const installed = !seen.has(skill.name);
      seen.add(skill.name);
      if (installed) core.push({ name: skill.name, pack });
      items.push({ kind: 'skill', name: skill.name, pack, installed, ...splitSkill(skill.content) });
    }
  }
  if (selection.has(PERSONAL_PACK)) {
    const { skills, collisions } = personalSkillPlan(home, core);
    for (const skill of skills) items.push({ kind: 'skill', name: skill.name, pack: PERSONAL_PACK, installed: true, ...splitSkill(skill.content) });
    for (const { name } of collisions) {
      const content = readFileSync(join(home, 'packs', PERSONAL_PACK, 'skills', name, 'SKILL.md'), 'utf8');
      items.push({ kind: 'skill', name, pack: PERSONAL_PACK, installed: false, ...splitSkill(content) });
    }
  }
  return items;
}

export const itemKey = (item) => `${item.kind}:${item.pack}/${item.name}`;

// Every agent and skill name any shipped pack defines; the personal layer may not reuse them.
export function shippedNames() {
  const agents = new Set();
  const skills = new Set();
  for (const entry of readdirSync(PACKS_ROOT, { withFileTypes: true }).filter((item) => item.isDirectory())) {
    const path = join(PACKS_ROOT, entry.name, 'agents.json');
    if (existsSync(path)) for (const agent of JSON.parse(readFileSync(path, 'utf8')).agents ?? []) agents.add(agent.name);
    for (const skill of packSkills(entry.name)) skills.add(skill.name);
  }
  return { agents, skills };
}
