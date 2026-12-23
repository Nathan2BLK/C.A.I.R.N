// Isolated profiles: what an experiment arm gives the agent tool, built through Cairn's own adapters and kept
// apart from your real tool folders.
//
//   baseline    nothing of Cairn: no instructions, agents, skills, hooks or Cairn MCP server
//   cairn       what `cairn install` renders for that tool, with a FIXTURE brain (never yours)
//   candidate   `cairn` plus ONE definition under test (candidate.mjs)
//
// How isolation works. The tool is started with a fake home folder (HOME and USERPROFILE) and its own
// "config folder" variable pointed inside it, so it reads and writes nothing of your real ~/.copilot, ~/.claude
// or ~/.kiro (Kiro CLI also gets LOCALAPPDATA and APPDATA there: core/eval/kiro.mjs says why). The sign-in is made once, inside that folder (`cairn eval profile --tool <id>` prints the exact
// step); its state (sign-in, sessions) is kept between runs, the DEFINITIONS are not: before every session the
// runner re-applies the arm's definitions over the folder, so one signed-in folder serves every arm and the
// arms differ only by those files. Each arm is rendered first, by the adapter, into a private build folder
// (never into your home), and its manifest hash is taken there.
//
// What is checked: the hash of the live definitions equals the build's before each session and after it
// (tampering or drift ends the run); after the session, the tool must have left its session in the isolated
// folder (evidence the real one was not used). What is NOT verified is listed in `unverified` and in the docs.
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { claudeCodeAdapter } from '../../adapters/claude-code/index.mjs';
import { copilotAdapter } from '../../adapters/copilot/index.mjs';
import { readCopilotSessionUsage } from './usage-read.mjs';
import { runInstall } from '../install/install.mjs';
import { currentVersion } from '../version.mjs';
import { isInside } from '../security/real-path.mjs';
import { stageCandidate } from './candidate.mjs';
import { hashProfileDir } from './manifest.mjs';
import { absolutizeResources, kiroEvalAdapter, kiroEvidence, kiroSessionCredits } from './kiro.mjs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const profilesRoot = (home) => join(resolve(home), 'evals', 'profiles');
export const DEFAULT_BRAIN_FIXTURE = fileURLToPath(new URL('../../test/fixtures/eval-vault/', import.meta.url));
const BRAIN_SKIP = ['_brain/cache'];

/** Why a tool cannot be isolated (the run is refused with this text). */
export const REFUSED = Object.freeze({
  codex: 'Codex (through its ACP adapter) has no `cairn` arm yet: Cairn installs its Codex coordinator in a profile of the terminal program (`codex --profile cairn`), and the adapter documents no way to pick one. Use another tool for the experiment.',
});

/**
 * What each isolatable tool needs. `surface` lists the files and folders of the tool's own folder that carry
 * definitions: they are what the manifest hashes, what an arm replaces and what must be absent in `baseline`.
 * The rest of the folder (sign-in, sessions, caches) is the tool's own state and is left alone.
 */
export const TOOLS = Object.freeze({
  copilot: Object.freeze({
    adapter: copilotAdapter, dir: '.copilot', folderVar: 'COPILOT_HOME',
    surface: ['copilot-instructions.md', 'instructions', 'agents', 'skills', 'hooks', 'mcp-config.json', 'installed-plugins', 'settings.json'],
    // Identical in every arm: not what is being tested. `memory: false` because Copilot's memories belong to the
    // GitHub account, which a separate COPILOT_HOME does not isolate (`copilot help config`, setting `memory`).
    control: { 'settings.json': `${JSON.stringify({ memory: false }, null, 2)}\n` },
    env: () => ({ COPILOT_AUTO_UPDATE: 'false' }),
    scrub: ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'],
    entryAgent: 'coordinator',
    login: { command: 'copilot login', check: 'copilot login' },
    evidence: (toolDir, session) => (session.toolSessionId && existsSync(join(toolDir, 'session-state', session.toolSessionId))
      ? { confirmed: true, detail: 'the session is in the isolated profile (session-state)' }
      : { confirmed: false, detail: `no session-state/${session.toolSessionId ?? '<id>'} in the isolated profile` }),
    // What the session cost, read from the isolated profile's own session-state after it ended (usage-read.mjs).
    readUsage: (toolDir, session) => readCopilotSessionUsage({ toolDir, toolSessionId: session.toolSessionId ?? null }),
    verified: {
      folderVariable: 'verified in `copilot help environment` (COPILOT_HOME: "override the directory where configuration and state files are stored"); no live run',
      sessionsLand: 'unverified (checked after every session, the run stops when the isolated profile holds no trace of it)',
      signIn: 'unverified: Copilot keeps the token in the system credential store, which a folder cannot separate; signing in inside the profile records the account in the profile\'s config.json',
      entryAgent: 'unverified: Cairn asks for the coordinator; Copilot applies it only when its ACP mode list offers it',
    },
  }),
  'claude-code': Object.freeze({
    adapter: claudeCodeAdapter, dir: '.claude', folderVar: 'CLAUDE_CONFIG_DIR',
    surface: ['CLAUDE.md', 'agents', 'skills', 'commands', 'rules', 'hooks', 'settings.json', 'settings.local.json'],
    control: {},
    env: () => ({ DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }),
    scrub: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'],
    entryAgent: 'cairn:coordinator',
    login: { command: 'claude auth login', check: 'claude auth status', status: ['auth', 'status'], signedOut: /"loggedIn"\s*:\s*false/ },
    evidence: (toolDir, session) => {
      const projects = join(toolDir, 'projects');
      let found = false;
      if (session.toolSessionId && existsSync(projects)) {
        for (const entry of readdirSync(projects, { withFileTypes: true })) {
          if (entry.isDirectory() && existsSync(join(projects, entry.name, `${session.toolSessionId}.jsonl`))) { found = true; break; }
        }
      }
      return found ? { confirmed: true, detail: 'the session is in the isolated profile (projects)' } : { confirmed: false, detail: `no projects/*/${session.toolSessionId ?? '<id>'}.jsonl in the isolated profile` };
    },
    verified: {
      folderVariable: 'unverified by a run: CLAUDE_CONFIG_DIR is Claude Code\'s documented config folder variable (Cairn\'s own reader of ~/.claude honours it), but it is not listed in `claude --help`',
      sessionsLand: 'unverified (checked after every session, the run stops when the isolated profile holds no trace of it)',
      signIn: 'unverified: `claude auth login` inside the profile; on macOS the OAuth token may live in the Keychain, shared with your real profile',
      entryAgent: 'unverified: Cairn asks for cairn:coordinator (the plugin agent); the plugin is loaded from skills/cairn of the config folder',
      autoMemory: 'unverified: CLAUDE_CODE_DISABLE_AUTO_MEMORY is set to keep memory out of the comparison; Claude Code\'s own list of variables was not checked in this run',
    },
  }),
  kiro: Object.freeze({
    adapter: kiroEvalAdapter, dir: '.kiro', folderVar: 'KIRO_HOME',
    // `settings/cli.json` is not here: Kiro creates it itself, and Cairn writes it only for a passthrough setting.
    surface: ['agents', 'skills', 'steering', 'hooks', 'workflows', 'settings/mcp.json'],
    // Kiro writes this file into `agents/` by itself when it starts: it is its own state, not a definition.
    ignore: ['agents/agent_config.json.example'],
    control: {},
    // The sign-in follows the process home folder, not KIRO_HOME (core/eval/kiro.mjs): move what a Windows
    // program takes its local data from as well, or the program stops with "home directory not found".
    redirect: (paths) => ({ LOCALAPPDATA: join(paths.root, 'AppData', 'Local'), APPDATA: join(paths.root, 'AppData', 'Roaming') }),
    redirectDirs: ['AppData/Local', 'AppData/Roaming'],
    env: () => ({}),
    scrub: ['KIRO_API_KEY'],
    entryAgent: 'cairn-coordinator',
    login: {
      command: 'kiro-cli login', check: 'kiro-cli whoami', status: ['whoami'], signedOut: /not logged in/i,
      notes: ['This sets LOCALAPPDATA and APPDATA for the shell it runs in: use a separate terminal window and close it afterwards.',
        'Headless alternative: Kiro CLI also accepts a KIRO_API_KEY; the runner removes it from the sessions like any credential, so pass it on with --pass-env KIRO_API_KEY (not run end to end here).'],
    },
    evidence: kiroEvidence,
    // The credits of a session, read afterwards from its file in the isolated profile (Kiro does not report them while it runs).
    cost: kiroSessionCredits,
    // Rewrites the ~/.kiro/... resources of the build to the live profile folder (core/eval/kiro.mjs).
    finish: absolutizeResources,
    replay: 'Kiro CLI sessions are counted by `cairn eval replay` but not read (docs/REPLAY.md): replay evidence of the tool\'s own session is unavailable. The experiment result still carries the events Cairn logged (`sessionLog`), the usage the tool reported and the oracle\'s verdicts.',
    verified: {
      folderVariable: 'verified on a run (kiro-cli 2.37.1, Windows): KIRO_HOME is the `.kiro` folder. With it set, `kiro-cli agent list` lists only the agents of that folder, `kiro-cli mcp list` reads its settings/mcp.json, `kiro-cli acp` writes sessions/cli/<id>.json there and loads its steering and skills folders. The variable is not in `kiro-cli --help` (it is a name found in the program)',
      signIn: 'verified on a run (Windows): `kiro-cli whoami` answers "Not logged in" (exit 1) when USERPROFILE, LOCALAPPDATA and APPDATA point at an empty folder, and stays logged in when only KIRO_HOME or only LOCALAPPDATA and APPDATA move, so the token follows the home folder (HOME is ignored on Windows). Not verified: the sign-in itself inside the profile (it needs a person), that a token kept by the system credential store is separated, and macOS and Linux',
      resources: 'verified on a run (Windows): with only KIRO_HOME moved, a `~/.kiro/...` resource still reads the real folder, an absolute path reads the isolated one; Cairn writes absolute paths into the isolated agents. Not verified: whether `~` follows USERPROFILE when that is moved too (needs a signed-in session); the manifest hash includes these paths, so it is not the same on another machine',
      sessionsLand: 'verified on a run for `kiro-cli acp`: the ACP session id is the file name sessions/cli/<id>.json in KIRO_HOME; checked again after every session (the run stops when the isolated profile holds no trace of it)',
      entryAgent: 'unverified in a full session: Cairn asks for cairn-coordinator through the ACP session/new `_meta.kiro.modeId`; verified that a session started with a modeId reports it as its current mode',
      cost: 'unverified: that Kiro writes `metering_usage` into the session file of an ACP session (the usage ledger reads the same fields of CLI sessions); without it the cost stays `unreported`. No cost is reported while a session runs, so --max-sessions is the cap',
      launching: 'unverified: that kiro-cli runs a signed-in session with LOCALAPPDATA moved (it keeps helper programs next to itself; a signed-out start was verified)',
    },
  }),
});

export class ProfileRefused extends Error {}

/** The spec of a tool, or a ProfileRefused saying why it cannot be isolated. */
export function isolationFor(toolId) {
  if (TOOLS[toolId]) return TOOLS[toolId];
  throw new ProfileRefused(REFUSED[toolId] ?? `${toolId} is not a tool Cairn can isolate (supported: ${Object.keys(TOOLS).join(', ')}).`);
}

// ---- file helpers: links are never followed (SEC-12) ----
function copyTree(from, to, { skip = [] } = {}, base = from) {
  const stat = lstatSync(from);
  if (stat.isSymbolicLink()) throw new Error(`${relative(base, from) || from} is a link; links are not copied into a profile.`);
  const rel = relative(base, from).split(/[\\/]/).join('/');
  if (skip.includes(rel)) return;
  if (stat.isDirectory()) {
    mkdirSync(to, { recursive: true });
    for (const entry of readdirSync(from)) copyTree(join(from, entry), join(to, entry), { skip }, base);
  } else if (stat.isFile()) {
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
  }
}

function removeInside(root, path) {
  if (!isInside(root, path)) throw new Error(`Refused to remove ${path}: not inside ${root}.`);
  rmSync(path, { recursive: true, force: true });
}

const combine = (parts) => createHash('sha256').update(Object.entries(parts).map(([name, value]) => `${name}:${value ?? '-'}`).join('\n')).digest('hex');

/** The folders of one tool's isolated profile. `root` is the fake home folder the tool is started with. */
export function profilePaths({ home, toolId }) {
  const spec = isolationFor(toolId);
  const base = join(profilesRoot(home), toolId);
  const root = join(base, 'home');
  return { base, root, toolDir: join(root, spec.dir), brain: join(base, 'brain'), cairnHome: join(root, '.cairn') };
}

/** The environment that points a tool at its isolated profile (what `cairn eval profile` tells you to set to sign in). */
export function isolationEnv({ spec, paths }) {
  return {
    HOME: paths.root, USERPROFILE: paths.root,
    XDG_CONFIG_HOME: join(paths.root, '.config'), XDG_STATE_HOME: join(paths.root, '.local', 'state'), XDG_DATA_HOME: join(paths.root, '.local', 'share'),
    [spec.folderVar]: paths.toolDir, ...(spec.redirect?.(paths) ?? {}), ...spec.env(),
  };
}

/**
 * Build one arm's definitions into `buildRoot` (a private folder, never your home): an empty folder for
 * `baseline`; the adapter's render for `cairn`; that plus the candidate for `candidate`.
 */
export async function renderArm({ spec, arm, buildRoot, candidate = null, liveDir = null }) {
  const cairnRoot = join(buildRoot, '.cairn');
  mkdirSync(cairnRoot, { recursive: true });
  let installed = null;
  if (arm !== 'baseline') {
    if (arm === 'candidate') {
      if (!candidate) throw new Error('The candidate arm needs a candidate.');
      stageCandidate({ home: cairnRoot, input: candidate.path });
    }
    installed = await runInstall({ home: cairnRoot, adapters: [spec.adapter], apply: true });
  }
  const toolDir = join(buildRoot, spec.dir);
  mkdirSync(toolDir, { recursive: true });
  for (const [name, text] of Object.entries(spec.control)) writeFileSync(join(toolDir, name), text);
  // What the tool needs to know about WHERE its profile lives (Kiro's agents name their resources by path).
  if (arm !== 'baseline' && spec.finish && liveDir) spec.finish({ toolDir, liveDir });
  return { toolDir, installed };
}

/**
 * A profile provider for the runner: `check(tool)` says whether a tool can be isolated, `prepare({ tool, arm,
 * candidate, runDir })` builds one arm's profile.
 * @param {{ home: string, brainFixture?: string, passEnv?: string[], render?: Function }} options `render` is a test seam
 */
export function isolatedProfiles({ home, brainFixture = DEFAULT_BRAIN_FIXTURE, passEnv = [], render = renderArm } = {}) {
  return {
    check(tool) {
      try { isolationFor(tool.id); return { ok: true }; } catch (error) { return { ok: false, reason: error.message }; }
    },
    async prepare({ tool, arm, candidate, runDir }) {
      const spec = isolationFor(tool.id);
      const paths = profilePaths({ home, toolId: tool.id });
      const withBrain = arm !== 'baseline';
      if (withBrain && !(existsSync(brainFixture) && statSync(brainFixture).isDirectory())) {
        throw new Error(`The fixture brain is missing (${brainFixture}). The cairn arm never uses your own brain: run from a Cairn checkout, or pass --brain-fixture <folder>.`);
      }
      const parent = runDir ? join(runDir, 'profiles') : null;
      if (parent) mkdirSync(parent, { recursive: true });
      const buildRoot = parent ? mkdtempSync(join(parent, `${arm}-`)) : mkdtempSync(join(tmpdir(), `cairn-eval-${arm}-`));
      const built = await render({ spec, arm, buildRoot, candidate, liveDir: paths.toolDir });
      const surfaceOf = (dir) => hashProfileDir(dir, { paths: spec.surface, skip: spec.ignore ?? [] });
      const surface = surfaceOf(built.toolDir);
      const brain = withBrain ? hashProfileDir(brainFixture, { skip: BRAIN_SKIP }) : null;
      const manifest = {
        sha256: combine({ surface: surface.sha256, brain: brain?.sha256 }), files: surface.files + (brain?.files ?? 0),
        parts: { surface: surface.sha256, brain: brain?.sha256 ?? null }, list: surface.list,
      };
      const env = { ...isolationEnv({ spec, paths }), ...(withBrain ? { CAIRN_HOME: paths.cairnHome, CAIRN_BRAIN: paths.brain } : {}) };
      const removeEnv = spec.scrub.filter((name) => !passEnv.includes(name));
      const profile = {
        arm, kind: 'isolated', tool: tool.id, dir: paths.toolDir, env, removeEnv, agent: withBrain ? spec.entryAgent : null,
        manifest, candidate: arm === 'candidate' ? { kind: candidate.kind ?? null, name: candidate.name, sha256: candidate.sha256 ?? null } : null,
        harnessVersion: tool.version ?? null, cairnVersion: currentVersion(),
        isolation: {
          status: 'isolated', folderVariable: spec.folderVar, home: 'a fake home folder (HOME and USERPROFILE) inside the profile',
          scrubbedEnv: removeEnv, passedEnv: passEnv.filter((name) => spec.scrub.includes(name)),
          unverified: Object.entries(spec.verified).map(([topic, text]) => `${topic}: ${text}`),
          notes: spec.redirect ? [`${Object.keys(spec.redirect(paths)).join(' and ')} point inside the profile too`] : ['APPDATA and LOCALAPPDATA are not redirected: the tool\'s disposable cache stays shared'],
          replay: spec.replay ?? null,
        },
        // The runner may allow the profile's own Cairn tool (the fixture brain) in the cairn and candidate arms, the same way in each.
        approves: withBrain ? (event) => (/\bcairn\b/i.test(`${event.title ?? ''} ${event.agentNote ?? ''} ${event.command ?? ''}`) && ['mcp', 'other'].includes(event.kind) ? { allow: true, rule: 'profile:cairn-mcp' } : null) : null,
        /** Put this arm's definitions (and a fresh copy of the fixture brain) in the live profile. Runs before every session. */
        activate() {
          mkdirSync(paths.toolDir, { recursive: true });
          for (const dir of spec.redirectDirs ?? []) mkdirSync(join(paths.root, ...dir.split('/')), { recursive: true });
          for (const path of spec.surface) {
            removeInside(paths.toolDir, join(paths.toolDir, ...path.split('/')));
            const source = join(built.toolDir, ...path.split('/'));
            if (existsSync(source)) copyTree(source, join(paths.toolDir, ...path.split('/')));
          }
          removeInside(paths.base, paths.brain);
          if (withBrain) copyTree(brainFixture, paths.brain, { skip: BRAIN_SKIP });
        },
        /** The live definitions against the build: { ok, sha256, changed }. */
        verify() {
          const now = surfaceOf(paths.toolDir);
          const same = now.sha256 === surface.sha256;
          return { ok: same, sha256: combine({ surface: now.sha256, brain: brain?.sha256 }), changed: same ? [] : [...new Set([...now.list, ...surface.list])].filter((path) => now.entries[path] !== surface.entries[path]).sort() };
        },
        /** After a session: did the tool leave it in the isolated profile (and not elsewhere)? */
        evidence: (session) => spec.evidence(paths.toolDir, session),
        /** The cost of a session as the tool recorded it in the isolated profile ({ value, source } or null; never a guess). */
        cost: spec.cost ? (session) => spec.cost(paths.toolDir, session) : null,
        /** After a session: its exact cost from the isolated profile's own session folder (null for a tool that has none). */
        readUsage: spec.readUsage ? (session) => spec.readUsage(paths.toolDir, session) : null,
        cleanup() {
          for (const path of spec.surface) removeInside(paths.toolDir, join(paths.toolDir, ...path.split('/')));
          removeInside(paths.base, paths.brain);
          if (existsSync(buildRoot)) rmSync(buildRoot, { recursive: true, force: true });
        },
      };
      return profile;
    },
  };
}

const quote = (text) => `'${String(text).replace(/'/g, "''")}'`;

/** What `cairn eval profile --tool <id>` prints: where the profile is, the sign-in step, what is not verified. */
export function profileInfo({ home, toolId, platform = process.platform }) {
  const spec = isolationFor(toolId);
  const paths = profilePaths({ home, toolId });
  const env = isolationEnv({ spec, paths });
  const keys = ['HOME', 'USERPROFILE', spec.folderVar, ...Object.keys(spec.redirect?.(paths) ?? {})];
  const made = (spec.redirectDirs ?? []).map((dir) => join(paths.root, ...dir.split('/')));
  const prepare = made.length ? `New-Item -ItemType Directory -Force ${made.map(quote).join(', ')} | Out-Null; ` : '';
  const powershell = `${prepare}${keys.map((key) => `$env:${key} = ${quote(env[key])}`).join('; ')}; ${spec.login.command}`;
  const posix = `${keys.filter((key) => key !== 'USERPROFILE').map((key) => `${key}='${String(env[key]).replace(/'/g, "'\\''")}'`).join(' ')} ${spec.login.command}`;
  return {
    tool: toolId, folder: paths.toolDir, home: paths.root, exists: existsSync(paths.toolDir), signedInCheck: spec.login.check,
    signIn: { windows: powershell, posix, current: platform === 'win32' ? powershell : posix },
    notes: [`Sign in inside the profile only. The runner removes ${spec.scrub.join(', ')} from the tool's environment (pass one on with --pass-env <NAME> if you rely on it).`, ...(spec.login.notes ?? [])],
    unverified: Object.entries(spec.verified).map(([topic, text]) => `${topic}: ${text}`),
    replay: spec.replay ?? null,
  };
}

