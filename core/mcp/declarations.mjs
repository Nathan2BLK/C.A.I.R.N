import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { findSecretCategory } from '../brain/secrets.mjs';
import { parseJson } from '../fs/json.mjs';

// Neutral MCP server declarations (design PH-05 §2): a pack lists the servers its agents need in
// `contributes.mcp` (a folder with one JSON file per server). `managed: true` means Cairn writes the
// entry into each tool's MCP config; `managed: false` means Cairn only checks that the user has it.

export const MCP_NAME = /^[A-Za-z0-9._/-]+$/;
// Tools that read an MCP config. VS Code shares the Copilot config (~/.copilot/mcp-config.json);
// Claude Code reads managed servers from the Cairn plugin and the user's own from ~/.claude.json.
export const MCP_HARNESSES = ['copilot', 'vscode', 'kiro', 'claude-code', 'codex'];
export const MCP_TRANSPORTS = ['stdio', 'http'];
// Core packs whose MCP declarations are always available, whether or not they are enabled; other
// packs' declarations count only when the pack is enabled.
export const CORE_MCP_PACKS = ['core', 'brain-skill'];
const KEYS = new Set([
  'name', 'purpose', 'managed', 'transport', 'command', 'args', 'url', 'configure', 'harnesses', 'provided', 'readOnlyTools',
]);
// Tool names: what an MCP server may list, and what `readOnlyTools` may name.
const TOOL_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
// Declarations never hold credentials: no `env`, `headers` or similar keys, and no argument or key
// name that looks like one. A match is a lint warning and the declaration is refused at load.
// A name is NFKC-normalised and stripped of format, control and combining characters (zero-width
// and soft-hyphen splits), then lower-cased. Long, unambiguous stems match anywhere in the name with
// separators removed (`--apitoken`, `accessToken`, `--Pass-word`, `--clientsecret`); short, ambiguous
// stems (`key`, `auth`, `pat`, `pass`) match only as whole words, so `monkey` and `author` pass.
export const CREDENTIAL_STEMS = Object.freeze([
  'token', 'secret', 'passw', 'pwd', 'apikey', 'accesskey', 'privatekey', 'secretkey', 'bearer', 'cookie',
  'credential', 'connectionstring', 'jwt', 'sas', 'sessionid',
]);
export const CREDENTIAL_WORDS = Object.freeze(new Set(['key', 'keys', 'auth', 'authorization', 'authentication', 'pat', 'pass']));

const clean = (name) => String(name).normalize('NFKC').replace(/[\p{Cf}\p{Cc}\p{M}]/gu, '');

export function nameWords(name) {
  return clean(name)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

export function looksLikeCredentialName(name) {
  const compact = clean(name).toLowerCase().replace(/[^a-z0-9]/g, '');
  if (CREDENTIAL_STEMS.some((stem) => compact.includes(stem))) return true;
  return nameWords(name).some((word) => CREDENTIAL_WORDS.has(word));
}
// An agent requests a server with the capability `mcp:<server>`; the `cairn` capability implies `mcp:cairn`.
export const MCP_CAPABILITY = /^mcp:([A-Za-z0-9._/-]+)$/;
export function requestedServers(tools) {
  const servers = [];
  for (const tool of Array.isArray(tools) ? tools : []) {
    const match = MCP_CAPABILITY.exec(String(tool));
    const server = match ? match[1] : tool === 'cairn' ? 'cairn' : null;
    if (server && !servers.includes(server)) servers.push(server);
  }
  return servers;
}

const stringArray = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string');

// Every key name at any depth (declarations are small; depth is bounded by JSON nesting).
function keyNames(value, names = []) {
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (!Array.isArray(value)) names.push(key);
      keyNames(child, names);
    }
  }
  return names;
}

/** Schema problems of one declaration, as plain messages (empty when valid). */
export function declarationProblems(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ['declaration is not a JSON object'];
  const problems = [];
  for (const key of Object.keys(value)) if (!KEYS.has(key)) problems.push(`unknown key "${key}"`);
  for (const key of keyNames(value)) {
    if (looksLikeCredentialName(key)) problems.push(`key "${key}" looks like a credential; declarations never hold credentials`);
  }
  if (Array.isArray(value.args)) {
    for (const arg of value.args) {
      if (typeof arg !== 'string') continue;
      if (looksLikeCredentialName(arg)) problems.push('an argument looks like a credential; declarations never hold credentials');
      else {
        const secret = findSecretCategory(arg);
        if (secret) problems.push(`an argument looks like a ${secret}; declarations never hold credentials`);
      }
    }
  }
  for (const key of ['command', 'url']) {
    const secret = typeof value[key] === 'string' ? findSecretCategory(value[key]) : null;
    if (secret) problems.push(`${key} looks like a ${secret}; declarations never hold credentials`);
  }
  if (typeof value.name !== 'string' || !MCP_NAME.test(value.name)) problems.push('name must match [A-Za-z0-9._/-]+');
  for (const key of ['purpose', 'configure']) {
    if (typeof value[key] !== 'string' || !value[key].trim()) problems.push(`${key} is required`);
  }
  if (typeof value.managed !== 'boolean') problems.push('managed must be true or false');
  if (!MCP_TRANSPORTS.includes(value.transport)) problems.push(`transport must be one of ${MCP_TRANSPORTS.join(', ')}`);
  if (value.transport === 'stdio') {
    if (typeof value.command !== 'string' || !value.command.trim()) problems.push('stdio needs a command');
    if (value.args !== undefined && !stringArray(value.args)) problems.push('args must be an array of strings');
    if (value.url !== undefined) problems.push('stdio takes no url');
  }
  if (value.transport === 'http') {
    if (typeof value.url !== 'string' || !/^https:\/\/[^\s?#]+$/.test(value.url)) problems.push('http needs an https url without query or fragment');
    for (const key of ['command', 'args']) if (value[key] !== undefined) problems.push(`http takes no ${key}`);
  }
  if (value.managed === true && value.transport !== 'stdio') {
    problems.push('managed servers must be stdio (Cairn never writes URLs, headers or variables)');
  }
  if (!stringArray(value.harnesses) || value.harnesses.length === 0 || value.harnesses.some((id) => !MCP_HARNESSES.includes(id))) {
    problems.push(`harnesses must be a non-empty list of ${MCP_HARNESSES.join(', ')}`);
  }
  if (value.readOnlyTools !== undefined && (!stringArray(value.readOnlyTools) || value.readOnlyTools.some((name) => !TOOL_NAME.test(name)))) {
    problems.push('readOnlyTools must list tool names ([A-Za-z0-9_.-], at most 64 characters)');
  }
  if (value.provided !== undefined && (!stringArray(value.provided) || value.provided.some((id) => !MCP_HARNESSES.includes(id)))) {
    problems.push(`provided must list harnesses from ${MCP_HARNESSES.join(', ')}`);
  }
  return problems;
}

/**
 * Reads the declarations a pack directory contributes. Returns every file, valid or not:
 * `{ file, text, value, problems }`, sorted by file name, so callers report instead of dropping.
 */
export function readPackDeclarations(packDir) {
  let manifest;
  try {
    manifest = parseJson(readFileSync(join(packDir, 'pack.json'), 'utf8'));
  } catch {
    return [];
  }
  const folder = manifest?.contributes?.mcp;
  if (typeof folder !== 'string' || !existsSync(join(packDir, folder))) return [];
  const directory = join(packDir, folder);
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map(({ name }) => name)
    .sort((left, right) => left.localeCompare(right))
    .map((name) => {
      const file = join(directory, name);
      const text = readFileSync(file, 'utf8');
      try {
        const value = parseJson(text);
        return { file, text, value, problems: declarationProblems(value) };
      } catch (error) {
        return { file, text, value: null, problems: [`invalid JSON: ${error.message}`] };
      }
    });
}

/** The valid declarations of a pack directory; any invalid one is refused (throws with its problems). */
export function loadPackDeclarations(packDir, pack) {
  return readPackDeclarations(packDir).map(({ file, value, problems }) => {
    if (problems.length > 0) throw new Error(`Invalid MCP declaration ${pack}/${basename(file)}: ${problems.join('; ')}`);
    return { ...value, pack };
  });
}

// The tools of Cairn's own MCP server that only read the brain (MCP `readOnlyHint`, core/mcp/tools.mjs).
export const READ_ONLY_BRAIN_TOOLS = Object.freeze([
  'brain_context', 'brain_search', 'brain_ask', 'brain_get', 'brain_digest', 'brain_handoff_latest',
]);

/**
 * The tools Kiro may run without asking (`autoApprove`) for one declaration: only Cairn's own brain read
 * tools, from a declaration of a pack shipped with Cairn (CORE_MCP_PACKS; an external pack cannot take
 * those ids). A third-party pack's `readOnlyTools` is its own word about its own server: it is shown in
 * the pack capabilities, never auto-approved. The user opts in for a server explicitly with the Kiro
 * passthrough (`passthrough.kiro.mcp.<server>.autoApprove` in ~/.cairn/config.json).
 */
export function trustedAutoApprove(declaration) {
  if (!CORE_MCP_PACKS.includes(declaration?.pack) || declaration?.origin === 'external') return [];
  return (declaration.readOnlyTools ?? []).filter((tool) => READ_ONLY_BRAIN_TOOLS.includes(tool));
}

/** The tool-config entry Cairn writes (managed) or suggests (snippet), per harness. Never from user config. */
export function serverEntry(declaration, harness) {
  if (declaration.transport === 'http') {
    return harness === 'kiro' ? { url: declaration.url } : { type: 'http', url: declaration.url };
  }
  const entry = harness === 'kiro' ? {} : { type: 'stdio' };
  entry.command = declaration.command;
  entry.args = declaration.args ?? [];
  // Kiro runs the tools a server lists in `autoApprove` without a prompt (kiro.dev/docs/mcp/configuration):
  // only Cairn's own brain read tools (trustedAutoApprove), so every write and every pack's tool still asks.
  const approved = harness === 'kiro' ? trustedAutoApprove(declaration) : [];
  if (approved.length) entry.autoApprove = approved;
  return entry;
}
