// `cairn brain connect`: make a folder, or a git repository, your main brain (what Setup step 3 does).
//   cairn brain connect <folder>                                   connect a folder on this computer
//   cairn brain connect <owner/name | https URL> [--ref B] [--into DIR] [--no-pull] [--dry-run] [--json]
// A repository is cloned into ~/Cairn/brains/<name> (or DIR/<name>) as a normal git clone, after git
// confirms it can read it; "Pull connected brains" is turned on unless --no-pull. Git signs in with the
// credential manager already set up: Cairn never asks for, reads or stores a password or token.
import { cairnHome } from '../../core/install/state.mjs';
import { looksLikeRepo } from '../../core/brain/github-brain.mjs';
import { applyVaultRepo, vaultPlan, vaultRepoPlan, writeVaultConfig } from '../../core/hub/vault.mjs';

const USAGE = 'Usage: cairn brain connect <folder | owner/name | https URL> [--ref <branch>] [--into <folder>] [--no-pull] [--dry-run] [--json]';

function parse(options) {
  const parsed = { target: null, ref: undefined, into: undefined, keepPulled: true, dryRun: false, json: false };
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (option === '--json') parsed.json = true;
    else if (option === '--dry-run') parsed.dryRun = true;
    else if (option === '--no-pull') parsed.keepPulled = false;
    else if (option === '--ref' || option === '--into') {
      const value = options[++index];
      if (!value || value.startsWith('--')) throw new Error(`${option} requires a value`);
      parsed[option.slice(2)] = value;
    } else if (option.startsWith('--')) throw new Error(`Unknown brain connect option: ${option}\n${USAGE}`);
    else if (parsed.target) throw new Error(`One folder or repository only.\n${USAGE}`);
    else parsed.target = option;
  }
  if (!parsed.target) throw new Error(USAGE);
  return parsed;
}

export async function runBrainConnect(options, { home = cairnHome(), git, userHome } = {}) {
  let parsed;
  try {
    parsed = parse(options);
    const out = (value, lines) => process.stdout.write(parsed.json ? `${JSON.stringify(value, null, 2)}\n` : `${lines.filter(Boolean).join('\n')}\n`);
    if (looksLikeRepo(parsed.target)) {
      const plan = await vaultRepoPlan({ repo: parsed.target, ref: parsed.ref, into: parsed.into, keepPulled: parsed.keepPulled }, { home, ...(git ? { git } : {}), ...(userHome ? { userHome } : {}) });
      if (parsed.dryRun) {
        out({ preview: true, plan }, [`Would connect ${plan.repo.path} as your brain:`, ...plan.writes.map((w) => `  writes ${w}`), ...plan.notes.map((n) => `  - ${n}`)]);
        return 0;
      }
      if (!plan.reuse) process.stderr.write(`Cloning ${plan.repo.url} into ${plan.path} (git signs in; Cairn never stores a password)...\n`);
      const { result, notes } = await applyVaultRepo(plan, { home, ...(git ? { git } : {}) });
      out({ preview: false, plan, result, notes }, [
        `Connected ${plan.repo.path} as your brain: ${result.after}${result.branch ? ` (${result.branch})` : ''}`,
        result.keepPulled ? 'Kept pulled by the "Pull connected brains" job (fast-forward only). Push your notes with `cairn brain sync --push`.' : 'Pull it with `cairn brain sync --pull`; push with `cairn brain sync --push`.',
        ...notes.map((n) => `  - ${n}`),
      ]);
      return 0;
    }
    if (parsed.ref || parsed.into || !parsed.keepPulled) throw new Error('--ref, --into and --no-pull apply to a repository, not to a folder.');
    const plan = vaultPlan(parsed.target, { home });
    if (parsed.dryRun) {
      out({ preview: true, plan }, [`Would connect ${plan.path} (${plan.kind}) as your brain; writes ${plan.configFile}.`, ...plan.notes.map((n) => `  - ${n}`)]);
      return 0;
    }
    const written = writeVaultConfig(plan.path, { home });
    out({ preview: false, plan, result: written }, [`Connected ${plan.path} as your brain.`, ...plan.notes.map((n) => `  - ${n}`)]);
    return 0;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
}

/**
 * `cairn brain add [<id>] --git <owner/name | URL> ...`: the id defaults to the repository name. With
 * `--access write` the brain is a working copy you edit (~/Cairn/brains/<id>, or --into <folder>/<id>),
 * done here with the hub's own plan; without it the bridge makes Cairn's pinned read-only clone.
 * Returns null when this is not a git add, so the caller goes on with the bridge.
 */
export async function runBrainAddGit(options, { home = cairnHome(), git, userHome, bridge } = {}) {
  const gitAt = options.indexOf('--git');
  if (gitAt < 0) return null;
  const args = [...options];
  if (!args[0] || args[0].startsWith('--')) {
    try {
      const { parseRepoInput } = await import('../../core/brain/github-brain.mjs');
      args.unshift(parseRepoInput(args[gitAt + 1] ?? '').id);
    } catch (error) {
      process.stderr.write(`${error.message}\n`);
      return 1;
    }
  }
  const accessAt = args.indexOf('--access');
  if (accessAt < 0 || args[accessAt + 1] !== 'write') return bridge(args);
  try {
    const { brainAddPlan, applyBrainAdd } = await import('../../core/hub/brains.mjs');
    const { findVault } = await import('../../core/brain/config.mjs');
    const [id, ...rest] = args;
    const body = { id, source: 'git', access: 'write' };
    const keys = { '--git': 'url', '--ref': 'ref', '--into': 'into', '--kind': 'kind', '--policy': 'policy', '--privacy-ceiling': 'privacyCeiling', '--encryption': 'encryption', '--format': 'format', '--classification': 'classification' };
    for (let index = 0; index < rest.length; index += 1) {
      const option = rest[index];
      if (option === '--access') { index += 1; continue; }
      if (option === '--json' || option === '--dry-run') continue;
      if (!keys[option]) throw new Error(`${option} does not apply to a brain you edit from git. Options: ${Object.keys(keys).join(', ')}, --access write, --dry-run`);
      const value = rest[++index];
      if (value === undefined || value.startsWith('--')) throw new Error(`${option} requires a value`);
      body[keys[option]] = value;
    }
    const vault = findVault();
    if (!vault) throw new Error('Connect your main brain first (cairn brain connect <folder | owner/name>): other brains are registered in it.');
    const plan = brainAddPlan(body, { vault, home, ...(userHome ? { userHome } : {}) });
    if (rest.includes('--dry-run')) {
      process.stdout.write(`${[`Would add ${plan.id}:`, ...plan.writes.map((w) => `  writes ${w}`), ...plan.notes.map((n) => `  - ${n}`)].join('\n')}\n`);
      return 0;
    }
    process.stderr.write(`Cloning ${plan.url} into ${plan.path} (git signs in; Cairn never stores a password)...\n`);
    const { result, notes } = await applyBrainAdd(plan, { vault, home, ...(git ? { git } : {}) });
    process.stdout.write(`${[`Added ${result.id}: ${result.path}${result.editable ? ' (a git clone you edit; push with `cairn brain sync --brain ' + result.id + ' --push`)' : ' (read-only)'}`, ...notes.filter((n) => !/^Cairn clones/.test(n)).map((n) => `  - ${n}`)].join('\n')}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
}
