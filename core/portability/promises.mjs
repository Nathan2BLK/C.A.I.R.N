// What Cairn promises about a team, and how far each tool really keeps it. "The same team everywhere" is only
// true when a tool applies a rule itself; the rest is an instruction the model may forget, or is simply not
// there. This table says which, tool by tool, so nobody has to find out the hard way.
//
//   applied   the tool does it: the model cannot do otherwise
//   asked     written in the instructions; the tool would let the model do otherwise
//   missing   this tool has no such thing, or Cairn does not install it there yet
//
// Every cell is a claim from the tool's own documentation (see `sources` in adapters/<tool>/capabilities.json).
// `cairn portability check <tool>` replaces a claim by what the real tool did on this computer (check.mjs).

export const LEVELS = Object.freeze(['applied', 'asked', 'missing']);
export const PORTABLE_TOOLS = Object.freeze(['claude-code', 'codex', 'copilot', 'kiro', 'vscode']);
export const TOOL_TITLE = Object.freeze({ 'claude-code': 'Claude Code', codex: 'Codex', copilot: 'Copilot CLI', kiro: 'Kiro', vscode: 'VS Code' });

/** How a session led by the coordinator starts in each tool. */
export const START = Object.freeze({
  'claude-code': 'claude --agent cairn:coordinator',
  codex: 'codex --profile cairn',
  copilot: 'copilot --agent coordinator',
  kiro: 'kiro-cli chat --agent cairn-coordinator',
  vscode: 'choose coordinator in the agents menu of the chat',
});

const applied = (note) => ({ level: 'applied', note });
const asked = (note) => ({ level: 'asked', note });
const missing = (note) => ({ level: 'missing', note });

/** Each promise: what the person gets, and per tool the documented level with one plain sentence. */
export const PROMISES = Object.freeze([
  {
    id: 'rules', title: 'Your rules reach every agent of the team', checked: true,
    tools: {
      'claude-code': applied('Written in each agent.'),
      codex: applied('In ~/.codex/AGENTS.md, which started agents read too. An AGENTS.override.md there would replace it.'),
      copilot: applied('In ~/.copilot/copilot-instructions.md; each specialist asks for that file.'),
      kiro: applied('A steering file that is always included.'),
      vscode: applied('The same files as Copilot CLI.'),
    },
  },
  {
    id: 'rules-everywhere', title: 'A session without the team follows your rules too', checked: false,
    tools: {
      'claude-code': missing('Claude Code loads no rules file from a plugin. Start the session with the coordinator.'),
      codex: applied('Every Codex session reads ~/.codex/AGENTS.md.'),
      copilot: applied('Every Copilot session reads ~/.copilot/copilot-instructions.md.'),
      kiro: applied('The steering file is always included.'),
      vscode: applied('The same file as Copilot CLI.'),
    },
  },
  {
    id: 'coordinator', title: 'The coordinator can lead a session', checked: true,
    tools: {
      'claude-code': applied('As the agent of the session.'),
      codex: applied('Through a profile. A plain `codex` session keeps its own lead.'),
      copilot: applied('As the agent of the session.'),
      kiro: applied('As the agent of the session.'),
      vscode: applied('As the agent chosen in the chat.'),
    },
  },
  {
    id: 'team', title: 'Every agent of the team can be started', checked: true,
    tools: {
      'claude-code': applied('Listed as cairn:<role>.'),
      codex: applied('Listed as cairn-<role>.'),
      copilot: applied('Listed by the task tool.'),
      kiro: applied('Listed as cairn-<role>.'),
      vscode: applied('Listed by the task tool.'),
    },
  },
  {
    id: 'team-only', title: 'The coordinator starts only its own team', checked: true,
    tools: {
      'claude-code': applied('Its Agent tool holds the list of the team; any other agent is refused.'),
      codex: asked('Codex also offers its own agents and has no list to limit them.'),
      copilot: asked('Copilot also offers its own agents and has no list to limit them.'),
      kiro: applied('One subagent/<name> entry per agent; any other is refused.'),
      vscode: asked('The Copilot harness has no list to limit them.'),
    },
  },
  {
    id: 'no-chain', title: 'A specialist cannot start other agents', checked: true,
    tools: {
      'claude-code': applied('A specialist has no Agent tool.'),
      codex: applied('Codex gives a started agent no tool to start another, at its default depth.'),
      copilot: applied('A specialist has no task tool.'),
      kiro: applied('A permission rule denies it.'),
      vscode: applied('A specialist has no task tool.'),
    },
  },
  {
    id: 'role-tools', title: 'A specialist only has the tools of its role', checked: true,
    tools: {
      'claude-code': applied('A planner that must not edit has no edit tool.'),
      codex: asked('An agent file cannot limit tools: a planner is told not to edit, but the shell is there. The sandbox of your session still applies.'),
      copilot: applied('A planner that must not edit has no edit tool.'),
      kiro: applied('A planner that must not edit has no write tool.'),
      vscode: applied('A planner that must not edit has no edit tool.'),
    },
  },
  {
    id: 'role-model', title: 'Each agent runs on the model you chose for it', checked: false,
    tools: {
      'claude-code': applied('Light, standard and deep work each have a default model.'),
      codex: applied('Once you map your models; without a map an agent uses the model of the session.'),
      copilot: applied('Once you map your models. A model your plan lacks falls back to the model of the session.'),
      kiro: applied('Once you map your models; without a map an agent uses the default model.'),
      vscode: applied('Once you map your models.'),
    },
  },
  {
    id: 'skills', title: 'Cairn\'s skills are offered', checked: true,
    tools: {
      'claude-code': applied('Part of the plugin.'),
      codex: applied('In ~/.agents/skills, the shared Agent Skills folder.'),
      copilot: applied('In ~/.copilot/skills.'),
      kiro: applied('In ~/.kiro/skills.'),
      vscode: applied('The same folder as Copilot CLI.'),
    },
  },
  {
    id: 'own-skills', title: 'Skills kept for you are never started by the model', checked: true,
    tools: {
      'claude-code': applied('They are not in the list the model sees. You start them by name.'),
      codex: applied('They are not in the list the model sees. You start them by name, with $.'),
      copilot: applied('They are not in the list the model sees. You start them by name.'),
      kiro: asked('Kiro lists every skill; its text says who starts it.'),
      vscode: applied('They are not in the list the model sees. You start them by name.'),
    },
  },
  {
    id: 'brain', title: 'The brain tools are there', checked: true,
    tools: {
      'claude-code': applied('Part of the plugin.'),
      codex: applied('In the cairn profile. A plain `codex` session does not have them.'),
      copilot: applied('In ~/.copilot/mcp-config.json.'),
      kiro: applied('In ~/.kiro/settings/mcp.json.'),
      vscode: applied('The same file as Copilot CLI.'),
    },
  },
  {
    id: 'brain-reads', title: 'Reading the brain never interrupts you', checked: true,
    tools: {
      'claude-code': missing('Claude Code asks until you allow it once: choose "do not ask again" for the Cairn brain tools.'),
      codex: applied('Reads are approved in advance; every write still asks.'),
      copilot: missing('Copilot asks until you allow it once for the session.'),
      kiro: applied('Reads are approved in advance; every write still asks.'),
      vscode: missing('VS Code asks until you allow it.'),
    },
  },
  {
    id: 'digest', title: 'A session starts with a summary of the brain', checked: true,
    tools: {
      'claude-code': applied('A hook at the start of the session.'),
      codex: applied('A hook at the start of the session, once you trusted it: type /hooks in Codex.'),
      copilot: applied('A hook at the start of the session.'),
      kiro: applied('A hook at the start of the session.'),
      vscode: asked('It reads the hook folder of Copilot CLI, but its page does not say what it does with the summary. The rules ask the model to fetch it.'),
    },
  },
  {
    id: 'compaction', title: 'The summary comes back after a long conversation is compacted', checked: false,
    tools: {
      'claude-code': applied('The same hook runs again.'),
      codex: applied('The same hook runs again.'),
      copilot: missing('No documented way to add text after a compaction.'),
      kiro: applied('A hook after the compaction.'),
      vscode: missing('No documented way to add text after a compaction.'),
    },
  },
  {
    id: 'note-check', title: 'A badly written brain note is caught at once', checked: false,
    tools: {
      'claude-code': applied('A hook after each edit tells the agent what to fix.'),
      codex: missing('Not installed yet. `cairn brain lint` finds it later.'),
      copilot: missing('Not installed yet. `cairn brain lint` finds it later.'),
      kiro: applied('A hook after each edit tells the agent what to fix.'),
      vscode: missing('Not installed yet. `cairn brain lint` finds it later.'),
    },
  },
]);

export const promise = (id) => PROMISES.find((item) => item.id === id);
