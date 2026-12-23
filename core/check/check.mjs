import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { renderedSkills } from '../../adapters/skills.mjs';
import { lintDefinitions } from '../lint/definitions.mjs';
import { packFindings, selectedPackAgents, withPackReads, withPacksHome } from '../packs.mjs';
import { kiroWorkflows } from '../../adapters/kiro/index.mjs';
import { personalRoot, personalProblems } from '../personal/pack.mjs';
import { policyReport } from '../policy/org.mjs';
import { measureBudget } from './budget.mjs';
import { kiroConformance } from './kiro.mjs';

function listFiles(root) {
  const files = [];
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) visit(path);
      else files.push(relative(root, path).split(sep).join('/'));
    }
  };
  if (existsSync(root)) visit(root);
  return files.sort();
}

// Renders every adapter into <out>/<adapter>/<path below the user home>.
async function renderInto(out, home, adapters, packs, findings) {
  const root = join(home, '.cairn');
  for (const adapter of adapters) {
    let entries;
    try {
      entries = await adapter.render({ home: root, packs: new Set(packs) });
    } catch (error) {
      findings.push({ check: 'determinism', rule: 'render-failed', severity: 'warn', file: String(adapter?.id), message: `Render failed: ${error.message}` });
      continue;
    }
    const written = new Set();
    for (const entry of entries ?? []) {
      const below = relative(home, resolve(entry.path));
      if (below.startsWith('..') || isAbsolute(below)) {
        findings.push({ check: 'determinism', rule: 'render-outside-home', severity: 'warn', file: `${adapter.id}:${entry.path}`, message: 'Rendered path is outside the install home; not compared.' });
        continue;
      }
      let file = join(out, adapter.id, below);
      if (written.has(file)) file = `${file}.${written.size}`;
      written.add(file);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, entry.content);
    }
  }
}

export async function checkDeterminism({ adapters, packs }) {
  const scratch = mkdtempSync(join(tmpdir(), 'cairn-check-'));
  const findings = [];
  try {
    const home = join(scratch, 'home');
    const first = join(scratch, 'first');
    const second = join(scratch, 'second');
    await renderInto(first, home, adapters, packs, findings);
    await renderInto(second, home, adapters, packs, []);
    const left = listFiles(first);
    const right = listFiles(second);
    const differing = [...new Set([...left, ...right])].sort().filter((file) => {
      const a = join(first, file);
      const b = join(second, file);
      return !existsSync(a) || !existsSync(b) || !readFileSync(a).equals(readFileSync(b));
    });
    for (const file of differing) {
      findings.push({ check: 'determinism', rule: 'render-determinism', severity: 'warn', file, message: 'Two renders of the same install differ.' });
    }
    return { files: left, differing, findings };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

// A personal skill that shares a name with a rendered core skill (in any letter case) is not rendered
// (core wins), and neither is one whose folder name is not kebab-case; say so.
export function personalFindings({ home, packs }) {
  const { collisions, invalid, reserved = [] } = renderedSkills(resolve(home), new Set(packs));
  return [
    ...personalProblems(resolve(home)).map(({ kind, path, message }) => ({
      check: 'personal', rule: 'personal-pack-unreadable', severity: 'warn', file: path, message: `${message} (${kind})`,
    })),
    ...reserved.map(({ name }) => ({
      check: 'personal',
      rule: 'coach-protected',
      severity: 'error',
      file: `packs/personal/skills/${name}/SKILL.md`,
      message: `Personal skill "${name}" is not rendered: only the core pack may define that name (the coach's skills are protected).`,
    })),
    ...collisions.map(({ name, corePack }) => ({
      check: 'personal',
      rule: 'personal-skill-collision',
      severity: 'warn',
      file: `packs/personal/skills/${name}/SKILL.md`,
      message: `Personal skill "${name}" is not rendered: pack ${corePack} ships a skill with that name (core wins). Rename it.`,
    })),
    ...invalid.map(({ name }) => ({
      check: 'personal',
      rule: 'personal-skill-invalid-name',
      severity: 'warn',
      file: `packs/personal/skills/${name}/SKILL.md`,
      message: `Personal skill folder "${name}" is not rendered: skill names must be lowercase kebab-case. Rename the folder.`,
    })),
  ];
}

// What the enabled packs did not load or had to resolve: skipped packs, requires, collisions, unknown names.
export function packCheckFindings({ home, packs }) {
  return packFindings({ home, packs: [...packs], manifest: false }).findings.map((finding) => ({
    check: 'packs',
    rule: finding.rule,
    severity: finding.severity,
    file: finding.pack ? `packs/${finding.pack}` : 'config.json',
    message: finding.message,
  }));
}

// Organisation policy (core/policy/org.mjs): a policy.json outside an org pack, an invalid policy, and
// every violation of the current config.
export function policyCheckFindings({ home }) {
  const report = policyReport({ home: resolve(home) });
  return [
    ...report.findings.map(({ rule, severity, pack, message }) => ({ check: 'policy', rule, severity, file: pack ? `packs/${pack}/policy.json` : 'config.json', message })),
    ...report.violations.map(({ rule, pack, message, reason }) => ({ check: 'policy', rule, severity: 'warn', file: 'config.json', message: `${message} (org policy of ${pack}${reason ? `: ${reason}` : ''})` })),
  ];
}

// The Kiro render of this install, checked for dispatch and file formats (./kiro.mjs).
export async function kiroFindings({ home, packs, adapters }) {
  const adapter = (adapters ?? []).find(({ id }) => id === 'kiro');
  if (!adapter) return [];
  try {
    const selection = new Set(packs);
    const entries = await adapter.render({ home: resolve(home), packs: selection });
    // A mode flow that cannot become a Kiro workflow is left out of the render: say so and why.
    const roles = selectedPackAgents(selection).map(({ name }) => name);
    const flows = kiroWorkflows(selection, roles).filter(({ problems }) => problems.length).map(({ mode, pack, problems }) => ({
      check: 'kiro', rule: 'kiro-workflow', severity: 'warn', file: `${pack}/modes.json#${mode}`,
      message: `The flow of mode ${mode} is not rendered as a Kiro workflow: ${problems.join('; ')}.`,
    }));
    return [...kiroConformance(entries), ...flows];
  } catch (error) {
    return [{ check: 'kiro', rule: 'render-failed', severity: 'warn', file: 'kiro', message: `Render failed: ${error.message}` }];
  }
}

export async function runChecks(options) {
  return withPacksHome(resolve(options.home), () => withPackReads(() => runChecksIn(options)));
}

async function runChecksIn({ home, packs, adapters, root }) {
  const lint = lintDefinitions({ root, personalRoot: personalRoot(resolve(home)) }).map((finding) => ({ check: 'lint', ...finding }));
  const budget = await measureBudget({ home, packs, adapters });
  const determinism = await checkDeterminism({ adapters, packs });
  const personal = personalFindings({ home, packs });
  const packChecks = packCheckFindings({ home, packs });
  const kiro = await kiroFindings({ home, packs, adapters });
  const policy = policyCheckFindings({ home });
  const findings = [...lint, ...packChecks, ...budget.findings, ...determinism.findings, ...personal, ...kiro, ...policy];
  return { packs: budget.packs, findings, lint: { count: lint.length }, budget, determinism };
}

export const blocking = (findings) => findings.filter(({ severity }) => severity !== 'info');
export const errors = (findings) => findings.filter(({ severity }) => severity === 'error');
