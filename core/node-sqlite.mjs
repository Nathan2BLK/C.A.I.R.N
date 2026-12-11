/**
 * Loads node:sqlite without its one-time "SQLite is an experimental feature" warning.
 * Node 22 prints that warning to stderr the first time the module is loaded; Node 24 does not.
 * Cairn treats stderr as the channel for real problems, so only that exact warning is dropped:
 * every other warning still reaches process.emitWarning. Throws like require() when the module
 * is missing (Node older than 22.13).
 */
export function loadNodeSqlite() {
  const emitWarning = process.emitWarning;
  process.emitWarning = function filteredEmitWarning(warning, ...args) {
    const type = typeof args[0] === 'string' ? args[0] : args[0]?.type ?? warning?.name;
    const message = typeof warning === 'string' ? warning : warning?.message;
    if (type === 'ExperimentalWarning' && /\bSQLite\b/.test(String(message))) return undefined;
    return emitWarning.call(this, warning, ...args);
  };
  try {
    const module = process.getBuiltinModule?.('node:sqlite');
    if (!module) throw new Error(`node:sqlite is not available in Node ${process.versions.node}`);
    return module;
  } finally {
    process.emitWarning = emitWarning;
  }
}
