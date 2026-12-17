// What is specific to Kiro CLI in an isolated experiment profile (core/eval/profile.mjs).
//
// Kiro CLI has no flag or documented variable for its folders (`kiro-cli --help` and `kiro-cli acp --help` list
// none). What was observed on a real install (kiro-cli 2.37.1, Windows), and is the reason for each piece below:
//   - `KIRO_HOME` (a name found in the program, not in its help) IS the `.kiro` folder: agents, steering, skills,
//     settings/mcp.json and sessions/cli/<id>.json are read and written there;
//   - the sign-in does NOT follow it. It follows the process home folder (USERPROFILE on Windows; HOME is ignored
//     there), so the profile moves USERPROFILE too, and LOCALAPPDATA and APPDATA with it: with USERPROFILE moved
//     alone the program stops with "home directory not found";
//   - a `~` in an agent's `resources` is NOT resolved against KIRO_HOME (it still reads the real folder), an
//     absolute path is. Cairn's Kiro agents list `file://~/.kiro/steering/cairn.md` and
//     `skill://~/.kiro/skills/*/SKILL.md`, which would load YOUR steering and skills into every arm, so the
//     isolated copy gets absolute paths (`absolutizeResources`).
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { kiroAdapter } from '../../adapters/kiro/index.mjs';
import { parseJson } from '../fs/json.mjs';

/**
 * The Kiro adapter as the experiment uses it. Kiro Crew keeps skills of its own in KIROCREW_HOME (default
 * ~/.kiro/crew) and the adapter writes Cairn's skills there too when that folder exists: an experiment build must
 * never reach it, so the crew folder is pointed at a place of the build that does not exist (no crew skills).
 */
export const kiroEvalAdapter = Object.freeze({
  id: kiroAdapter.id,
  render: (options) => kiroAdapter.render({ ...options, crewHome: join(dirname(resolve(options.home)), '.kiro', '.crew-not-rendered') }),
});

const TILDE = /^(file|skill):\/\/~\/\.kiro\//;
const toForward = (path) => resolve(path).replace(/\\/g, '/');

/**
 * Point the `~/.kiro/...` resources of every agent of the build at `liveDir`, the isolated profile's `.kiro`.
 * Returns the number of resources rewritten.
 */
export function absolutizeResources({ toolDir, liveDir }) {
  const agents = join(toolDir, 'agents');
  if (!existsSync(agents)) return 0;
  const base = toForward(liveDir);
  let changed = 0;
  for (const name of readdirSync(agents).filter((entry) => entry.endsWith('.json')).sort()) {
    const file = join(agents, name);
    const agent = parseJson(readFileSync(file, 'utf8'));
    if (!Array.isArray(agent.resources)) continue;
    let touched = false;
    agent.resources = agent.resources.map((resource) => {
      if (typeof resource !== 'string' || !TILDE.test(resource)) return resource;
      touched = true;
      changed += 1;
      return resource.replace(TILDE, (_, scheme) => `${scheme}://${base}/`);
    });
    if (touched) writeFileSync(file, `${JSON.stringify(agent, null, 2)}\n`);
  }
  return changed;
}

// A session id is a file name: only the characters Kiro uses, never a path.
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const sessionFile = (toolDir, id) => (typeof id === 'string' && SESSION_ID.test(id) ? join(toolDir, 'sessions', 'cli', `${id}.json`) : null);

/** After a session: did Kiro leave it as sessions/cli/<id>.json in the isolated profile? (`kiro-cli acp` names the file by the ACP session id.) */
export function kiroEvidence(toolDir, session) {
  const file = sessionFile(toolDir, session.toolSessionId);
  return file && existsSync(file)
    ? { confirmed: true, detail: 'the session is in the isolated profile (sessions/cli)' }
    : { confirmed: false, detail: `no sessions/cli/${session.toolSessionId ?? '<id>'}.json in the isolated profile` };
}

const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

/**
 * The credits Kiro recorded for a session, from the session's own file in the isolated profile: the sum of the
 * `metering_usage` entries of its turns (the fields `core/usage/kiro.mjs` reads for the ledger). null when the file
 * or the metering is not there: a cost is never guessed, and 0 is never made up.
 */
export function kiroSessionCredits(toolDir, session) {
  const file = sessionFile(toolDir, session.toolSessionId);
  if (!file || !existsSync(file)) return null;
  let raw;
  try { raw = parseJson(readFileSync(file, 'utf8')); } catch { return null; }
  const state = raw?.session_state ?? raw ?? {};
  const turns = state.conversation_metadata?.user_turn_metadatas;
  if (!Array.isArray(turns)) return null;
  let total = 0;
  let metered = 0;
  for (const turn of turns) {
    const usage = turn?.metering_usage ?? turn?.meteringUsage;
    if (!Array.isArray(usage)) continue;
    metered += 1;
    total += usage.reduce((sum, item) => sum + number(item?.value ?? item?.amount ?? item?.credits), 0);
  }
  return metered ? { value: Math.round(total * 1e6) / 1e6, source: 'tool-session-file' } : null;
}
