import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findSecretCategory } from '../brain/secrets.mjs';

export const DEFAULT_PACKS_ROOT = fileURLToPath(new URL('../../packs/', import.meta.url));

// Limits are project conventions, not platform guarantees; tune here only.
export const MAX_DESCRIPTION_CHARS = 250;
export const MAX_CONTRACT_BYTES = 16 * 1024;
export const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const KNOWN_TOOLS = new Set([
  'read', 'search', 'edit', 'run', 'execute', 'dispatch', 'cairn',
  'edit-brain', 'edit-docs', 'web', 'browser', 'vscode', 'todo',
]);
const RUN_TOOLS = ['run', 'execute'];
const WRITE_TOOLS = ['edit', 'edit-brain', 'edit-docs'];
const READ_ONLY_ROLE = /(^|-)(planner|plan|qa|review|reviewer|committer)(-|$)/;
const WHEN_CUE = /\b(when|use|after|before|once|if|whenever|during)\b/i;
const RUN_NOTE = /^\s*(#+\s*)?(why (run|execute|shell)|run(\/dispatch)? note|execution note)/im;
const ABSOLUTE_USER_PATH = /[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"']+|\/Users\/[^/\s"']+|\/home\/[^/\s"']+/;
export const MANAGED_MARKER = '<!-- cairn:managed-file -->';

export const RULES = [
  'pack-manifest', 'agent-name', 'agent-name-unique', 'agent-description',
  'agent-description-length', 'agent-description-when', 'agent-tools-unknown',
  'agent-run-dispatch', 'agent-readonly-edit', 'contract-secret', 'contract-size',
  'skill-name', 'skill-description', 'absolute-user-path', 'managed-marker',
];

function parseFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text.replace(/^\uFEFF/, ''));
  if (!match) return null;
  const data = {};
  for (const line of match[1].split(/\r?\n/)) {
    const pair = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!pair) continue;
    let value = pair[2].trim();
    if (/^(".*"|'.*')$/.test(value)) value = value.slice(1, -1);
    data[pair[1]] = value;
  }
  return data;
}

function readJson(path) {
  try { return { value: JSON.parse(readFileSync(path, 'utf8')) }; } catch (error) { return { error }; }
}

const secretIn = (text) => text.split(/\r?\n/).map(findSecretCategory).find(Boolean) ?? null;

export function lintDefinitions({ root = DEFAULT_PACKS_ROOT, rendered } = {}) {
  const findings = [];
  const display = (path) => relative(root, path).split(sep).join('/');
  const warn = (rule, file, message) => findings.push({ rule, severity: 'warn', file, message });
  const seenAgents = new Map();

  const scanText = (file, text) => {
    const path = ABSOLUTE_USER_PATH.exec(text);
    if (path) warn('absolute-user-path', file, `Absolute user path "${path[0]}"; use a placeholder instead.`);
  };

  const lintSkill = (path, folder) => {
    const file = display(path);
    const text = readFileSync(path, 'utf8');
    const meta = parseFrontmatter(text) ?? {};
    if (!meta.name) warn('skill-name', file, 'SKILL.md frontmatter has no name.');
    else if (!KEBAB.test(meta.name)) warn('skill-name', file, `Skill name "${meta.name}" is not kebab-case.`);
    else if (folder && meta.name !== folder) warn('skill-name', file, `Skill name "${meta.name}" differs from folder "${folder}".`);
    if (!meta.description) warn('skill-description', file, 'SKILL.md frontmatter has no description.');
    const secret = secretIn(text);
    if (secret) warn('contract-secret', file, `Skill text looks like it contains a ${secret}.`);
    scanText(file, text);
  };

  const lintAgents = (path, pack) => {
    const file = display(path);
    const { value, error } = readJson(path);
    if (error || !Array.isArray(value?.agents)) {
      warn('pack-manifest', file, `agents.json is unreadable or has no agents array${error ? `: ${error.message}` : ''}.`);
      return;
    }
    for (const agent of value.agents) {
      const name = agent?.name;
      const label = `${file}#${name ?? '?'}`;
      if (typeof name !== 'string' || !KEBAB.test(name)) warn('agent-name', label, `Agent name "${name}" is not kebab-case.`);
      else if (seenAgents.has(name)) warn('agent-name-unique', label, `Agent "${name}" is also defined in pack ${seenAgents.get(name)}.`);
      else seenAgents.set(name, pack);
      const description = agent?.description;
      if (typeof description !== 'string' || !description.trim()) warn('agent-description', label, 'Agent has no description.');
      else {
        if (description.length > MAX_DESCRIPTION_CHARS) warn('agent-description-length', label, `Description is ${description.length} chars; limit ${MAX_DESCRIPTION_CHARS}.`);
        if (!WHEN_CUE.test(description)) warn('agent-description-when', label, 'Description does not say when to use the agent.');
      }
      const tools = Array.isArray(agent?.tools) ? agent.tools : [];
      for (const tool of tools) {
        if (!KNOWN_TOOLS.has(tool)) warn('agent-tools-unknown', label, `Unknown tool "${tool}".`);
      }
      const contract = typeof agent?.contract === 'string' ? agent.contract : '';
      if (tools.some((tool) => RUN_TOOLS.includes(tool)) && tools.includes('dispatch') && !RUN_NOTE.test(contract)) {
        warn('agent-run-dispatch', label, 'Agent combines run/execute with dispatch but its contract has no "Run note" section.');
      }
      if (READ_ONLY_ROLE.test(String(name)) && tools.some((tool) => WRITE_TOOLS.includes(tool))) {
        warn('agent-readonly-edit', label, `Read-only role "${name}" requests an edit tool.`);
      }
      const secret = secretIn(contract);
      if (secret) warn('contract-secret', label, `Contract looks like it contains a ${secret}.`);
      const size = Buffer.byteLength(contract);
      if (size > MAX_CONTRACT_BYTES) warn('contract-size', label, `Contract is ${size} bytes; budget ${MAX_CONTRACT_BYTES}.`);
      scanText(label, `${description ?? ''}\n${contract}`);
    }
  };

  const lintPack = (dir) => {
    const pack = basename(dir);
    const manifestPath = join(dir, 'pack.json');
    const manifestFile = display(manifestPath);
    const { value: manifest, error } = readJson(manifestPath);
    if (error) warn('pack-manifest', manifestFile, `pack.json is missing or invalid: ${error.message}`);
    else {
      if (manifest.name !== pack) warn('pack-manifest', manifestFile, `Pack name "${manifest.name}" differs from folder "${pack}".`);
      for (const [kind, target] of Object.entries(manifest.contributes ?? {})) {
        if (typeof target !== 'string' || !existsSync(join(dir, target))) warn('pack-manifest', manifestFile, `contributes.${kind} points to a missing path.`);
      }
      scanText(manifestFile, readFileSync(manifestPath, 'utf8'));
    }
    if (existsSync(join(dir, 'agents.json'))) lintAgents(join(dir, 'agents.json'), pack);
    const instructions = join(dir, 'instructions.md');
    if (existsSync(instructions)) {
      const text = readFileSync(instructions, 'utf8');
      if (secretIn(text)) warn('contract-secret', display(instructions), 'Instructions look like they contain a secret.');
      scanText(display(instructions), text);
    }
    if (existsSync(join(dir, 'SKILL.md'))) lintSkill(join(dir, 'SKILL.md'), null);
    const skills = join(dir, 'skills');
    if (existsSync(skills)) {
      for (const entry of readdirSync(skills, { withFileTypes: true }).filter((item) => item.isDirectory())) {
        const skillPath = join(skills, entry.name, 'SKILL.md');
        if (existsSync(skillPath)) lintSkill(skillPath, entry.name);
        else warn('skill-name', display(join(skills, entry.name)), 'Skill folder has no SKILL.md.');
      }
    }
  };

  if (existsSync(root)) {
    const packs = readdirSync(root, { withFileTypes: true }).filter((item) => item.isDirectory());
    for (const entry of packs.sort((a, b) => a.name.localeCompare(b.name))) lintPack(join(root, entry.name));
  }
  if (rendered) lintRendered(rendered, warn);
  return findings;
}

function lintRendered(directory, warn) {
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) visit(path);
      else if (/\.(md|mdc)$/i.test(entry.name) && statSync(path).size <= 1024 * 1024) {
        const text = readFileSync(path, 'utf8');
        const file = relative(directory, path).split(sep).join('/');
        if (!text.includes(MANAGED_MARKER)) warn('managed-marker', file, 'Rendered file has no cairn managed marker.');
        const found = ABSOLUTE_USER_PATH.exec(text);
        if (found) warn('absolute-user-path', file, `Absolute user path "${found[0]}"; use a placeholder instead.`);
      }
    }
  };
  if (existsSync(directory)) visit(directory);
}

export function formatTable(findings) {
  if (findings.length === 0) return 'No definition warnings.';
  const rows = findings.map((item) => [item.severity, item.rule, item.file, item.message]);
  const widths = [0, 1, 2].map((column) => Math.max(...rows.map((row) => row[column].length)));
  const lines = rows.map((row) => `${row[0].padEnd(widths[0])}  ${row[1].padEnd(widths[1])}  ${row[2].padEnd(widths[2])}  ${row[3]}`);
  return `${lines.join('\n')}\n${findings.length} warning(s).`;
}
