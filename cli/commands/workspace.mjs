// `cairn workspace`: the hub's Workspace from a terminal (scripts, checks, and trying a tool without the app).
//   cairn workspace tools [--json] [--home <dir>]
//   cairn workspace signin [<tool>] [--code] [--json] [--home <dir>]
//   cairn workspace list [--json] [--home <dir>]
//   cairn workspace run --tool <id> [--cwd <dir>] [--copy] [--level ask|edits|plan|auto] [--agent <name>] [--model <id>] [--json] [--home <dir>] "<message>"
//   cairn workspace copies [--tidy] [--json] [--home <dir>]
//   cairn workspace bring <session id> [--only <file>]... [--yes] [--home <dir>]
//   cairn workspace undo <session id> [--home <dir>]
//   cairn workspace proof <session id> [--turn <n>] [--json] [--home <dir>]
// `run` starts one session, prints each step, asks you on this terminal when the agent needs approval
// (refused when there is no terminal to ask), stops after the first turn and keeps the history for the hub.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { cairnHome } from '../../core/install/state.mjs';
import { childEnv } from '../../core/security/child-env.mjs';
import { WorkspaceManager } from '../../core/workspace/manager.mjs';
import { SignInService, signInLaunch } from '../../core/workspace/signin.mjs';
import { PERMISSION_LEVELS, workspaceTools } from '../../core/workspace/tools.mjs';
import { VERDICT_WORDS } from '../../hub/ui/lib/proof.mjs';

// Full trust needs its warning and its stop button on screen: only the Workspace offers it.
const CLI_LEVELS = PERMISSION_LEVELS.filter((level) => level !== 'full');
const USAGE = `Usage:
  cairn workspace tools [--json] [--home <dir>]
  cairn workspace signin [<tool>] [--code] [--json] [--home <dir>]
  cairn workspace list [--json] [--home <dir>]
  cairn workspace run --tool <claude-code|copilot|kiro|codex> [--cwd <dir>] [--copy] [--level ${CLI_LEVELS.join('|')}] [--agent <name>] [--model <id>] [--json] [--home <dir>] "<message>"
  cairn workspace copies [--tidy] [--json] [--home <dir>]
  cairn workspace bring <session id> [--only <file>]... [--yes] [--home <dir>]
  cairn workspace undo <session id> [--home <dir>]
  cairn workspace proof <session id> [--turn <n>] [--json] [--home <dir>]

--copy runs the session on a separate copy of --cwd (a git worktree kept by Cairn); your folder stays as it
is until \`cairn workspace bring <session id>\` applies the work to it. A copy is not a sandbox.
copies lists the separate copies and what each holds; --tidy removes those that hold nothing to lose and
have no session left. A copy with work that was not brought back, or with files git ignores that exist
only there, is never removed by --tidy.
bring names the files that can run commands or steer a tool in your folder (tool settings, CI workflows,
hooks, env files, package.json) and links, and brings nothing until you repeat it with --yes.
--only brings just that file (a path as \`git status\` shows it on the copy; repeat it for more); the rest waits on
the copy.
undo takes what the last bring added out of your folder again, and nothing else; when the same lines changed
since, it stops and touches nothing. Run it again to put the work back.
proof sets what the agent said at the end of a turn (tests pass, it builds, committed, done) against what the
session shows: the commands that ran, how each ended, the files changed after. Each claim is proved, not
verified or contradicted, with the reason. Cairn runs nothing for it. Exit code: 0 proved or nothing
claimed, 2 not verified, 3 contradicted (1: no such session or turn).`;

const VALUE_OPTIONS = new Set(['--home', '--only', '--tool', '--cwd', '--level', '--agent', '--model', '--turn']);

const PROOF_MARK = { proved: '[proved]      ', unverified: '[not verified]', contradicted: '[contradicted]' };
const PROOF_EXIT = { none: 0, proved: 0, unverified: 2, contradicted: 3 };

/** A proof (`cairn.proof/1`) as terminal lines: the verdict, each claim with its reason, then what Cairn cannot see. */
export function formatProof(proof) {
  if (!proof.finished) return `Turn ${proof.turn} is not finished yet: there is nothing to set against the session.`;
  if (proof.verdict === 'none') return `Turn ${proof.turn}: the agent claimed nothing Cairn can set against the session (no "tests pass", "it builds", "committed" or "done" after a change).`;
  const lines = [`Turn ${proof.turn}: ${VERDICT_WORDS[proof.verdict]}`, ''];
  for (const claim of proof.claims) {
    lines.push(`${PROOF_MARK[claim.verdict]} ${claim.label}: "${claim.quote}"`, `                 ${claim.reason}`);
  }
  lines.push('', ...proof.limits.map((line) => `Note: ${line}`));
  return lines.join('\n');
}

function parse(args) {
  const options = { json: false, code: false, words: [] };
  for (let i = 0; i < args.length; i += 1) {
    const argument = args[i];
    if (argument === '--json') options.json = true;
    else if (argument === '--copy') options.copy = true;
    else if (argument === '--tidy') options.tidy = true;
    else if (argument === '--yes') options.yes = true;
    else if (argument === '--code') options.code = true;
    else if (VALUE_OPTIONS.has(argument)) {
      const value = args[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`${argument} needs a value.`);
      if (argument === '--only') options.only = [...(options.only ?? []), value];
      else options[argument.slice(2)] = value;
      i += 1;
    } else if (argument.startsWith('--')) throw new Error(`Unknown workspace option: ${argument}`);
    else options.words.push(argument);
  }
  return options;
}

function askLine(question, { input = process.stdin, output = process.stderr } = {}) {
  return new Promise((done) => {
    const rl = createInterface({ input, output });
    rl.question(question, (answer) => { rl.close(); done(answer.trim()); });
  });
}

/** Run a tool's login command on this terminal: its questions, its browser, its exit code. */
function runLogin({ file, args }, { env = process.env } = {}) {
  return new Promise((done) => {
    const child = spawn(file, args, { stdio: 'inherit', env: childEnv(env) });
    child.on('error', () => done(1));
    child.on('close', (code) => done(code ?? 1));
  });
}

/** One event as a terminal line, or null for events that only matter to the hub's screen. */
export function eventLine(event, names = new Map()) {
  const who = event.agent ? `[${names.get(event.agent) ?? 'sub-agent'}] ` : '';
  switch (event.type) {
    case 'session.started': return `Started ${event.command ?? ''}`.trim();
    case 'session.info': return event.model ? `Model ${event.model}${event.version ? `, ${event.version}` : ''}` : null;
    case 'message': return `${who}${event.text}`;
    case 'tool.call': return event.status === 'completed' ? null : `${who}> ${event.title}`;
    case 'tool.update': return event.status === 'failed' ? `  failed${event.output ? `: ${String(event.output).split('\n')[0].slice(0, 200)}` : ''}` : null;
    case 'agent.started': names.set(event.id, event.name); return `Hand-off to ${event.name}${event.description ? `: ${event.description}` : ''}`;
    case 'agent.ended': return `${names.get(event.id) ?? 'Sub-agent'} ${event.ok === false ? 'failed' : 'done'}`;
    case 'plan': return `Plan: ${(event.entries || []).map((e) => `${e.status === 'completed' ? '[x]' : '[ ]'} ${e.text}`).join('  ')}`;
    case 'permission.resolved': return `  ${event.outcome}${event.by === 'cairn' ? ' by Cairn' : ''}`;
    case 'notice': return `${event.level === 'error' ? 'Error' : 'Note'}: ${event.text}`;
    case 'turn.ended': return `Turn ended (${event.stop}${event.error ? `: ${event.error}` : ''}).`;
    case 'session.ended': return `Session ${event.reason}.`;
    default: return null;
  }
}

export async function runWorkspace(args = [], {
  env = process.env, write = (text) => process.stdout.write(text), writeErr = (text) => process.stderr.write(text),
  manager: makeManager = (options) => new WorkspaceManager(options), tools = workspaceTools,
  signins = (given) => new SignInService(given), login = runLogin,
  ask = askLine, interactive = Boolean(process.stdin.isTTY), signal = process,
} = {}) {
  const [verb, ...rest] = args;
  if (!verb || verb === '--help' || verb === 'help') { write(`${USAGE}\n`); return verb ? 0 : 1; }
  let options;
  try { options = parse(rest); } catch (error) { writeErr(`${error.message}\n${USAGE}\n`); return 1; }
  const home = cairnHome(options.home, env);

  if (verb === 'tools') {
    const rows = await tools({ cairnHome: home, env });
    if (options.json) { write(`${JSON.stringify({ schema: 'cairn.workspace.tools/1', tools: rows }, null, 2)}\n`); return 0; }
    for (const row of rows) {
      const state = row.ignored ? 'switched off in Setup' : row.found ? `found${row.version ? `, ${row.version}` : ''}${row.via === 'shim' ? ' (npm launcher)' : ''}` : 'not found';
      write(`${row.name.padEnd(20)} ${state}${row.found && row.defaultAgent ? `, Cairn agent ${row.defaultAgent}` : ''}\n`);
    }
    return 0;
  }

  if (verb === 'signin') {
    const [id] = options.words;
    if (id) {
      try {
        const launch = signInLaunch(id, { useCode: options.code });
        write(`Running ${launch.command}. The tool keeps the sign-in; Cairn does not see it.\n`);
        return await login(launch, { env });
      } catch (error) { writeErr(`${error.message}\n`); return 1; }
    }
    const rows = await signins({ cairnHome: home, env, sessions: () => makeManager({ cairnHome: home, env }).list() }).list();
    if (options.json) { write(`${JSON.stringify({ schema: 'cairn.workspace.signin/1', tools: rows.map(({ job, ...row }) => row) }, null, 2)}\n`); return 0; }
    if (!rows.length) write('No agent CLI was found on this computer. See `cairn workspace tools`.\n');
    for (const row of rows) {
      const word = row.state === 'in' ? 'signed in' : row.state === 'out' ? `signed out: run \`cairn workspace signin ${row.id}\`` : 'not known: it shows when a session starts';
      write(`${row.name.padEnd(20)} ${word}\n`);
    }
    return 0;
  }

  if (verb === 'list') {
    const rows = makeManager({ cairnHome: home, env }).list();
    if (options.json) { write(`${JSON.stringify({ schema: 'cairn.workspace.sessions/1', sessions: rows }, null, 2)}\n`); return 0; }
    if (!rows.length) { write('No workspace sessions yet. Start one in the hub (Workspace) or with `cairn workspace run`.\n'); return 0; }
    for (const row of rows.slice(0, 30)) write(`${row.id}  ${String(row.status).padEnd(9)} ${row.tool.padEnd(11)} ${row.title ?? ''}\n`);
    return 0;
  }

  if (verb === 'copies') {
    const manager = makeManager({ cairnHome: home, env });
    const tidied = options.tidy ? manager.tidyCopies() : null;
    const rows = manager.copies();
    if (options.json) { write(`${JSON.stringify({ schema: 'cairn.workspace.copies/1', ...(tidied ? { removed: tidied.removed } : {}), copies: rows }, null, 2)}\n`); return 0; }
    if (tidied) write(`${tidied.removed.length ? `Removed ${tidied.removed.length} empty or brought-back ${tidied.removed.length === 1 ? 'copy' : 'copies'}.` : 'Nothing to remove.'}\n`);
    if (!rows.length) { write('No separate copy on this computer.\n'); return 0; }
    for (const row of rows) {
      const holds = !row.exists ? 'folder missing' : !row.known ? 'could not be read' : row.unrecovered ? `${row.unrecovered} changed ${row.unrecovered === 1 ? 'file' : 'files'} not brought back` : row.changed ? 'work brought back' : 'no change';
      const only = row.ignored ? `, ${row.ignored} ${row.ignored === 1 ? 'file or folder' : 'files or folders'} only on the copy, left out by bringing back` : '';
      write(`${row.id}  ${holds}${only}\n  copy of ${row.source}\n  at ${row.path}\n`);
    }
    return 0;
  }

  if (verb === 'bring') {
    const id = options.words[0];
    if (!id) { writeErr(`bring needs a session id (see \`cairn workspace copies\`).\n${USAGE}\n`); return 1; }
    try {
      const result = makeManager({ cairnHome: home, env }).bringBack(id, { paths: options.only ?? null, confirm: options.yes === true });
      write(result.brought ? `Brought ${result.brought} changed ${result.brought === 1 ? 'file' : 'files'} back to ${result.copy.source}. They are ordinary uncommitted changes there.${result.landing ? ` To take them out again: cairn workspace undo ${id}` : ` ${result.undoWhy}`}\n` : 'Nothing new to bring back.\n');
      return 0;
    } catch (error) { writeErr(`${error.message}${error.code === 'copy_needs_look' ? `\nTo bring ${options.only ? 'them' : 'everything'} back: repeat the command with --yes` : ''}\n`); return 1; }
  }

  if (verb === 'undo') {
    const id = options.words[0];
    if (!id) { writeErr(`undo needs a session id (see \`cairn workspace copies\`).\n${USAGE}\n`); return 1; }
    try {
      const manager = makeManager({ cairnHome: home, env });
      const landing = manager.landingOf(id);
      if (!landing) { writeErr('Nothing was brought back from that session, or Cairn no longer keeps it.\n'); return 1; }
      const after = landing.state === 'undone' ? manager.putBackLanding(landing.id) : manager.undoLanding(landing.id);
      const files = `${after.count} changed ${after.count === 1 ? 'file' : 'files'}`;
      write(after.state === 'undone' ? `Took ${files} out of ${after.source} again. Run the same command to put the work back.\n` : `Put ${files} back in ${after.source}.\n`);
      return 0;
    } catch (error) { writeErr(`${error.message}\n`); return 1; }
  }

  if (verb === 'proof') {
    const id = options.words[0];
    if (!id) { writeErr(`proof needs a session id (see \`cairn workspace list\`).\n${USAGE}\n`); return 1; }
    if (options.turn !== undefined && !/^\d{1,6}$/.test(options.turn)) { writeErr('--turn takes a whole number.\n'); return 1; }
    try {
      const proof = makeManager({ cairnHome: home, env }).proof(id, { turn: options.turn === undefined ? null : Number(options.turn) });
      write(options.json ? `${JSON.stringify(proof, null, 2)}\n` : `${formatProof(proof)}\n`);
      return PROOF_EXIT[proof.verdict] ?? 1;
    } catch (error) { writeErr(`${error.message}\n`); return 1; }
  }

  if (verb !== 'run') { writeErr(`Unknown workspace command: ${verb}\n${USAGE}\n`); return 1; }
  const text = options.words.join(' ').trim();
  if (!options.tool || !text) { writeErr(`run needs --tool and a message.\n${USAGE}\n`); return 1; }
  if (options.level && !CLI_LEVELS.includes(options.level)) { writeErr(options.level === 'full' ? 'Full trust is offered in the Workspace only, where you can stop it. Use --level auto here.\n' : `Unknown level "${options.level}". Levels: ${CLI_LEVELS.join(', ')}.\n`); return 1; }
  const manager = makeManager({ cairnHome: home, env });
  let session;
  try {
    session = manager.start({ tool: options.tool, cwd: options.cwd ?? null, text, level: options.level ?? 'ask', agent: options.agent ?? null, model: options.model ?? null, place: options.copy ? 'copy' : 'folder' });
  } catch (error) { writeErr(`${error.message}\n`); return 1; }
  const stop = () => manager.stopAll();
  signal?.once?.('SIGINT', stop);

  const names = new Map();
  let after = 0;
  let code = 0;
  const asked = new Set();
  for (;;) {
    const page = await manager.waitEvents(session.id, after, 1000);
    if (page.reset) after = 0;
    for (const event of page.events) {
      after = Math.max(after, event.seq);
      if (options.json) write(`${JSON.stringify(event)}\n`);
      else { const line = eventLine(event, names); if (line) write(`${line}\n`); }
      if (event.type === 'permission.request' && !asked.has(event.id)) {
        asked.add(event.id);
        const options2 = event.options || [];
        const allow = options2.find((o) => /allow/.test(o.kind ?? o.id)) ?? options2[0];
        const deny = options2.find((o) => /reject|deny/.test(o.kind ?? o.id)) ?? options2[options2.length - 1];
        if (!interactive) {
          writeErr(`Refused (no terminal to ask): ${event.title}\n`);
          try { manager.answer(session.id, event.id, deny.id); } catch { /* the turn moved on */ }
        } else {
          const answer = await ask(`${event.title}${event.detail ? `\n  ${event.detail}` : ''}\nAllow? [y/N] `);
          try { manager.answer(session.id, event.id, /^y(es)?$/i.test(answer) ? allow.id : deny.id); } catch { /* the turn moved on */ }
        }
      }
      if (event.type === 'turn.ended') {
        if (event.stop !== 'end_turn') code = 1;
        manager.stop(session.id);
      }
      if (event.type === 'session.ended') {
        if (event.reason === 'failed') code = 1;
        signal?.off?.('SIGINT', stop);
        if (!options.json) {
          // What the agent said at the end, set against what the session shows.
          let line = null;
          try { line = manager.get(session.id).summary.proof?.text ?? null; } catch { /* the history stays readable with `cairn workspace proof` */ }
          if (line) write(`${line}\n`);
        }
        if (!options.json) write(`History kept: ${session.id} (Workspace in the hub, or \`cairn workspace list\`).\n`);
        if (!options.json && options.copy) write(`The work is on a separate copy. Bring it to your folder with: cairn workspace bring ${session.id}\n`);
        return code;
      }
    }
  }
}
