// The diagnostic journal's closed catalogue: every event Cairn may write, and the fields each one may carry.
// A field that is not declared here is dropped (and counted), never written: the journal holds codes,
// numbers and names from Cairn's own code, never text a person typed or a brain holds.
//
// Field types (core/log/events.mjs checks them):
//   int, ms        whole numbers (ms: a duration, rounded)
//   bool
//   code           an error or outcome code from code: ENOENT, invalid_settings, git-auth (letters, digits, . _ : -)
//   word           an identifier from Cairn's code: a job kind, a tool id, a command (a-z, digits, -)
//   version        1.2.3 or 1.2.3-rc.1
//   alias          a brain's local alias (b + 6 hex), never its name
//   route          a hub route from the route table, never the requested address
//   frames         stack frames inside Cairn's own files, as relative-path:line
//   enum:<a|b|c>   one of these values

export const LEVELS = Object.freeze(['error', 'warn', 'info', 'debug']);
export const SOURCES = Object.freeze(['cli', 'hub', 'service', 'job', 'schedule', 'workspace', 'update', 'backup', 'support', 'brain', 'log', 'app']);

const ERROR = { error: 'code', errname: 'code', frames: 'frames' };

export const EVENTS = Object.freeze({
  // CLI: one line per command at its end; hooks, status line and MCP calls only in detailed mode unless they fail.
  'cli.command': { command: 'word', sub: 'word', exit: 'int', ms: 'ms', json: 'bool', ...ERROR },
  'cli.crash': { command: 'word', ...ERROR },

  // Hub (the local server behind the app).
  'hub.start': { port: 'int', ms: 'ms', supervised: 'bool', node: 'version' },
  'hub.warm': { ms: 'ms', relink: 'ms', brain: 'ms', doctor: 'ms', install: 'ms', ledger: 'ms' },
  'hub.doctor': { ms: 'ms', state: 'ms', drift: 'ms', tools: 'ms', packs: 'ms', mcp: 'ms', path: 'ms', engines: 'ms', git: 'ms' },
  'hub.install': { ms: 'ms', render: 'ms', skills: 'ms', budget: 'ms', drift: 'ms', preview: 'ms' },
  'hub.stop': { ms: 'ms' },
  'hub.request': { method: 'enum:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS', route: 'route', status: 'int', ms: 'ms', ...ERROR },
  'hub.request.slow': { method: 'enum:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS', route: 'route', status: 'int', ms: 'ms' },

  // Background service (supervisor).
  'service.start': { node: 'version' },
  'service.hub.exit': { exit: 'int', restart: 'bool', crashes: 'int', ms: 'ms' },
  'service.giveup': { crashes: 'int' },
  'service.stop': { reason: 'enum:signal|asked|crashes' },

  // Hub jobs and maintenance work.
  'job.end': { kind: 'word', ok: 'bool', ms: 'ms', ...ERROR },

  // Scheduled tasks: the kind and how the run ended; never the task's name or text.
  'schedule.run': { kind: 'enum:ai|script', status: 'word', ms: 'ms' },

  // Workspace sessions (tools run in the app).
  'workspace.session.start': { tool: 'word', level: 'word', resumed: 'bool' },
  'workspace.session.end': { tool: 'word', reason: 'word', exit: 'int', ms: 'ms', turns: 'int' },

  // Updates of Cairn itself.
  'update.check': { ok: 'bool', available: 'bool', ms: 'ms', ...ERROR },
  'update.apply': { ok: 'bool', from: 'version', to: 'version', ms: 'ms', ...ERROR },

  // Brain backups and syncs (push, pull, fetch from the Brains screen).
  'backup.run': { ok: 'bool', skipped: 'int', ms: 'ms', ...ERROR },
  'brain.sync': { op: 'enum:push|pull|fetch', brain: 'alias', ok: 'bool', ms: 'ms', ...ERROR },

  // Support report.
  'support.report': { bytes: 'int', events: 'int', findings: 'int' },

  // The journal itself.
  'log.config': { enabled: 'bool', detailed: 'bool', hours: 'int' },
  'log.prune': { removed: 'int', bytes: 'int' },

  // The desktop app (written by the app itself, same format).
  'app.start': { ms: 'ms' },
  'app.hub.fail': { error: 'code' },
  'app.update': { ok: 'bool', to: 'version', error: 'code' },
  'app.export': { ok: 'bool', error: 'code' },
  'app.open': { what: 'enum:docs|browser', ok: 'bool', error: 'code' },
});

export const sourceOf = (event) => event.split('.')[0];
