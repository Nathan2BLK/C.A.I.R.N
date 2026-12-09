import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { packSkills } from '../../adapters/skills.mjs';
import { getPacksRoot, packAgents, resolvePackSet } from '../packs.mjs';
import { PERSONAL_PACK, personalSkillPlan } from '../personal/pack.mjs';

const FRONTMATTER = /^---\n([\s\S]*?)\n---\n?/;

function splitSkill(content) {
  const text = String(content).replace(/\r\n/g, '\n');
  const header = FRONTMATTER.exec(text);
  const description = header ? /^description:\s*(.*)$/m.exec(header[1])?.[1]?.replace(/^["']|["']$/g, '') ?? '' : '';
  return { description, body: header ? text.slice(header[0].length) : text };
}

/**
 * Agents and skills of the selected packs that load, with their description and body text.
 * `installed` is false for a copy that loses to an earlier layer (or to core, for personal skills).
 */
export function inventory({ home, packs }) {
  const selection = new Set(packs);
  const resolved = resolvePackSet([...selection]);
  const items = [];
  for (const pack of [...resolved.loaded].sort()) {
    for (const agent of resolved.agents.filter((item) => item.pack === pack)) {
      items.push({
        kind: 'agent', name: agent.name, pack, installed: true,
        description: String(agent.description ?? ''), body: String(agent.contract ?? ''),
      });
    }
  }
  const core = [];
  for (const { pack, name, file, installed } of resolved.skills) {
    if (installed) core.push({ name, pack });
    items.push({ kind: 'skill', name, pack, installed, ...splitSkill(readFileSync(file, 'utf8')) });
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
  for (const entry of readdirSync(getPacksRoot(), { withFileTypes: true }).filter((item) => item.isDirectory())) {
    for (const agent of packAgents(entry.name)) agents.add(agent.name);
    for (const skill of packSkills(entry.name)) skills.add(skill.name);
  }
  return { agents, skills };
}
