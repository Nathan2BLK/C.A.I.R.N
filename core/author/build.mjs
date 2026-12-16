// A draft (the fields of core/author/model.mjs) to the definition Cairn stores, and back.
// Pure: no file is read or written here.
import { skillFrontmatter } from '../lint/definitions.mjs';

const text = (value) => (typeof value === 'string' ? value.trim() : '');
/** A list field: an array, or text with one item per line (leading "-", "*" or "1." removed). */
export function listOf(value) {
  const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/\r?\n/) : [];
  return items.map((item) => String(item ?? '').replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').trim()).filter(Boolean);
}
const titleOf = (name) => name.split(/[-_]/).filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1).toLowerCase()).join(' ');
// One YAML scalar on one line: quoted when YAML would read it as something else.
const yamlScalar = (value) => (/^[\w(][^:#]*$/.test(value) && !/^(true|false|null|yes|no|~)$/i.test(value) && !/\s$/.test(value) ? value : JSON.stringify(value));

/** SKILL.md text from a skill draft. */
export function skillText(draft) {
  const name = text(draft.name);
  const description = text(draft.description).replace(/\s*\r?\n\s*/g, ' ');
  const head = ['---', `name: ${name}`, `description: ${yamlScalar(description)}`];
  if (draft.userOnly === true) head.push('disable-model-invocation: true');
  head.push('---', '');
  const custom = text(draft.body);
  if (custom) return `${head.join('\n')}\n${custom}\n`;
  const steps = listOf(draft.steps);
  const done = listOf(draft.done);
  const body = [`# ${titleOf(name || 'skill')}`, '', '## Steps', '', ...steps.map((step, index) => `${index + 1}. ${step}`)];
  if (done.length) body.push('', '## Done when', '', ...done.map((item) => `- ${item}`));
  return `${head.join('\n')}\n${body.join('\n')}\n`;
}

/** The contract text of an agent draft. */
export function agentContract(draft) {
  const custom = text(draft.contract);
  if (custom) return custom;
  const parts = [text(draft.purpose)];
  const section = (heading, items, numbered) => {
    if (!items.length) return;
    parts.push(`## ${heading}`, items.map((item, index) => (numbered ? `${index + 1}. ${item}` : `- ${item}`)).join('\n'));
  };
  section('Workflow', listOf(draft.workflow), true);
  section('Rules', listOf(draft.rules), false);
  section('Output format', listOf(draft.output), true);
  return parts.filter(Boolean).join('\n\n');
}

/** The agents.json entry of an agent draft (the keys the shipped packs use, in their order). */
export function agentEntry(draft) {
  const tools = [...new Set(listOf(draft.tools))];
  const entry = { name: text(draft.name), description: text(draft.description).replace(/\s*\r?\n\s*/g, ' '), tier: text(draft.tier) || 'standard', tools };
  if (draft.roster === false) entry.roster = false;
  else entry.roster = text(draft.roster);
  entry.contract = agentContract(draft);
  return entry;
}

/** The modes.json entry of a mode draft. */
export function modeEntry(draft) {
  const rules = listOf(draft.rules);
  return { name: text(draft.name), route: text(draft.route), ...(rules.length ? { rules } : {}) };
}

/** A rule as the line it becomes in instructions.md. */
export const ruleLine = (draft) => `- ${text(draft.text).replace(/^[-*]\s+/, '').replace(/\s*\r?\n\s*/g, ' ')}`;

// The sections agentContract writes, read back when the contract still has that shape.
const SECTION = /^## (Workflow|Rules|Output format)[ \t]*$/m;

/** An agent definition back to a draft: the guided fields when the contract has their shape, else `contract`. */
export function agentDraft(agent) {
  const base = {
    name: agent.name, description: agent.description ?? '', roster: agent.roster === undefined ? '' : agent.roster,
    tier: agent.tier ?? 'standard', tools: Array.isArray(agent.tools) ? [...agent.tools] : [],
  };
  const contract = typeof agent.contract === 'string' ? agent.contract : '';
  const blocks = contract.split(/^(?=## )/m);
  const purpose = SECTION.test(blocks[0]) ? '' : blocks[0].trim();
  const fields = { workflow: [], rules: [], output: [] };
  const key = { Workflow: 'workflow', Rules: 'rules', 'Output format': 'output' };
  let guided = blocks.length > 1;
  for (const block of blocks.slice(purpose ? 1 : 0)) {
    const heading = SECTION.exec(block);
    if (!heading || block.indexOf(heading[0]) !== 0) { guided = false; break; }
    const items = block.slice(heading[0].length).trim().split('\n').filter(Boolean);
    if (items.some((line) => !/^\s*(?:-|\d+\.)\s+\S/.test(line))) { guided = false; break; }
    fields[key[heading[1]]] = listOf(items);
  }
  const draft = guided && purpose ? { ...base, purpose, ...fields } : { ...base, contract };
  // Built back from the guided fields, the contract must come out the same, or nothing is lost by guessing.
  if (draft.contract === undefined && agentContract(draft) !== contract.trim()) return { ...base, contract };
  return draft;
}

/** A SKILL.md back to a draft: name, description, user-only flag, and the body as `body`. */
export function skillDraft(content) {
  const meta = skillFrontmatter(content) ?? {};
  const body = String(content).replace(/^﻿?---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
  return { name: meta.name ?? '', description: meta.description ?? '', userOnly: /^true$/i.test(String(meta['disable-model-invocation'] ?? '')), body };
}
