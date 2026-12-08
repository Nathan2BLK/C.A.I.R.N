import { closeSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The legacy brain CLI (`brain-cli`) and Cairn both ship a `brain` command. Agents must use the
// brain MCP tools or `cairn brain <command>`; these checks show which `brain` a shell would run and
// whether the vault contract still tells agents to call the bare legacy commands.

export const CAIRN_BRAIN_BIN = fileURLToPath(new URL('../../cli/bin/brain.mjs', import.meta.url));
// A bare `brain <command>` in backticks, for example `brain search ...` or `brain ingest done`
// (not `cairn brain search`): agent-facing text must name the MCP tools or `cairn brain`.
export const LEGACY_BRAIN_COMMAND = /`brain [a-z][a-z-]*/;
const SHIM_BYTES = 16 * 1024;

function head(path) {
  const descriptor = openSync(path, 'r');
  try {
    const buffer = Buffer.alloc(Math.min(SHIM_BYTES, statSync(path).size));
    readSync(descriptor, buffer, 0, buffer.length, 0);
    return buffer.toString('utf8');
  } finally {
    closeSync(descriptor);
  }
}

const isFile = (path) => {
  try { return statSync(path).isFile(); } catch { return false; }
};

function classify(candidate) {
  let real = candidate;
  try { real = realpathSync(candidate); } catch { /* keep the PATH entry */ }
  if (real === CAIRN_BRAIN_BIN) return 'cairn';
  let text = '';
  try { text = head(real); } catch { return 'other'; }
  if (/brain-cli/i.test(text)) return 'legacy';
  if (/cli[\\/]+bin[\\/]+brain\.mjs/.test(text) || /cairn brain/.test(text)) return 'cairn';
  return 'other';
}

/**
 * Every `brain` on PATH, in PowerShell resolution order (per PATH entry: `.ps1`, then PATHEXT, then
 * the extensionless shim, which Windows does not run), each classified as `cairn` (a Cairn
 * cli/bin/brain.mjs), `legacy` (brain-cli) or `other`. `status`/`path` describe the first runnable
 * one, or `absent`. Quoted PATH entries are unquoted. Reads at most 16 KB per shim; nothing is executed.
 */
export function brainOnPath({ env = process.env, platform = process.platform } = {}) {
  const pathValue = env.PATH ?? env.Path ?? '';
  const windows = platform === 'win32';
  const extensions = windows
    ? [...new Set(['.ps1', ...(env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map((ext) => ext.toLowerCase()), ''])]
    : [''];
  const directories = pathValue.split(windows ? ';' : delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1').trim())
    .filter(Boolean);
  const candidates = [];
  const seen = new Set();
  for (const directory of directories) {
    for (const extension of extensions) {
      const candidate = join(directory, `brain${extension}`);
      const key = windows ? candidate.toLowerCase() : candidate;
      if (seen.has(key) || !isFile(candidate)) continue;
      seen.add(key);
      candidates.push({ path: candidate, status: classify(candidate), runnable: !(windows && extension === '') });
    }
  }
  const first = candidates.find(({ runnable }) => runnable);
  return { status: first?.status ?? 'absent', path: first?.path ?? null, candidates };
}

export function brainOnPathFindings(result) {
  const findings = [];
  if (result.status === 'legacy') {
    findings.push({
      rule: 'brain-on-path', severity: 'warn', file: result.path,
      message: `The \`brain\` command on PATH is the legacy brain-cli (${result.path}). Agents must use the brain MCP tools or \`cairn brain <command>\`.`,
      fix: 'Keep the legacy CLI only for what Cairn does not have yet (daily, Jira sync, gateway login); never give agents bare `brain` commands.',
    });
  } else if (result.status === 'other') {
    findings.push({
      rule: 'brain-on-path', severity: 'info', file: result.path,
      message: `The \`brain\` command on PATH (${result.path}) is neither Cairn nor the legacy brain-cli.`,
    });
  }
  const others = (result.candidates ?? []).filter(({ path }) => path !== result.path);
  if (others.length > 0) {
    findings.push({
      rule: 'brain-on-path', severity: 'info', file: result.path ?? others[0].path,
      message: `Other \`brain\` commands found: ${others.map(({ path, status, runnable }) => `${path} [${status}${runnable ? '' : ', not run by Windows'}]`).join(', ')}.`,
    });
  }
  return findings;
}

/** Line numbers of the vault `AGENTS.md` that call a bare legacy command (lines that say "legacy" are marked on purpose). */
export function vaultContractLegacyLines(vault) {
  if (!vault) return null;
  const path = join(vault, 'AGENTS.md');
  if (!isFile(path) || statSync(path).size > 1024 * 1024) return null;
  const text = readFileSync(path, 'utf8');
  return { path, lines: text.split(/\r?\n/).flatMap((line, index) => (LEGACY_BRAIN_COMMAND.test(line) && !/legacy/i.test(line) ? [index + 1] : [])) };
}

export function vaultContractFindings(result) {
  if (!result || result.lines.length === 0) return [];
  const shown = result.lines.slice(0, 5).join(', ');
  return [{
    rule: 'vault-contract-legacy-cli', severity: 'warn', file: result.path,
    message: `The vault contract tells agents to run bare legacy \`brain\` commands on ${result.lines.length} line(s) (${shown}${result.lines.length > 5 ? ', ...' : ''}).`,
    fix: 'Name the brain MCP tools (brain_search, brain_get, ...) or `cairn brain <command>`; mark commands only the legacy CLI has with "(legacy, until ported)".',
  }];
}
