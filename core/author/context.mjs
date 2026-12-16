// What is installed now, as the creation flow needs it: the names already taken (agents, skills, modes,
// pack ids), the descriptions a new skill must not look like, the MCP servers an agent may ask for, and
// how many words the always-loaded parts use today. Read once per check or save.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { countWords } from '../check/budget.mjs';
import { packArtifacts, readPackRecords, resolvePackSet, installPackNames, withPacksHome, selectedMcpServers, getPacksRoot } from '../packs.mjs';
import { PERSONAL_PACK, personalInstructions, personalRoot, personalSkills } from '../personal/pack.mjs';
import { renderableAgent } from '../agents/roster.mjs';
import { skillFrontmatter } from '../lint/definitions.mjs';
import { canonicalName } from '../spec/protected.mjs';
import { cairnHome } from '../install/state.mjs';
import { shippedTemplateIds } from '../brain/templates/registry.mjs';

/** The folder of the user's own packs: <Cairn home>/workshop. Nothing in it loads until it is added. */
export const workshopRoot = (home) => join(cairnHome(home), 'workshop');

const readText = (path) => readFileSync(path, 'utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n');
const safe = (action, fallback) => { try { return action(); } catch { return fallback; } };

/** The packs in the workshop: `{ id, dir }` for every folder with a pack.json. */
export function workshopPacks(home) {
  const root = workshopRoot(home);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && existsSync(join(root, entry.name, 'pack.json')))
    .map(({ name }) => ({ id: name, dir: join(root, name) }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

const skillListWords = (name, content) => {
  const meta = skillFrontmatter(content) ?? {};
  if (/^true$/i.test(String(meta['disable-model-invocation'] ?? ''))) return 0;
  return countWords(`${name} ${meta.description ?? ''}`);
};

/**
 * The installed state the checks compare a draft against. `taken.<kind>` maps a canonical name to
 * the pack that has it (shipped packs count even when off: a pack may never reuse their names).
 */
export function authorContext({ home } = {}) {
  const root = cairnHome(home);
  return withPacksHome(root, () => {
    const selection = safe(() => installPackNames({ home: root }), ['core']);
    const resolved = resolvePackSet(selection, { home: root });
    const taken = { agent: new Map(), skill: new Map(), mode: new Map(), pack: new Map(), 'brain-template': new Map() };
    for (const id of shippedTemplateIds()) taken['brain-template'].set(id, 'shipped with Cairn');
    const claim = (kind, name, pack) => { if (typeof name === 'string' && !taken[kind].has(canonicalName(name))) taken[kind].set(canonicalName(name), pack); };
    const records = safe(() => readPackRecords({ home: root }), []);
    for (const record of records) {
      claim('pack', record.id, record.origin === 'repo' ? 'shipped with Cairn' : 'added');
      if (record.skip) continue;
      const templates = (record.contributes ?? []).find(({ kind }) => kind === 'brain-template');
      if (templates && record.dir) {
        const folder = join(record.dir, templates.path);
        for (const entry of safe(() => readdirSync(folder, { withFileTypes: true }), [])) {
          if (entry.isDirectory() && !taken['brain-template'].has(entry.name)) taken['brain-template'].set(entry.name, `the ${record.id} pack`);
        }
      }
      const artifacts = safe(() => packArtifacts(record), null);
      if (!artifacts) continue;
      for (const agent of artifacts.agents ?? []) claim('agent', agent.name, record.id);
      for (const skill of artifacts.skills ?? []) claim('skill', skill.name, record.id);
      for (const mode of artifacts.modes ?? []) claim('mode', mode.name, record.id);
    }
    // Templates in the workshop count too, added to Cairn or not yet.
    for (const pack of workshopPacks(root)) {
      for (const entry of safe(() => readdirSync(join(pack.dir, 'brain-templates'), { withFileTypes: true }), [])) {
        if (entry.isDirectory() && !taken['brain-template'].has(entry.name)) taken['brain-template'].set(entry.name, `the ${pack.id} pack`);
      }
    }
    claim('pack', PERSONAL_PACK, 'reserved');
    for (const skill of personalSkills(root)) claim('skill', skill.name, PERSONAL_PACK);

    // Descriptions of the model-invoked skills that are installed (a new one must not look like them).
    const skills = [];
    let skillList = 0;
    for (const skill of resolved.skills.filter(({ installed }) => installed)) {
      const content = safe(() => readText(skill.file), '');
      const meta = skillFrontmatter(content) ?? {};
      skillList += skillListWords(skill.name, content);
      if (meta.description && !/^true$/i.test(String(meta['disable-model-invocation'] ?? ''))) skills.push({ name: skill.name, pack: skill.pack, description: meta.description });
    }
    for (const skill of personalSkills(root)) {
      if (skill.identityProblem) continue;
      const meta = skillFrontmatter(skill.content) ?? {};
      skillList += skillListWords(skill.name, skill.content);
      if (meta.description && !/^true$/i.test(String(meta['disable-model-invocation'] ?? ''))) skills.push({ name: skill.name, pack: PERSONAL_PACK, description: meta.description });
    }

    // Words loaded on every turn today: the coordinator as Copilot renders it (roster and modes
    // included) and the instructions (every enabled pack's, plus the personal rules).
    const coordinator = resolved.agents.find(({ name }) => name === 'coordinator');
    const rendered = coordinator ? safe(() => renderableAgent(coordinator, { packs: selection, harness: 'copilot' }), coordinator) : null;
    const coordinatorWords = rendered ? countWords(`${rendered.description ?? ''}\n${rendered.contract ?? ''}`) : 0;
    let instructionsWords = 0;
    for (const id of resolved.loaded) {
      const record = resolved.records.get(id);
      const path = record?.manifest?.contributes?.instructions;
      if (typeof path === 'string') instructionsWords += countWords(safe(() => readText(join(record.dir, path)), ''));
    }
    const personalRules = safe(() => personalInstructions(root), null) ?? '';
    instructionsWords += countWords(personalRules);

    const servers = new Map(safe(() => selectedMcpServers(selection), []).map((server) => [server.name, server.pack]));
    return {
      home: root, selection, enabled: resolved.loaded, taken, skills, servers,
      words: { coordinator: coordinatorWords, instructions: instructionsWords, skillList },
      personal: { root: personalRoot(root), rules: personalRules },
      workshop: workshopPacks(root),
      shippedRoot: getPacksRoot(),
    };
  });
}
