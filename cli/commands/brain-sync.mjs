// `cairn brain sync`: a brain's git backup state, and push / pull / fetch it on request.
//   cairn brain sync [--brain <id>|--all] [--json]          state only, no network
//   cairn brain sync --push [-m <message>] [--keep-private-local | --encrypted] [--yes]
//                                                           preview, then commit and push with --yes
//   cairn brain sync --pull | --fetch                        bring the remote's commits | refresh only
// When both sides have new commits, a pull and a push merge them note by note (core/brain/merge-brain.mjs).
//   cairn brain sync --mode shared|solo                      several people write in this brain, or one
// Without --yes a push only prints what it would send; the checks (secrets, key files, privacy-red
// notes that would leave in clear for anyone to read) run in both cases and a finding refuses it.
// --encrypted is your word that a sops, age or other label is true: Cairn cannot check it (this push only).
// --keep-private-local pushes the rest and keeps privacy-red notes on this computer (never committed).
import { setCollaboration, sharedRefusal, shareHere } from '../../core/brain/collaboration.mjs';
import { COLLABORATIONS, findVault } from '../../core/brain/config.mjs';
import { knownBrains, OWN_BRAIN } from '../../core/brain/route.mjs';
import { applyPull, applyPush, brainGitState, describeMerge, fetchBrain, pullPlan, pushPlan, syncSummary } from '../../core/brain/sync.mjs';
import { cairnHome } from '../../core/install/state.mjs';
import { writeMaintenanceJob } from '../../core/hub/maintenance.mjs';

const WORD = {
  clean: 'saved', changes: 'changes not saved', ahead: 'commits not pushed', behind: 'remote is ahead', diverged: 'diverged',
  'no-upstream': 'never pushed', 'no-remote': 'no remote (this computer only)', 'not-repo': 'not a git repository',
};

function parse(options) {
  const parsed = { brain: null, all: false, op: null, message: undefined, yes: false, json: false, keepPrivateLocal: false, trustEncryption: false, mode: null };
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (option === '--json') parsed.json = true;
    else if (option === '--all') parsed.all = true;
    else if (option === '--yes' || option === '-y') parsed.yes = true;
    else if (option === '--keep-private-local') parsed.keepPrivateLocal = true;
    else if (option === '--encrypted') parsed.trustEncryption = true;
    else if (option === '--push' || option === '--pull' || option === '--fetch') {
      if (parsed.op) throw new Error('Use one of --push, --pull or --fetch');
      parsed.op = option.slice(2);
    } else if (option === '--mode') {
      parsed.mode = options[++index];
      if (!COLLABORATIONS.includes(parsed.mode)) throw new Error(`--mode must be ${COLLABORATIONS.join(' or ')}`);
    } else if (option === '--brain') {
      parsed.brain = options[++index];
      if (!parsed.brain || parsed.brain.startsWith('--')) throw new Error('--brain requires a brain id');
    } else if (option === '-m' || option === '--message') {
      parsed.message = options[++index];
      if (parsed.message === undefined) throw new Error(`${option} requires a message`);
    } else throw new Error(`Unknown brain sync option: ${option}`);
  }
  if (parsed.all && (parsed.op || parsed.brain)) throw new Error('--all only lists the state of every brain');
  if (parsed.mode && (parsed.op || parsed.all)) throw new Error('--mode only changes the setting: use it alone, with --brain when needed');
  return parsed;
}

function brainFor(vault, id) {
  const found = knownBrains(vault).find((brain) => brain.id === (id ?? OWN_BRAIN));
  if (!found) throw new Error(`No brain named ${id}. See cairn brain list.`);
  if (!found.state?.reachable || !found.path) throw new Error(`${found.id} is not on this computer (${found.state?.reason ?? found.state?.state}).`);
  return { ...found, encryption: found.encryption ?? found.card?.encryption ?? 'none' };
}

function describe(id, state) {
  // A folder inside a repository is versioned by it: its state is read from there, limited to this folder.
  const inside = !state.isRepo ? state.enclosing : null;
  const lines = [`${id}: ${WORD[syncSummary(state)]}${inside ? ` (versioned by the repository ${inside.name})` : ''}`];
  const repo = inside ?? (state.isRepo ? state : null);
  if (!repo) return lines;
  if (inside) lines.push(`  repository  ${inside.name} (${inside.top}); what follows concerns this folder only`);
  if (repo.remote) lines.push(`  remote   ${repo.remoteName} ${repo.remote}`);
  if (repo.branch) lines.push(`  branch   ${repo.branch}${repo.upstream ? ` -> ${repo.upstream}` : ''}`);
  if (repo.upstreamCommit) lines.push(`  remote has  ${repo.upstreamCommit.subject} (${repo.upstreamCommit.date})`);
  if (repo.ahead) lines.push(`  ${repo.ahead} commit(s) to push`);
  if (repo.behind) lines.push(`  ${repo.behind} commit(s) to pull`);
  if (repo.changeCount) {
    lines.push(`  ${repo.changeCount} file(s) not saved:`);
    for (const change of repo.changes.slice(0, 30)) lines.push(`    ${change.op.padEnd(8)} ${change.from ? `${change.from} -> ` : ''}${change.path}`);
    if (repo.changeCount > 30) lines.push(`    … and ${repo.changeCount - 30} more`);
  }
  lines.push(`  last checked with the remote: ${repo.fetchedAt ?? 'never'} (${inside ? `git -C "${inside.top}" fetch` : 'cairn brain sync --fetch'})`);
  if (inside) lines.push('  Cairn does not commit or push part of a repository: save it with that repository\'s own commit and push.');
  return lines;
}

export function runBrainSync(options) {
  try {
    return syncCommand(options);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
}

function syncCommand(options) {
  const parsed = parse(options);
  const vault = findVault();
  if (!vault) throw new Error('No vault found. Set CAIRN_BRAIN or run inside a v2 vault.');
  const out = (value) => { process.stdout.write(parsed.json ? `${JSON.stringify(value, null, 2)}\n` : `${value.join('\n')}\n`); return 0; };

  if (parsed.mode) {
    const brain = brainFor(vault, parsed.brain);
    const refused = sharedRefusal(brain);
    if (refused) throw new Error(`Refused: ${refused}.`);
    const changed = setCollaboration(brain.path, parsed.mode);
    shareHere(cairnHome(), brain.path, parsed.mode === 'shared');
    if (parsed.mode === 'shared') writeMaintenanceJob(cairnHome(), 'brains-share', { enabled: true });
    if (parsed.json) return out({ id: brain.id, collaboration: parsed.mode, changed });
    return out([`${brain.id}: ${changed ? 'now' : 'already'} ${parsed.mode}.`, ...(parsed.mode === 'shared' ? [
      'Each person gets a journal of their own per day. While the hub runs, Cairn saves your notes under your name every hour, merges those of the others and pushes. Every file in the folder is sent, pictures and PDFs included, except privacy-red notes and ignored files. To stop on this computer: the Settings tab of the brain in cairn hub.',
      'Everyone else runs the same command once on their computer, after a pull.'] : ['One journal per day, and nothing is sent by itself.'])]);
  }

  if (!parsed.op) {
    const brains = parsed.all ? knownBrains(vault).filter((brain) => brain.state?.reachable && brain.path && !brain.url) : [brainFor(vault, parsed.brain)];
    const states = brains.map((brain) => ({ id: brain.id, ...brainGitState(brain.path), summary: undefined }))
      .map((state) => ({ ...state, summary: syncSummary(state) }));
    if (parsed.json) return out({ brains: states });
    return out(states.flatMap((state) => describe(state.id, state)));
  }

  const brain = brainFor(vault, parsed.brain);
  if (parsed.op === 'fetch') {
    const result = fetchBrain(brain);
    return parsed.json ? out(result) : out(describe(brain.id, result.state));
  }
  if (parsed.op === 'pull') {
    const plan = pullPlan(brain);
    if (plan.blocked) throw new Error(`Refused: ${plan.blocked}.`);
    const result = applyPull(brain);
    return parsed.json ? out(result) : out([`${brain.id}: ${result.pulled ? `${result.pulled} commit(s) pulled` : 'already up to date'}.`, ...describeMerge(result.merge)]);
  }
  const plan = pushPlan(brain, { message: parsed.message, keepPrivateLocal: parsed.keepPrivateLocal, trustEncryption: parsed.trustEncryption });
  if (!parsed.yes || plan.blocked) {
    if (parsed.json) out({ preview: true, ...plan });
    else {
      out([
        ...describe(brain.id, plan.state),
        ...(plan.problems.length ? ['', 'Must not leave this computer:', ...plan.problems.map((p) => `  ${p.message}`)] : []),
        ...plan.notes.map((n) => `Note: ${n}`),
        ...(plan.blocked ? ['', `Refused: ${plan.blocked}.`, ...(plan.privateNotes?.canKeepLocal ? ['To push everything else and keep the private notes on this computer: add --keep-private-local.'] : []), ...(plan.privateNotes?.canTrustEncryption ? [`If you know this brain is really encrypted on the remote (${plan.privateNotes.encryption.label}): add --encrypted.`] : [])] : ['', `Would commit ${plan.files.length} file(s) as "${plan.message}" and push to ${plan.target}.`, `Checked ${plan.checked} file(s). Run again with --yes to do it.`]),
      ]);
    }
    return plan.blocked ? 2 : 0;
  }
  const result = applyPush(brain, { message: parsed.message, keepPrivateLocal: parsed.keepPrivateLocal, trustEncryption: parsed.trustEncryption });
  return parsed.json ? out(result) : out([`${brain.id}: ${result.commits} commit(s) pushed to ${result.target}.${result.keptLocal?.length ? ` ${result.keptLocal.length} private note(s) kept on this computer.` : ''}`, ...describeMerge(result.merge)]);
}
