// `cairn pack validate`: the pack contract, checked on one pack folder (docs/SPEC.md, "Pack contract").
// Fail closed: `cairn pack add` and `cairn pack update` install nothing unless this returns `ok`.
// Read-only and offline; never runs anything from the pack.
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { readBrand } from '../branding/read.mjs';
import { PERSONAL_PACK } from '../personal/pack.mjs';
import { MODULES_SINCE, modulePartProblems, readModules } from '../pack-modules.mjs';
import { getPacksRoot, readPackFolder, readPackRecords, recordModuleProblems } from '../packs.mjs';
import { satisfies } from '../spec/semver.mjs';
import { packPresetFindings } from '../presets.mjs';
import { packPolicyFindings } from '../policy/org.mjs';
import { scanDirectory } from '../security/scan.mjs';
import { hashDirectory } from '../spec/hash.mjs';
import { ACTIVE_KINDS } from '../spec/kinds.mjs';
import { replayExamples } from '../recipes/run.mjs';
import { capabilitiesOf } from './capabilities.mjs';
import { buildPackCard } from './card.mjs';
import { packDefinitionFindings, placeholderIn } from '../lint/definitions.mjs';
import { validateTemplate } from '../brain/templates/validate.mjs';
import { MANIFEST_FILE } from '../brain/templates/registry.mjs';
import { PACK_SCHEMA } from '../spec/migrate/schema.mjs';
import { PROTECTED_OWNER, canonicalName, protectedNames } from '../spec/protected.mjs';

// The contract an external pack is checked against. A new major means packs must change to stay
// valid; rules added within a major only ever start as warnings.
export const PACK_CONTRACT = 'cairn.pack-contract/1';
export const PACK_LIMITS = Object.freeze({ files: 2000, fileBytes: 5 * 1024 * 1024, totalBytes: 50 * 1024 * 1024 });
const IGNORED = new Set(['.git', 'node_modules']);

function walk(root) {
  const files = [];
  const links = [];
  const special = [];
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const display = relative(root, path).split(sep).join('/');
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) links.push(display);
      else if (stat.isDirectory()) { if (!IGNORED.has(entry.name)) visit(path); } else if (stat.isFile()) files.push({ path: display, size: stat.size });
      else special.push(display);
    }
  };
  visit(root);
  return { files, links, special };
}

// Agent, skill, MCP server and coordinator mode names the packs shipped with Cairn already define.
function shippedNames() {
  const names = { agent: new Map(), skill: new Map(), mcp: new Map(), mode: new Map() };
  for (const record of readPackRecords({ root: getPacksRoot(), external: false })) {
    if (record.skip || record.origin !== 'repo') continue;
    const folder = readPackFolder(record.dir, { id: record.id, origin: 'repo' });
    if (!folder.artifacts) continue;
    for (const { name } of folder.artifacts.agents) names.agent.set(canonicalName(name), record.id);
    for (const { name } of folder.artifacts.skills) names.skill.set(canonicalName(name), record.id);
    for (const { name } of folder.artifacts.servers) names.mcp.set(canonicalName(name), record.id);
    for (const { name } of folder.artifacts.modes) names.mode.set(canonicalName(name), record.id);
  }
  return names;
}

/**
 * Checks the pack folder `dir` against the contract.
 * @returns {{contract: string, ok: boolean, path: string,
 *   pack: null | {id, version, title, description, cairn, sha256, files: number, bytes: number,
 *     contributes: Record<string, string>, agents: string[], skills: string[], modes: string[], mcp: Array<{name, managed, command?}>,
 *     capabilities: {mcp, autoApprove, skills, agents, facts} (core/pack-source/capabilities.mjs)},
 *   findings: Array<{rule, severity: 'error'|'warn'|'info', message, file?}>}}
 * `ok` is false when any finding is an error (`strict`: or a warning). `layer: 'org'` checks the
 * pack as an organisation pack its user trusts (`cairn pack add --org`); the default is contribution.
 */
export function validatePack(dir, { strict = false, layer = 'contribution' } = {}) {
  const path = resolve(dir);
  const findings = [];
  const add = (rule, severity, message, file) => findings.push({ rule, severity, message, ...(file ? { file } : {}) });
  const done = (pack) => {
    const blocking = findings.filter(({ severity }) => severity === 'error' || (strict && severity === 'warn'));
    return { contract: PACK_CONTRACT, ok: blocking.length === 0, path, pack, findings };
  };
  if (!existsSync(path) || !lstatSync(path).isDirectory()) {
    add('pack-folder', 'error', `${path} is not a folder.`);
    return done(null);
  }
  if (!existsSync(join(path, 'pack.json'))) {
    add('pack-manifest', 'error', 'pack.json is missing at the root of the pack.', 'pack.json');
    return done(null);
  }

  // 1. Files: only regular files, inside the limits.
  const tree = walk(path);
  for (const link of tree.links) add('pack-link', 'error', `${link} is a link; a pack holds regular files only.`, link);
  for (const file of tree.special) add('pack-link', 'error', `${file} is not a regular file.`, file);
  const bytes = tree.files.reduce((sum, { size }) => sum + size, 0);
  if (tree.files.length > PACK_LIMITS.files) add('pack-size', 'error', `The pack has ${tree.files.length} files; the limit is ${PACK_LIMITS.files}.`);
  if (bytes > PACK_LIMITS.totalBytes) add('pack-size', 'error', `The pack is ${bytes} bytes; the limit is ${PACK_LIMITS.totalBytes}.`);
  for (const { path: file, size } of tree.files) {
    if (size > PACK_LIMITS.fileBytes) add('pack-size', 'error', `${file} is ${size} bytes; the limit per file is ${PACK_LIMITS.fileBytes}.`, file);
  }

  // 2. Manifest: the same check the loader runs, as an external pack.
  if (!['contribution', 'org'].includes(layer)) throw new Error(`An external pack is a contribution or an org pack, not ${layer}.`);
  const record = readPackFolder(path, { origin: 'external', grant: layer === 'org' ? 'org' : null });
  for (const finding of record.findings) {
    // The layer claim is checked below against the layer the pack is added as, with a clearer message.
    if (finding.rule === 'schema-migrate' || finding.rule === 'pack-layer-claim') continue;
    // A pack made for another Cairn: say what to do, since `pack add` and `pack update` stop here.
    const hint = finding.rule === 'cairn-version-unsatisfied' ? ' Use a version of the pack made for this Cairn (another --ref), or update Cairn.' : '';
    add(finding.rule, finding.severity, `${finding.message}${hint}`, 'pack.json');
  }
  const manifest = record.manifest;
  if (!manifest) return done(null);
  if (record.schema && record.schema.from !== record.schema.to) add('pack-schema', 'error', `pack.json must declare "schema": "${PACK_SCHEMA}".`, 'pack.json');
  if (manifest.name === PERSONAL_PACK) add('pack-id-reserved', 'error', 'Pack id "personal" is reserved for the user layer.', 'pack.json');
  if (manifest.cairn === undefined) add('pack-cairn-range', 'error', 'An external pack must declare the Cairn versions it works with ("cairn": ">=0.9 <1").', 'pack.json');
  if (record.claimed !== null && record.claimed !== layer) {
    add('pack-layer-claim', 'error', record.claimed === 'org' && layer === 'contribution'
      ? 'The pack claims the org layer. Only its user can grant it: add it with `cairn pack add <source> --org` (or validate with `--org`), or remove "layer" from pack.json.'
      : `An external ${layer} pack cannot claim "layer": "${record.claimed}"; remove it or set it to "${layer}".`, 'pack.json');
  }
  // Only an org pack may declare a policy; an org pack's policy must be valid (core/policy/org.mjs).
  for (const finding of packPolicyFindings(path, { layer })) add(finding.rule, finding.severity, finding.message, finding.file);
  if (layer === 'org' && !Array.isArray(manifest.identity?.terms)) add('pack-identity', 'info', 'An org pack can list "identity.terms" (the words that identify the organisation), so a Cairn checkout can keep them out of its own files.', 'pack.json');
  if (typeof manifest.title !== 'string') add('pack-title', 'warn', 'Add a "title": it is what people see in `cairn pack list` and the hub.', 'pack.json');
  if (typeof manifest.description !== 'string') add('pack-description', 'warn', 'Add a "description" saying what the pack is for.', 'pack.json');
  if (manifest.defaultEnabled === true) add('pack-default-enabled', 'warn', '"defaultEnabled": true is ignored for an external pack: the user enables it with `cairn pack enable`.', 'pack.json');
  if (record.contributes.length === 0 && !findings.some(({ severity }) => severity === 'error')) add('pack-empty', 'warn', 'The pack contributes nothing ("contributes" is empty).', 'pack.json');
  for (const { key, path: target } of record.contributes) {
    if (!existsSync(join(path, target))) add('contributes-path', 'error', `contributes.${key} points at ${target}, which is missing.`, target);
  }

  // A pack's brain is a Cairn brain folder: without _brain/config.json Cairn could not register it.
  for (const { kind, path: target } of record.contributes) {
    if (kind !== 'brain' || !existsSync(join(path, target))) continue;
    if (!existsSync(join(path, target, '_brain', 'config.json'))) add('pack-brain', 'error', `contributes.brain points at ${target}, which is not a Cairn brain (no _brain/config.json).`, target);
  }

  // Brain templates: each folder must pass the same gate as `cairn brain template validate`, carry the
  // folder's name as its id (how people name it in `cairn init --template`), and hold the author's own text.
  for (const { kind, path: target } of record.contributes) {
    if (kind !== 'brain-template' || !existsSync(join(path, target))) continue;
    const folders = readdirSync(join(path, target), { withFileTypes: true }).filter((entry) => entry.isDirectory());
    if (!folders.length) add('pack-brain-template', 'error', `contributes.brainTemplates points at ${target}, which holds no template folder.`, target);
    for (const folder of folders) {
      const where = `${target.replace(/\/$/, '')}/${folder.name}`;
      const dir = join(path, target, folder.name);
      if (!existsSync(join(dir, MANIFEST_FILE))) { add('pack-brain-template', 'error', `${where} has no ${MANIFEST_FILE}.`, where); continue; }
      const report = validateTemplate(dir);
      for (const finding of report.findings) add('pack-brain-template', 'error', `${finding.code}: ${finding.message}`, where);
      if (report.template?.id && report.template.id !== folder.name) add('pack-brain-template', 'error', `${where}/${MANIFEST_FILE} has id "${report.template.id}": a template's id is its folder name.`, where);
      const left = placeholderIn(readFileSync(join(dir, MANIFEST_FILE), 'utf8'));
      if (left) add('placeholder-left', 'warn', `${where}/${MANIFEST_FILE} still has template text ("${left}"); write your own.`, where);
    }
  }

  // Branding is data the presenter trusts: an invalid `cairn.branding/2` brand fails the contract
  // (a valid /1 brand never does), so a broken brand is caught before the pack is added.
  for (const { kind, path: target } of record.contributes) {
    if (kind !== 'branding' || !existsSync(join(path, target))) continue;
    for (const finding of readBrand(join(path, target)).findings) add(finding.rule, finding.severity, finding.message, `${target}${finding.file}`);
  }

  // 3. Artifacts: readable, well named, and adding to Cairn rather than replacing what it ships.
  const artifacts = record.artifacts ?? { agents: [], skills: [], servers: [], builtins: [], modes: [], recipes: [], problems: [] };
  for (const problem of artifacts.problems) add('pack-artifact', 'error', problem);
  const names = {
    agent: artifacts.agents.map(({ name }) => name),
    skill: artifacts.skills.map(({ name }) => name),
    mcp: artifacts.servers.map(({ name }) => name),
    mode: artifacts.modes.map(({ name }) => name),
  };
  const taken = [
    ...protectedNames('agent', names.agent).map((name) => `agent "${name}"`),
    ...protectedNames('skill', names.skill).map((name) => `skill "${name}"`),
  ];
  if (taken.length > 0) add('coach-protected', 'error', `The pack defines ${taken.join(', ')}, which only the ${PROTECTED_OWNER} pack may define.`);
  const shipped = shippedNames();
  for (const kind of ['agent', 'skill', 'mcp', 'mode']) {
    for (const name of names[kind]) {
      const owner = shipped[kind].get(canonicalName(name));
      if (owner && owner !== manifest.name) {
        add('pack-replaces-core', 'error', `${kind} "${name}" is already defined by the ${owner} pack shipped with Cairn. A pack adds to Cairn and never replaces it: choose another name (for example "${kind === 'mode' ? `${manifest.name.toUpperCase().replaceAll('-', '_')}_${name}`.slice(0, 24) : `${manifest.name}-${name}`}").`);
      }
    }
  }
  if (artifacts.modes.length > 0) add('pack-modes', 'info', `The pack adds coordinator modes (${names.mode.join(', ')}); their routes and rules are loaded in the coordinator on every turn once the pack is enabled.`);
  if (artifacts.builtins.length > 0) add('pack-builtins', 'warn', 'The pack allows harness built-in agents (builtins); the user sees them in the roster once the pack is enabled.');
  // Optional modules: shape, names and what a mode needs are the contract; the rest is advice for the author.
  if (manifest.modules !== undefined || manifest.profiles !== undefined) {
    const problems = recordModuleProblems({ ...record, artifacts });
    for (const problem of problems) add('pack-modules', 'error', problem, 'pack.json');
    if (!problems.length) {
      for (const warning of modulePartProblems(readModules(manifest), artifacts).warnings) add('module-needs', 'warn', warning, 'pack.json');
      if (manifest.cairn === undefined || ['1.0.0', '1.1.0', '1.2.0'].some((version) => satisfies(version, manifest.cairn))) add('module-old-cairn', 'info', `A Cairn older than ${MODULES_SINCE} does not know modules and turns on the whole pack. Ask for "cairn": ">=${MODULES_SINCE.replace(/\.0$/, '')}" when that matters.`, 'pack.json');
    }
  }
  const capabilities = capabilitiesOf(artifacts);
  for (const skill of capabilities.skills) {
    const what = [skill.allowedTools ? `pre-approves tools (allowed-tools: ${skill.allowedTools})` : null, skill.hooks ? 'declares hooks' : null,
      skill.shell ? `runs a shell command when it loads (${skill.shell})` : null].filter(Boolean).join(', ');
    add('pack-skill-capabilities', 'warn', `Skill "${skill.name}" ${what}: a tool that loads it can run commands without asking. Read it before you enable the pack.`);
  }
  for (const server of artifacts.servers) {
    if (server.managed) add('pack-mcp-managed', 'warn', `MCP server "${server.name}" is managed: enabling the pack writes its command into the user's tool configuration (${[server.command, ...(server.args ?? [])].filter(Boolean).join(' ') || server.url || 'no command'}).`);
  }

  // Recipes: each example is replayed, so a pack whose recipe does not give the answer it promises is not added.
  // Safe here: Cairn carries out the steps itself, on files of the pack (core/recipes/run.mjs).
  const replayUntil = Date.now() + 30_000;
  for (const recipe of artifacts.recipes ?? []) {
    if (Date.now() > replayUntil) { add('recipe-example', 'error', 'The examples of the recipes take more than 30 seconds together: make them smaller.'); break; }
    if (!recipe.examples.length) add('recipe-untested', 'warn', `Recipe "${recipe.name}" has no example: nothing proves what it answers. Add "examples" with an input and the answer you expect.`, recipe.file);
    for (const { title, ok, problem } of replayExamples(recipe)) if (!ok) add('recipe-example', 'error', `Recipe "${recipe.name}", ${title}: ${problem}`, recipe.file);
  }

  // Presets: their references must resolve against the packs shipped with Cairn and the pack itself.
  // A pack that is not installed here may be added later, so naming one is a warning.
  if (record.contributes.some(({ kind }) => kind === 'preset')) {
    const known = [...readPackRecords({ root: getPacksRoot(), external: false }).filter((item) => item.id !== manifest.name), record];
    for (const finding of packPresetFindings({ dir: path, pack: manifest.name, layer, records: known, unknownPack: 'warn' })) {
      add(finding.rule, finding.severity, finding.message, finding.file.slice(manifest.name.length + 1));
    }
  }

  // Best practices for the definitions themselves (descriptions that say when, roster lines, tools,
  // budgets, no template text left): the checks `cairn lint` runs on the packs Cairn ships. Warnings, so
  // only `--strict` (and the CI job `cairn pack new` writes) fails on them. Secrets (step 4) and coach
  // protection (above) are already errors of the contract.
  for (const item of packDefinitionFindings(path)) {
    if (item.rule === 'contract-secret' || item.severity === 'error') continue;
    add(item.rule, item.severity, item.message, item.file);
  }

  // 4. No secrets.
  for (const finding of scanDirectory(path).findings) add('pack-secret', 'error', `${finding.file}:${finding.line} looks like a secret (${finding.category}).`, finding.file);

  // 5. Housekeeping a pack repository should have.
  const has = (name) => tree.files.some(({ path: file }) => file.toLowerCase() === name);
  if (!has('readme.md')) add('pack-readme', 'warn', 'Add a README.md saying what the pack does and how to add it.');
  if (!tree.files.some(({ path: file }) => /^licen[cs]e(\.[a-z]+)?$/i.test(file))) add('pack-license', 'info', 'No LICENSE file: say under which terms the pack may be used (or that it is private).');

  let sha256 = null;
  try { sha256 = hashDirectory(path).sha256; } catch (error) { add('pack-hash', 'error', `The pack cannot be hashed: ${error.message}`); }
  const kinds = new Set(ACTIVE_KINDS.map(({ key }) => key));
  // The pack card (core/pack-source/card.mjs): measured here, compared with the author's card.json. 
  let card = null;
  {
    const built = buildPackCard(path, { manifest, requires: record.requires, artifacts, capabilities, sha256, files: tree.files.length, bytes, contributes: manifest.contributes });
    card = built.card;
    for (const finding of built.findings) add(finding.rule, finding.severity, finding.message, finding.file);
  }
  return done({
    id: manifest.name,
    version: record.version,
    title: manifest.title ?? null,
    description: manifest.description ?? null,
    cairn: manifest.cairn ?? null,
    sha256,
    files: tree.files.length,
    bytes,
    contributes: Object.fromEntries(Object.entries(manifest.contributes ?? {}).filter(([key]) => kinds.has(key))),
    agents: names.agent,
    skills: names.skill,
    modes: names.mode,
    recipes: (artifacts.recipes ?? []).map(({ name }) => name),
    mcp: artifacts.servers.map(({ name, managed, command, args, url }) => ({ name, managed: Boolean(managed), ...(command ? { command: [command, ...(args ?? [])].join(' ') } : {}), ...(url ? { url } : {}) })),
    capabilities,
    ...(card ? { card } : {}),
  });
}
