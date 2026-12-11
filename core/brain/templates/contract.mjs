// The vault contract every Cairn vault keeps, whatever template it comes from. Agent-facing text
// names the Cairn brain access (MCP tool names, or `cairn brain <command>`): a bare
// `brain <command>` would run whatever `brain` is first on PATH, which can be an older tool.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { error } from './manifest.mjs';

export const CONTRACT_MCP_TOOLS = Object.freeze(['brain_context', 'brain_search', 'brain_get', 'brain_new', 'brain_append', 'brain_link', 'brain_log']);
export const RECALL_RULE = 'When a tool, sign-in or MCP server fails, search the brain for the symptom first.';

const LEGACY_CODE_SPAN = /`brain (search|get|new|append|link|lint|context)/;
const BARE_BRAIN = /(?<!cairn )(?<![\w-])brain (search|get|new|append|link|lint|context|set|log|index|eval|info|ingest|jira|daily|doctor|changes|curated|sync|init|list|recent|status|open|repos|graph|migrate|export|import)\b/;

function textFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return textFiles(path);
    return entry.isFile() && /\.(md|json)$/.test(entry.name) ? [path] : [];
  });
}

/** @returns {object[]} findings for a vault folder (a composed template, or any vault) */
export function checkVaultContract(root) {
  const findings = [];
  for (const file of textFiles(root)) {
    const path = relative(root, file).replaceAll('\\', '/');
    const text = readFileSync(file, 'utf8');
    if (LEGACY_CODE_SPAN.test(text) || BARE_BRAIN.test(text)) {
      findings.push(error('CONTRACT_BARE_BRAIN_COMMAND', `${path} names a bare \`brain <command>\`; write \`cairn brain <command>\` or the MCP tool name.`, { path }));
    }
  }
  const agents = join(root, 'AGENTS.md');
  if (!existsSync(agents)) return findings;
  const text = readFileSync(agents, 'utf8').replaceAll('\r\n', '\n');
  const access = text.split(/\n\s*\n/).find((paragraph) => paragraph.startsWith('Access:'));
  const missing = access ? [...CONTRACT_MCP_TOOLS.map((tool) => `\`${tool}\``), '`cairn brain <command>`'].filter((name) => !access.includes(name)) : [];
  if (!access) findings.push(error('CONTRACT_ACCESS', 'AGENTS.md needs a paragraph starting with "Access:" that names the Cairn brain tools.', { path: 'AGENTS.md' }));
  else if (missing.length > 0) findings.push(error('CONTRACT_ACCESS', `AGENTS.md: the Access paragraph does not name ${missing.join(', ')}.`, { path: 'AGENTS.md' }));
  if (!text.split('\n').includes(RECALL_RULE)) {
    findings.push(error('CONTRACT_RECALL', `AGENTS.md needs the line "${RECALL_RULE}"`, { path: 'AGENTS.md' }));
  }
  if (/[^\x00-\x7f]/.test(text)) findings.push(error('CONTRACT_ASCII', 'AGENTS.md must be ASCII only (it is copied into tools that mangle other characters).', { path: 'AGENTS.md' }));
  return findings;
}
