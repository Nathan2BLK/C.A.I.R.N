// The environment every process Cairn starts gets: the parent's, minus Cairn's own secrets.
//
// The hub's run token (CAIRN_HUB_TOKEN) approves agent actions and starts sessions; a child that could read
// it (an agent CLI, a command the agent runs, git and its hooks) could answer its own approval cards. The hub
// deletes it from process.env as soon as it has read it, and every spawn goes through childEnv() so a later
// caller passing an explicit env cannot bring it back.

/** Names of Cairn-internal secrets no child process may inherit (compared without case: Windows env names). */
export const INTERNAL_SECRETS = Object.freeze(['CAIRN_HUB_TOKEN']);

const SECRET_NAMES = new Set(INTERNAL_SECRETS.map((name) => name.toUpperCase()));

/** A new environment object: `env` without Cairn's internal secrets. Never changes `env`. */
export function childEnv(env = process.env) {
  const out = {};
  for (const [name, value] of Object.entries(env ?? {})) {
    if (value === undefined || SECRET_NAMES.has(name.toUpperCase())) continue;
    out[name] = value;
  }
  return out;
}

/** Read an internal secret from process.env once, then remove it so nothing started later inherits it. */
export function takeSecret(name, env = process.env) {
  let value;
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() !== name.toUpperCase()) continue;
    value ??= env[key];
    delete env[key];
  }
  return value || undefined;
}
