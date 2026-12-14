import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultLedgerPath } from '../audit/audit.mjs';
import { measureBudget } from '../check/budget.mjs';
import { installPackNames } from '../packs.mjs';
import { collectBeforeReport } from '../usage/collect.mjs';
import { checkWindows, currentWords, MIN_SESSIONS, runBaseline } from './baseline.mjs';
import { defaultRoots, runReplay, transcriptRoots } from './replay.mjs';

export const SCENARIOS_DIR = fileURLToPath(new URL('../../evals/scenarios', import.meta.url));

export const resultsDir = (home) => join(resolve(home), 'evals', 'results');

export function writeResult(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
  return file;
}

// Newest `<prefix>-*.json` in the results directory (names sort by date), or null.
export function latestResultFile(home, prefix) {
  const directory = resultsDir(home);
  if (!existsSync(directory)) return null;
  const name = readdirSync(directory).filter((file) => file.startsWith(`${prefix}-`) && file.endsWith('.json')).sort().at(-1);
  return name ? join(directory, name) : null;
}

/** What `cairn eval replay` does; `out: false` skips the results file. */
export function replayAndSave({ home, sessionsDir, kiroSessionsDir, claudeSessionsDir, scenariosDir = SCENARIOS_DIR, only, since, roots = defaultRoots(), out }) {
  const result = runReplay({ sessionsDir, kiroSessionsDir, claudeSessionsDir, scenariosDir, only, since, roots });
  if (out === false) return { result, file: null };
  const file = out ? resolve(out) : join(resultsDir(home), `replay-${result.generated.slice(0, 10)}.json`);
  return { result, file: writeResult(file, result) };
}

async function measureCurrentWords(home, adapters) {
  try {
    return currentWords(await measureBudget({ home, packs: installPackNames({ home }), adapters }));
  } catch (error) {
    return { note: 'current install, not historical', harnesses: [], error: error.message };
  }
}

/** What `cairn eval baseline` computes: usage collection first (unless `collect` is false), then the report. */
export async function baselineWithCollect({ home, windows, sessionsDir, kiroSessionsDir, claudeSessionsDir, scenariosDir = SCENARIOS_DIR, ledgerPath, roots = defaultRoots(),
  minSessions = MIN_SESSIONS, adapters, collect = true, now = new Date() }) {
  checkWindows(windows.before, windows.after);
  const ledger = ledgerPath ?? defaultLedgerPath(home);
  // Collect into the ledger this report reads, from the roots it reads, since the earliest window start.
  const sources = transcriptRoots({ sessionsDir, kiroSessionsDir, claudeSessionsDir, roots });
  const usageCollect = collectBeforeReport({ skip: !collect, copilotRoot: sources.copilot, kiroRoot: sources.kiro, claudeRoot: sources.claude, ledgerPath: ledger, since: windows.before.start });
  return runBaseline({
    ...windows,
    sessionsDir,
    kiroSessionsDir,
    claudeSessionsDir,
    scenariosDir,
    ledgerPath: ledger,
    roots,
    minSessions,
    budget: await measureCurrentWords(home, adapters),
    usageCollect,
    now,
  });
}
