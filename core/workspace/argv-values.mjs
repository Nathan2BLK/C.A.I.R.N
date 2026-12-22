// Values that end up on an agent CLI's command line (or in its session requests): agent and model names,
// and the tool's own session id when a session is reopened. Each starts with a letter or digit, so none can
// be read as an option (`--foo`), and uses a short, fixed alphabet. The one place these rules live.

export const AGENT_NAME = /^[A-Za-z0-9][\w:.-]{0,79}$/;
export const MODEL_NAME = /^[A-Za-z0-9][\w.:/@[\]-]{0,79}$/;
// Claude Code uses UUIDs; ACP agents use their own ids (UUID-like). No dots, slashes or spaces.
export const TOOL_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/;

// A choice a tool offered in its own list, sent back in a session request and never on a command line. Copilot
// names its modes by address (`https://.../session-modes#plan`), hence `#` and the length.
export const OPTION_VALUE = /^[A-Za-z0-9][\w.:/@[\]#+-]{0,119}$/;

export const validOptionValue = (value) => typeof value === 'string' && OPTION_VALUE.test(value);
export const validAgent = (value) => typeof value === 'string' && AGENT_NAME.test(value);
export const validModel = (value) => typeof value === 'string' && MODEL_NAME.test(value);
export const validToolSessionId = (value) => typeof value === 'string' && TOOL_SESSION_ID.test(value);

/** Throws when a value about to go on a command line breaks its rule (defence in depth for the drivers). */
export function assertArgv({ agent = null, model = null, resume = null, sessionId = null } = {}) {
  if (agent !== null && agent !== undefined && !validAgent(agent)) throw new Error(`Refused agent name: ${String(agent).slice(0, 40)}`);
  if (model !== null && model !== undefined && !validModel(model)) throw new Error(`Refused model name: ${String(model).slice(0, 40)}`);
  for (const id of [resume, sessionId]) if (id !== null && id !== undefined && !validToolSessionId(id)) throw new Error(`Refused session id: ${String(id).slice(0, 40)}`);
}
