import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL_TOOLS, CAPABILITIES, isMcpCapability } from '../../adapters/capabilities.mjs';
import { allowList, builtinProblems } from '../agents/builtins.mjs';
import { CLASSIFY_ANCHOR, MODES_ANCHOR, readModes } from '../agents/modes.mjs';
import { rosterTextProblems } from '../agents/roster-text.mjs';
import { readBrand } from '../branding/read.mjs';
import { findSecretCategory } from '../brain/secrets.mjs';
import { tokenize } from '../brain/text.mjs';
import { CORE_MCP_PACKS, readPackDeclarations, requestedServers } from '../mcp/declarations.mjs';
import { ORG_PACKS } from '../spec/layers.mjs';
import { ALLOWLIST_FILE, collectTerms, findTerms, globMatch, readAllowlist, runLeakGuard, termLabel } from '../spec/leak-guard.mjs';
import { readPackRecords } from '../packs.mjs';
import { packPresetFindings } from '../presets.mjs';
import { checkPackManifest } from '../spec/manifest.mjs';
import { OVERLAY_KINDS, PROTECTED_OWNER, canonicalName, protectedNames } from '../spec/protected.mjs';
import { currentVersion } from '../version.mjs';

export const DEFAULT_PACKS_ROOT = fileURLToPath(new URL('../../packs/', import.meta.url));
const DEFAULT_REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

// Limits are project conventions, not platform guarantees; tune here only.
export const MAX_DESCRIPTION_CHARS = 250;
export const MAX_CONTRACT_BYTES = 16 * 1024;
// Agent Skills specification: a description is at most 1024 characters, and the SKILL.md body should stay
// under about 500 lines (longer material goes to referenced files the agent opens on demand).
export const MAX_SKILL_DESCRIPTION_CHARS = 1024;
export const MAX_SKILL_LINES = 500;
// Two model-invoked skills whose descriptions share this share of their words (Jaccard) are easy to confuse.
// Selection collapses with look-alike skills more than with their number (arXiv 2601.04748); the threshold is
// a Cairn convention, set above the closest pair the shipped packs had on 2026-12-15 (0.35).
export const SKILL_OVERLAP_THRESHOLD = 0.5;
export const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;
// The neutral vocabulary is owned by the adapters (adapters/capabilities.mjs); `mcp:<server>` and a lone `all` are also valid.
export const KNOWN_TOOLS = new Set(CAPABILITIES);
const RUN_TOOLS = ['run', 'execute'];
const WRITE_TOOLS = ['edit', 'edit-brain', 'edit-docs'];
const READ_ONLY_ROLE = /(^|-)(planner|plan|qa|review|reviewer|committer|researcher)(-|$)/;
const WHEN_CUE = /\b(when|use|after|before|once|if|whenever|during)\b/i;
const RUN_NOTE = /^\s*(#+\s*)?(why (run|execute|shell)|run(\/dispatch)? note|execution note)/im;
const ABSOLUTE_USER_PATH = /[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"']+|\/Users\/[^/\s"']+|\/home\/[^/\s"']+/;
export const MANAGED_MARKER = '<!-- cairn:managed-file -->';
export { MAX_ROSTER_CHARS } from '../agents/roster-text.mjs';
const TEAM_ANCHOR = /^## Team[ \t]*$/gm;

export const RULES = [
  'pack-manifest', 'agent-name', 'agent-name-unique', 'agent-description',
  'agent-description-length', 'agent-description-when', 'agent-tools-unknown',
  'agent-tools-empty', 'agent-tools-all', 'agent-mcp-undeclared',
  'agent-run-dispatch', 'agent-dispatch-specialist', 'agent-readonly-edit', 'agent-roster', 'agent-roster-length', 'roster-suspicious',
  'coordinator-roster-anchor', 'coordinator-modes-anchor', 'pack-modes', 'builtin-allowlist', 'mcp-manifest', 'mcp-unused',
  'contract-secret', 'contract-size',
  'skill-name', 'skill-description', 'skill-description-length', 'skill-description-when', 'skill-size', 'skill-overlap',
  'absolute-user-path', 'managed-marker',
  // Pack identity and the extension model (docs/SPEC.md); the manifest rules come from core/spec/manifest.mjs.
  'pack-layer-claim', 'core-depends-on-org', 'org-term-outside-org-pack', 'coach-protected',
  'schema-migrate', 'schema-unsupported', 'schema-invalid', 'pack-id-grammar', 'pack-id-reserved', 'pack-version',
  'pack-cairn-range', 'cairn-version-unsatisfied', 'manifest-field-unknown', 'pack-identity', 'contributes-shape',
  'contributes-path', 'kind-unknown', 'kind-key', 'kind-layer', 'kind-refused', 'kind-reserved', 'requires-shape',
  // Branding (docs/SPEC.md, "Branding"); the findings come from core/branding/.
  'brand-missing', 'brand-json', 'brand-schema', 'brand-shape', 'brand-field-unknown', 'brand-tokens-file', 'brand-token',
  'brand-token-alias', 'brand-legacy-drift', 'brand-must', 'brand-contrast', 'brand-default', 'brand-knob', 'brand-freedom',
  'brand-variety', 'brand-engine', 'brand-sources',
  // Presets (docs/SPEC.md, "Presets"); the findings come from core/presets.mjs.
  'preset-ref',
];

function parseFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text.replace(/^\uFEFF/, ''));
  if (!match) return null;
  const data = {};
  const lines = match[1].split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const pair = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(lines[index]);
    if (!pair) continue;
    let value = pair[2].trim();
    // YAML block scalars (`>`, `|`, with `-` or `+`): the value is the indented lines that follow.
    const block = /^([>|])[-+]?$/.exec(value);
    if (block) {
      const body = [];
      while (index + 1 < lines.length && (/^\s+\S/.test(lines[index + 1]) || lines[index + 1].trim() === '')) {
        index += 1;
        body.push(lines[index].trim());
      }
      value = block[1] === '>' ? body.filter(Boolean).join(' ') : body.join('\n').trim();
    } else if (/^(".*"|'.*')$/.test(value)) value = value.slice(1, -1);
    data[pair[1]] = value;
  }
  return data;
}

/** Pairs of skill descriptions whose content words overlap (Jaccard) at or above the threshold. */
export function overlappingSkills(skills, threshold = SKILL_OVERLAP_THRESHOLD) {
  const words = [...skills].sort((a, b) => a.file.localeCompare(b.file)).map(({ file, description }) => ({ file, set: new Set(tokenize(description)) }));
  const pairs = [];
  for (let first = 0; first < words.length; first += 1) {
    for (let second = first + 1; second < words.length; second += 1) {
      const a = words[first].set;
      const b = words[second].set;
      if (!a.size || !b.size) continue;
      let shared = 0;
      for (const word of a) if (b.has(word)) shared += 1;
      const share = shared / (a.size + b.size - shared);
      if (share >= threshold) pairs.push({ file: words[second].file, other: words[first].file, share });
    }
  }
  return pairs;
}

function readJson(path) {
  try { return { value: JSON.parse(readFileSync(path, 'utf8')) }; } catch (error) { return { error }; }
}

const secretIn = (text) => text.split(/\r?\n/).map(findSecretCategory).find(Boolean) ?? null;

const MAX_SCANNED_BYTES = 1024 * 1024;
const SKIPPED_DIRECTORIES = new Set(['.git', 'node_modules']);

// Text files below `dir` (symlinks and large or binary files are not read), as { path: 'a/b', text }.
function packTextFiles(dir) {
  const files = [];
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (lstatSync(path).isSymbolicLink()) continue;
      if (entry.isDirectory()) { if (!SKIPPED_DIRECTORIES.has(entry.name)) visit(path); continue; }
      if (!entry.isFile() || statSync(path).size > MAX_SCANNED_BYTES) continue;
      const bytes = readFileSync(path);
      if (bytes.includes(0)) continue;
      files.push({ path: relative(dir, path).split(sep).join('/'), text: bytes.toString('utf8') });
    }
  };
  visit(dir);
  return files;
}

/**
 * Lints every pack under `root`. Options (all optional, for tests and the CLI):
 * `rendered` a rendered tree to check; `orgPacks` the organisation pack ids (default: core/spec/org-packs.json);
 * `allowlist` leak-allowlist entries applied to the pack scan (default: leak-allowlist.json for the shipped packs);
 * `repoRoot` scans the whole repository for organisation terms, not only the packs under `root` (`--leak-guard`);
 * `personalRoot` a personal pack folder (~/.cairn/packs/personal) to check for coach protection;
 * `cairnVersion` the version a pack's `cairn` range is checked against.
 */
export function lintDefinitions({
  root = DEFAULT_PACKS_ROOT, rendered, orgPacks = ORG_PACKS, allowlist, repoRoot, personalRoot, cairnVersion = currentVersion(),
} = {}) {
  const findings = [];
  const display = (path) => relative(root, path).split(sep).join('/');
  const warn = (rule, file, message) => findings.push({ rule, severity: 'warn', file, message });
  const fail = (rule, file, message) => findings.push({ rule, severity: 'error', file, message });
  const info = (rule, file, message) => findings.push({ rule, severity: 'info', file, message });
  const seenAgents = new Map();
  const skillDescriptions = [];
  let presetRecords = null;
  const packDirs = existsSync(root)
    ? readdirSync(root, { withFileTypes: true }).filter((item) => item.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name)).map((entry) => join(root, entry.name))
    : [];
  // First pass: every pack's MCP declarations, so agents can be checked against them.
  const declared = new Map(); // server name -> pack
  const seenServers = new Map(); // server name -> first declaring file (duplicates warn)
  const requested = new Set();
  const declarations = packDirs.flatMap((dir) => readPackDeclarations(dir).map((item) => ({ ...item, pack: basename(dir) })));
  for (const { value, problems, pack } of declarations) {
    if (problems.length === 0 && !declared.has(value.name)) declared.set(value.name, pack);
  }
  const agentNames = new Set(packDirs.flatMap((dir) => {
    const { value } = readJson(join(dir, 'agents.json'));
    return Array.isArray(value?.agents) ? value.agents.map((agent) => agent?.name).filter((name) => typeof name === 'string') : [];
  }));

  const scanText = (file, text) => {
    const path = ABSOLUTE_USER_PATH.exec(text);
    if (path) warn('absolute-user-path', file, `Absolute user path "${path[0]}"; use a placeholder instead.`);
  };

  const orgIds = new Set(orgPacks);
  const textHasCoach = (path) => {
    if (!existsSync(path)) return false;
    const files = statSync(path).isDirectory() ? packTextFiles(path).map(({ text }) => text) : [readFileSync(path, 'utf8')];
    return files.some((text) => /["']coach["']/.test(text));
  };

  // Pack identity rules that need the whole pack folder: core packs never depend on org packs, and
  // nothing but the core pack defines or overlays the protected coach names.
  const lintPackIdentity = (dir, pack, manifest, checked) => {
    const file = display(join(dir, 'pack.json'));
    if (checked.layer === 'core' && orgIds.size > 0) {
      for (const target of Object.keys(manifest?.requires?.packs ?? {})) {
        if (orgIds.has(target)) fail('core-depends-on-org', file, `Core pack ${pack} requires organisation pack ${target}; core packs may only require core packs.`);
      }
      const qualified = new RegExp(`\\b(${[...orgIds].join('|')}):[a-z][a-z0-9-]*`, 'i');
      for (const { path, text } of packTextFiles(dir)) {
        const found = qualified.exec(text);
        if (found) fail('core-depends-on-org', `${pack}/${path}`, `Core pack ${pack} references organisation artifact "${found[0]}"; core packs may not depend on an organisation pack.`);
      }
    }
    if (pack !== PROTECTED_OWNER) {
      for (const kind of OVERLAY_KINDS) {
        for (const key of [kind, `${kind}s`]) {
          const target = manifest?.contributes?.[key];
          if (typeof target === 'string' && !target.includes('..') && textHasCoach(join(dir, target))) {
            fail('coach-protected', file, `contributes.${key} targets the coach; no overlay may change it.`);
          }
        }
      }
    }
  };

  const lintOrgTerms = () => {
    const { terms } = collectTerms({ packsRoot: root, orgPacks });
    if (terms.length === 0) return;
    const entries = allowlist ?? (root === DEFAULT_PACKS_ROOT ? readAllowlist(join(DEFAULT_REPO_ROOT, ALLOWLIST_FILE)).entries : []);
    for (const dir of packDirs) {
      const pack = basename(dir);
      if (orgIds.has(pack)) continue;
      for (const { path, text } of packTextFiles(dir)) {
        const repoPath = `packs/${pack}/${path}`;
        const hits = new Map();
        for (const hit of [...findTerms(path, terms), ...findTerms(text, terms)]) {
          const entry = hits.get(hit.term) ?? { count: 0, line: hit.line };
          entry.count += 1;
          hits.set(hit.term, entry);
        }
        for (const [term, { count, line }] of hits) {
          const allowed = entries.find((item) => globMatch(item.path, repoPath) && (item.term === '*' || item.term === term));
          if (allowed && (allowed.max === undefined || count <= allowed.max)) continue;
          fail('org-term-outside-org-pack', `${pack}/${path}`, `Organisation term "${termLabel(term)}" appears ${count} time(s) outside an organisation pack (first at line ${line}); organisation content stays in its own pack so the public edition can drop it.`);
        }
      }
    }
  };

  const lintRepoLeaks = () => {
    const report = runLeakGuard({ root: repoRoot, orgPacks });
    for (const item of report.findings) {
      fail('org-term-outside-org-pack', `${item.path}:${item.line}`, `Organisation term "${item.term}" outside an organisation pack${item.overAllowlistMax ? ' (over the allowlist maximum)' : ''}: ${item.excerpt}`);
    }
    for (const item of report.stale) warn('org-term-outside-org-pack', ALLOWLIST_FILE, `Stale allowlist entry ${item.entry.path} / ${item.entry.term}: ${item.reason}.`);
    for (const item of report.allowlistProblems) fail('org-term-outside-org-pack', ALLOWLIST_FILE, `Allowlist problem ${item.path}: ${item.message}`);
  };

  const lintPersonalRoot = () => {
    if (!personalRoot || !existsSync(personalRoot)) return;
    const shown = 'personal';
    const skillsRoot = join(personalRoot, 'skills');
    let folders = [];
    try { folders = statSync(skillsRoot).isDirectory() ? readdirSync(skillsRoot) : []; } catch { folders = []; }
    for (const folder of folders) {
      let text = null;
      try { text = readFileSync(join(skillsRoot, folder, 'SKILL.md'), 'utf8'); } catch { text = null; }
      const declared = text === null ? null : (parseFrontmatter(text)?.name ?? null);
      if (protectedNames('skill', [folder, declared].filter(Boolean)).length > 0) fail('coach-protected', `${shown}/skills/${folder}`, `Personal skill "${declared ?? folder}" (folder "${folder}") uses a name only the ${PROTECTED_OWNER} pack may define.`);
      else if (declared && declared !== folder) warn('skill-name', `${shown}/skills/${folder}`, `Personal skill name "${declared}" differs from folder "${folder}"; it is not rendered.`);
    }
    const agentFiles = [join(personalRoot, 'agents.json'), ...(existsSync(join(personalRoot, 'agents.d')) ? readdirSync(join(personalRoot, 'agents.d')).map((name) => join(personalRoot, 'agents.d', name)) : [])];
    for (const path of agentFiles) {
      if (!existsSync(path) || !statSync(path).isFile()) continue;
      const { value } = readJson(path);
      const names = (Array.isArray(value?.agents) ? value.agents : []).map((agent) => agent?.name);
      if (protectedNames('agent', names.filter((name) => typeof name === 'string')).length > 0) fail('coach-protected', `${shown}/${relative(personalRoot, path).split(sep).join('/')}`, 'A personal agent may not define the coach.');
    }
    for (const kind of OVERLAY_KINDS) {
      for (const key of [kind, `${kind}s`]) {
        for (const path of [join(personalRoot, `${key}.json`), join(personalRoot, key)]) {
          if (textHasCoach(path)) fail('coach-protected', `${shown}/${relative(personalRoot, path).split(sep).join('/')}`, 'A personal overlay may not target the coach.');
        }
      }
    }
  };

  const lintSkill = (path, folder, pack) => {
    const file = display(path);
    const text = readFileSync(path, 'utf8');
    const meta = parseFrontmatter(text) ?? {};
    if (!meta.name) warn('skill-name', file, 'SKILL.md frontmatter has no name.');
    else if (!KEBAB.test(meta.name)) warn('skill-name', file, `Skill name "${meta.name}" is not kebab-case.`);
    else if (folder && meta.name !== folder) warn('skill-name', file, `Skill name "${meta.name}" differs from folder "${folder}".`);
    if (pack !== PROTECTED_OWNER && protectedNames('skill', [meta.name, folder].filter(Boolean)).length > 0) {
      fail('coach-protected', file, `Skill "${meta.name ?? folder}" is a name only the ${PROTECTED_OWNER} pack may define.`);
    }
    const manual = /^true$/i.test(String(meta['disable-model-invocation'] ?? ''));
    if (!meta.description) warn('skill-description', file, 'SKILL.md frontmatter has no description.');
    else {
      if (meta.description.length > MAX_SKILL_DESCRIPTION_CHARS) {
        warn('skill-description-length', file, `Description is ${meta.description.length} chars; the Agent Skills limit is ${MAX_SKILL_DESCRIPTION_CHARS}.`);
      }
      // A model picks a skill from its description alone: without a "when" cue it cannot tell when to load it.
      if (!manual && !WHEN_CUE.test(meta.description)) {
        warn('skill-description-when', file, 'Description does not say when to use the skill (for example "Use when ...").');
      }
      if (!manual) skillDescriptions.push({ file, description: meta.description });
    }
    const lines = text.split(/\r?\n/).length;
    if (lines > MAX_SKILL_LINES) warn('skill-size', file, `SKILL.md is ${lines} lines; keep it under ${MAX_SKILL_LINES} and move details to files it references.`);
    const secret = secretIn(text);
    if (secret) warn('contract-secret', file, `Skill text looks like it contains a ${secret}.`);
    scanText(file, text);
  };

  const lintAgents = (path, pack, manifest) => {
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
      else if (seenAgents.has(canonicalName(name))) warn('agent-name-unique', label, `Agent "${name}" is also defined in pack ${seenAgents.get(canonicalName(name))}.`);
      else seenAgents.set(canonicalName(name), pack);
      if (pack !== PROTECTED_OWNER && protectedNames('agent', [name]).length > 0) fail('coach-protected', label, `Agent "${name}" is the coach; only the ${PROTECTED_OWNER} pack may define it.`);
      const description = agent?.description;
      if (typeof description !== 'string' || !description.trim()) warn('agent-description', label, 'Agent has no description.');
      else {
        if (description.length > MAX_DESCRIPTION_CHARS) warn('agent-description-length', label, `Description is ${description.length} chars; limit ${MAX_DESCRIPTION_CHARS}.`);
        if (!WHEN_CUE.test(description)) warn('agent-description-when', label, 'Description does not say when to use the agent.');
      }
      const tools = Array.isArray(agent?.tools) ? agent.tools : [];
      for (const tool of tools) {
        if (!KNOWN_TOOLS.has(tool) && !isMcpCapability(tool) && tool !== ALL_TOOLS) warn('agent-tools-unknown', label, `Unknown tool "${tool}".`);
      }
      if (tools.length === 0) warn('agent-tools-empty', label, `No tools listed; Copilot then grants every tool. List the capabilities or use ["${ALL_TOOLS}"] on purpose.`);
      else if (tools.includes(ALL_TOOLS)) {
        if (tools.length > 1) warn('agent-tools-unknown', label, `"${ALL_TOOLS}" must be the only tool.`);
        else info('agent-tools-all', label, 'Unrestricted on purpose: every tool and MCP server.');
      }
      for (const server of requestedServers(tools)) {
        requested.add(server);
        const owner = declared.get(server);
        if (!owner || (owner !== pack && !CORE_MCP_PACKS.includes(owner))) {
          warn('agent-mcp-undeclared', label, `Requests MCP server "${server}" that neither pack ${pack} nor ${CORE_MCP_PACKS.join('/')} declares${owner ? ` (pack ${owner} does)` : ''}.`);
        }
      }
      if (name === 'coordinator') {
        const anchors = (typeof agent?.contract === 'string' ? agent.contract : '').match(TEAM_ANCHOR)?.length ?? 0;
        if (anchors !== 1) warn('coordinator-roster-anchor', label, `Contract needs exactly one "## Team" heading for the generated roster; found ${anchors}.`);
        if (typeof manifest?.contributes?.modes === 'string') {
          // The modes are generated at two fixed places; render refuses a contract that lost one.
          const contract = typeof agent?.contract === 'string' ? agent.contract : '';
          const sentences = contract.split(CLASSIFY_ANCHOR).length - 1;
          const headings = contract.match(MODES_ANCHOR)?.length ?? 0;
          if (sentences !== 1 || headings !== 1) warn('coordinator-modes-anchor', label, `Contract needs exactly one "${CLASSIFY_ANCHOR}" sentence and one "## Mode routing" heading for the generated modes; found ${sentences} and ${headings}.`);
        }
        if (agent?.roster !== undefined) warn('agent-roster', label, 'The coordinator is never listed in the roster; remove its roster field.');
      } else if (agent?.roster === undefined) {
        warn('agent-roster', label, 'No roster line; add "roster" (one line the coordinator sees) or "roster": false to hide it.');
      } else if (agent.roster !== false && (typeof agent.roster !== 'string' || !agent.roster.trim())) {
        warn('agent-roster', label, 'roster must be one line of text or false.');
      } else if (typeof agent.roster === 'string') {
        const { shape, suspicious } = rosterTextProblems(agent.roster);
        if (shape.length > 0) warn('agent-roster-length', label, `Roster line ${shape.join('; ')}.`);
        if (suspicious.length > 0) warn('roster-suspicious', label, `Roster line ${suspicious.join('; ')}.`);
      }
      const contract = typeof agent?.contract === 'string' ? agent.contract : '';
      if (tools.some((tool) => RUN_TOOLS.includes(tool)) && tools.includes('dispatch') && !RUN_NOTE.test(contract)) {
        warn('agent-run-dispatch', label, 'Agent combines run/execute with dispatch but its contract has no "Run note" section.');
      }
      if (tools.includes('dispatch') && name !== 'coordinator') {
        warn('agent-dispatch-specialist', label, 'Only the coordinator starts agents: "dispatch" is left out of this agent\'s rendered tools. Remove it, or let the coordinator dispatch the roles this agent needs.');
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
    let checked = null;
    if (error) warn('pack-manifest', manifestFile, `pack.json is missing or invalid: ${error.message}`);
    else {
      checked = checkPackManifest({ manifest, dirName: pack, origin: 'repo', cairnVersion, orgPacks });
      for (const item of checked.findings) findings.push({ rule: item.rule, severity: item.severity, file: manifestFile, message: item.message });
      const contributes = manifest && typeof manifest === 'object' && manifest.contributes && typeof manifest.contributes === 'object' ? manifest.contributes : {};
      for (const [kind, target] of Object.entries(contributes)) {
        if (typeof target !== 'string' || !existsSync(join(dir, target))) warn('pack-manifest', manifestFile, `contributes.${kind} points to a missing path.`);
      }
      scanText(manifestFile, readFileSync(manifestPath, 'utf8'));
      lintPackIdentity(dir, pack, manifest, checked);
    }
    if (existsSync(join(dir, 'agents.json'))) lintAgents(join(dir, 'agents.json'), pack, manifest);
    for (const item of declarations.filter((entry) => entry.pack === pack)) {
      const file = display(item.file);
      for (const problem of item.problems) warn('mcp-manifest', file, `MCP declaration: ${problem}.`);
      if (item.problems.length === 0) {
        if (seenServers.has(item.value.name)) warn('mcp-manifest', file, `MCP server "${item.value.name}" is already declared in ${seenServers.get(item.value.name)}.`);
        else seenServers.set(item.value.name, file);
      }
      const secret = secretIn(item.text);
      if (secret) warn('contract-secret', file, `MCP declaration looks like it contains a ${secret}.`);
      scanText(file, item.text);
    }
    // Branding: an invalid `cairn.branding/2` file is an error; a valid /1 file never is.
    const branding = manifest?.contributes?.branding;
    if (typeof branding === 'string' && existsSync(join(dir, branding))) {
      for (const item of readBrand(join(dir, branding)).findings) {
        findings.push({ rule: item.rule, severity: item.severity, file: display(join(dir, branding, item.file)), message: item.message });
      }
    }
    const builtins = manifest?.contributes?.builtins;
    if (typeof builtins === 'string' && existsSync(join(dir, builtins))) {
      const file = display(join(dir, builtins));
      const { value: data, error: invalid } = readJson(join(dir, builtins));
      let entries = [];
      try {
        if (invalid) throw invalid;
        entries = allowList(data);
      } catch (problem) {
        warn('builtin-allowlist', file, `Built-in agent allowlist is unreadable: ${problem.message}.`);
      }
      for (const entry of entries) {
        for (const problem of builtinProblems(entry, { agentNames })) warn('builtin-allowlist', `${file}#${entry?.name ?? '?'}`, `${problem}.`);
      }
    }
    const modes = manifest?.contributes?.modes;
    if (typeof modes === 'string' && existsSync(join(dir, modes))) {
      const file = display(join(dir, modes));
      const { value: data, error: invalid } = readJson(join(dir, modes));
      const problems = invalid ? [`is unreadable: ${invalid.message}`] : readModes(data).problems;
      for (const problem of problems) warn('pack-modes', file, `Coordinator modes: ${problem}.`);
    }
    if (typeof manifest?.contributes?.presets === 'string') {
      presetRecords ??= readPackRecords({ root, external: false });
      for (const item of packPresetFindings({ dir, pack, layer: checked?.layer, records: presetRecords })) findings.push(item);
    }
    const instructions = join(dir, 'instructions.md');
    if (existsSync(instructions)) {
      const text = readFileSync(instructions, 'utf8');
      if (secretIn(text)) warn('contract-secret', display(instructions), 'Instructions look like they contain a secret.');
      scanText(display(instructions), text);
    }
    if (existsSync(join(dir, 'SKILL.md'))) lintSkill(join(dir, 'SKILL.md'), null, pack);
    const skills = join(dir, 'skills');
    if (existsSync(skills)) {
      for (const entry of readdirSync(skills, { withFileTypes: true }).filter((item) => item.isDirectory())) {
        const skillPath = join(skills, entry.name, 'SKILL.md');
        if (existsSync(skillPath)) lintSkill(skillPath, entry.name, pack);
        else warn('skill-name', display(join(skills, entry.name)), 'Skill folder has no SKILL.md.');
      }
    }
  };

  for (const dir of packDirs) lintPack(dir);
  for (const pair of overlappingSkills(skillDescriptions)) {
    warn('skill-overlap', pair.file, `Description shares ${Math.round(pair.share * 100)} % of its words with ${pair.other}; an agent may load the wrong one. Say what sets them apart.`);
  }
  if (repoRoot) lintRepoLeaks();
  else lintOrgTerms();
  try { lintPersonalRoot(); } catch (error) { warn('pack-manifest', 'personal', `The personal pack could not be checked: ${error.message}`); }
  for (const [server, pack] of declared) {
    if (!requested.has(server)) info('mcp-unused', `${pack}/mcp`, `MCP server "${server}" is declared but no agent requests mcp:${server}.`);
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
  const errors = findings.filter(({ severity }) => severity === 'error').length;
  const warnings = findings.filter(({ severity }) => severity === 'warn').length;
  const infos = findings.length - errors - warnings;
  return `${lines.join('\n')}\n${errors > 0 ? `${errors} error(s), ` : ''}${warnings} warning(s), ${infos} info.`;
}

// `info` findings report a deliberate choice (for example an unrestricted agent) and never fail --strict.
export const lintBlocking = (findings) => findings.filter(({ severity }) => severity !== 'info');
// Errors (pack identity, coach protection, organisation terms) fail `cairn lint` without --strict.
export const lintErrors = (findings) => findings.filter(({ severity }) => severity === 'error');
