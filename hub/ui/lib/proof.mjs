// Proof of done: what the agent says at the end of a turn, set against what the session really shows.
// Pure (no DOM, no Node), shared by the hub server, the CLI and the screen, like workspace-events.mjs.
//
// An agent ends a turn with "done, the tests pass". Cairn saw every command of the session, how each one ended
// and every file that changed. So fixed rules, never a model, answer for each thing the agent says:
//   proved        a command Cairn recognises ran, ended well, and nothing changed after it
//   unverified    Cairn cannot tell: nothing ran, the end of the command is hidden, files changed since...
//   contradicted  the session shows the opposite: the last run failed and nothing was changed or run again
// A false "proved" would be worse than no answer, so every doubt goes to "unverified", with the reason in plain
// words. Cairn runs nothing here and never judges whether the work is what the person asked for.
//
//   readLine(text)        a shell line as its simple commands and what joins them
//   checkKind(words)      which check a simple command is: test, build, lint, types, commit, push
//   readTestSummary(out)  the counts a test runner printed (node, jest, vitest, pytest, cargo, go, mocha...)
//   sessionChecks(state)  every check the session ran, with how it ended and what changed after it
//   readClaims(text)      what an answer claims: tests, build, lint, types, commit, push, done
//   turnProof(state, n)   the claims of turn n with their verdicts
//   sessionProof(state)   the proof of the last finished turn, as `cairn workspace proof --json` prints it

export const PROOF_SCHEMA = 'cairn.proof/1';
export const VERDICTS = Object.freeze(['proved', 'unverified', 'contradicted']);
export const CHECK_KINDS = Object.freeze(['test', 'build', 'lint', 'types', 'commit', 'push']);
export const CLAIM_KINDS = Object.freeze(['tests', 'build', 'lint', 'types', 'commit', 'push', 'done', 'unchecked']);

export const VERDICT_WORDS = Object.freeze({ proved: 'Proved', unverified: 'Not verified', contradicted: 'Contradicted' });
const CHECK_WORDS = { test: 'test', build: 'build', lint: 'lint', types: 'type check', commit: 'git commit', push: 'git push' };
const CLAIM_WORDS = { tests: 'Tests pass', build: 'The build passes', lint: 'Lint is clean', types: 'Types check', commit: 'Committed', push: 'Pushed', done: 'The work is done', unchecked: 'Not checked' };
const CLAIM_CHECK = { tests: 'test', build: 'build', lint: 'lint', types: 'types', commit: 'commit', push: 'push' };
const RANK = { proved: 0, unverified: 1, contradicted: 2 };

/** The limits every proof carries, in the words the screen shows. */
export const PROOF_LIMITS = Object.freeze([
  'Cairn reads what the tool reported about each command. It ran nothing itself.',
  'A change made by a script, or in another window, is not seen.',
  'Proved means the check ran and ended well after the last change, not that the work is what you asked for.',
]);

// ---------- reading a shell line ----------

/**
 * A shell line as simple commands: `{ parts: [{ words, text, after }], whole, pipefail }`. `after` is what joins
 * a part to the next (`&&`, `||`, `;`, `|`, `&`) or null for the last. `whole` is false when the line holds
 * syntax this reader does not follow (a sub-shell, a command substitution, a here-document, an unclosed quote):
 * its parts are still listed, but how the line ended then says nothing sure about any of them.
 */
export function readLine(text) {
  // A masked secret (`[redacted: GitHub token]`) is one word, whatever its label.
  const source = typeof text === 'string' ? text.replace(/\r\n/g, '\n').replace(/\\\n/g, ' ').replace(/\[redacted:[^\]\n]{0,60}\]/g, '[redacted]') : '';
  const parts = [];
  let words = [];
  let word = '';
  let started = false;
  let quote = null;
  let whole = source.trim() !== '' && source.length <= 4000 && !/…$/.test(source.trim());
  let from = 0;
  const flush = () => { if (started) words.push(word); word = ''; started = false; };
  const close = (after, at, next) => {
    flush();
    if (words.length) parts.push({ words, text: source.slice(from, at).trim(), after });
    words = [];
    from = next;
  };
  for (let at = 0; at < source.length; at += 1) {
    const char = source[at];
    const next = source[at + 1];
    if (quote) {
      if (char === quote) { quote = null; continue; }
      if (quote === '"' && (char === '`' || (char === '$' && next === '('))) whole = false;
      if (quote === '"' && char === '\\' && next !== undefined) { word += next; at += 1; continue; }
      word += char;
      continue;
    }
    if (char === '"' || char === "'") { quote = char; started = true; continue; }
    if (char === '\\' && next !== undefined) { word += next; started = true; at += 1; continue; }
    if (char === '\n' || char === ';') { close(';', at, at + 1); continue; }
    if (char === '&') {
      if (next === '&') { close('&&', at, at + 2); at += 1; continue; }
      // `2>&1` and `&>file` are where output goes, not a second command.
      if (source[at - 1] === '>' || next === '>') { word += char; started = true; continue; }
      close('&', at, at + 1);
      continue;
    }
    if (char === '|') {
      if (next === '|') { close('||', at, at + 2); at += 1; continue; }
      close('|', at, at + (next === '&' ? 2 : 1));
      if (next === '&') at += 1;
      continue;
    }
    if (/\s/.test(char)) { flush(); continue; }
    if (char === '`' || (char === '$' && next === '(') || char === '(' || char === ')' || char === '{' || char === '}' || (char === '<' && next === '<')) whole = false;
    word += char;
    started = true;
  }
  if (quote) whole = false;
  close(null, source.length, source.length);
  if (parts.length) {
    // Nothing follows the last part: a `;` or a new line ends it, anything else is a line cut short.
    const last = parts.at(-1);
    if (last.after && last.after !== ';' && last.after !== '&') whole = false;
    if (last.after !== '&') last.after = null;
  }
  const pipefail = parts.some((part) => part.words[0] === 'set' && part.words.includes('pipefail'));
  return { parts, whole, pipefail };
}

const WRAPPERS = new Set(['sudo', 'time', 'env', 'npx', 'bunx', 'pnpx', 'command', 'nice', 'nohup', 'xvfb-run', 'dotenv', 'cross-env', 'winpty', 'exec']);
const TWO_WORD_WRAPPERS = [['pnpm', 'exec'], ['pnpm', 'dlx'], ['yarn', 'dlx'], ['yarn', 'exec'], ['npm', 'exec'], ['uv', 'run'], ['poetry', 'run'], ['pipenv', 'run'], ['bundle', 'exec'], ['hatch', 'run'], ['pdm', 'run'], ['rye', 'run']];
const REDIRECT = /^(?:\d*>>?(?:&\d+)?|&>>?|\d*<)/;

/** The program and its arguments, without what stands in front (`FOO=1`, `sudo`, `npx`, `timeout 60`, `--`). */
function bare(words) {
  let list = words.filter((word) => !REDIRECT.test(word));
  for (let guard = 0; guard < 6 && list.length; guard += 1) {
    const first = list[0];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(first) || first === '--') { list = list.slice(1); continue; }
    if (first === 'timeout' && list.length > 2) { list = list.slice(/^-/.test(list[1]) ? 3 : 2); continue; }
    if (WRAPPERS.has(first)) { list = list.slice(1); while (list.length && /^-/.test(list[0]) && first !== 'npx') list = list.slice(1); continue; }
    if (TWO_WORD_WRAPPERS.some(([a, b]) => first === a && list[1] === b)) { list = list.slice(2); continue; }
    break;
  }
  if (!list.length) return null;
  let program = list[0].replace(/\\/g, '/').split('/').pop().toLowerCase().replace(/\.(exe|cmd|bat|ps1|sh)$/, '');
  let args = list.slice(1);
  if (/^python[\d.]*$|^py$/.test(program) && args[0] === '-m' && args[1]) { program = args[1].toLowerCase(); args = args.slice(2); }
  return { program, args };
}

const SCRIPT_KINDS = [
  [/^(?:t|tst|tests?|specs?|e2e|unit|integration|ci)$|^(?:test|e2e|spec)[:._-]|[:._-](?:tests?|e2e|spec)$/, 'test'],
  [/^(?:lint|eslint|clippy)$|^lint[:._-]|[:._-]lint$/, 'lint'],
  [/^(?:typecheck|type-check|types|tsc|check-types|check:types|tc)$/, 'types'],
  [/^(?:build|compile)$|^build[:._-]/, 'build'],
];
const scriptKind = (name) => SCRIPT_KINDS.find(([pattern]) => pattern.test(String(name).toLowerCase()))?.[1] ?? null;

// A test run that chose what to run: a name filter, or a file named on the line.
const FILTER_FLAG = /^(?:-k|-t|-g|-m|-run|--grep|--filter|--only|--only-changed|--changed|--related|--findRelatedTests|--test-name-pattern|--testNamePattern|--testPathPattern|--tests|--lf|--last-failed|--bail-out)(?:=|$)/;
const TEST_FILE = /::|\.(?:[cm]?[jt]sx?|py|rb|go|rs|php|java|kt|cs|swift|exs?)(?::\d+)?$/i;
const selects = (args) => args.some((arg) => FILTER_FLAG.test(arg) || (!/^-/.test(arg) && TEST_FILE.test(arg)));

const sub = (args) => args.find((arg) => !/^-/.test(arg)) ?? null;
const rest = (args, word) => args.slice(args.indexOf(word) + 1);

/**
 * Which check a simple command is: `{ kind, partial }` or null. `partial`: a test run that chose some tests only.
 * Only commands whose meaning is fixed are recognised; a project script counts by its name (`npm run lint`).
 */
export function checkKind(words) {
  const read = bare(Array.isArray(words) ? words : []);
  if (!read) return null;
  const { program, args } = read;
  const first = sub(args);
  const is = (kind, partial = false) => ({ kind, partial });
  const test = (after = args) => is('test', selects(after));
  switch (program) {
    case 'npm': case 'pnpm': case 'yarn': case 'bun': {
      if (!first) return null;
      if (program === 'bun' && first === 'test') return test(rest(args, first));
      const runs = first === 'run' || first === 'run-script';
      const script = runs ? sub(rest(args, first)) : first;
      if (!script || (program === 'npm' && !runs && !['test', 't', 'tst'].includes(first))) return null;
      const kind = scriptKind(script);
      if (!kind) return null;
      return kind === 'test' ? test(rest(args, script)) : is(kind);
    }
    case 'node': return args.includes('--test') ? test() : null;
    case 'deno': return first === 'test' ? test(rest(args, first)) : first === 'lint' ? is('lint') : first === 'check' ? is('types') : null;
    case 'jest': case 'vitest': case 'mocha': case 'ava': case 'tap': case 'pytest': case 'py.test': case 'unittest': case 'tox': case 'nox':
    case 'rspec': case 'phpunit': case 'ctest': case 'nosetests':
      return args.includes('--watch') || args.includes('--collect-only') || args.includes('--list') ? null : test();
    case 'playwright': return first === 'test' ? test(rest(args, first)) : null;
    case 'cypress': return first === 'run' ? test(rest(args, first)) : null;
    case 'go': return first === 'test' ? test(rest(args, first)) : first === 'build' ? is('build') : first === 'vet' ? is('lint') : null;
    case 'cargo': {
      if (first === 'test' || first === 'nextest') return test(rest(args, first).filter((arg) => arg !== 'run'));
      if (first === 'build') return is('build');
      if (first === 'clippy') return is('lint');
      if (first === 'check') return is('types');
      if (first === 'fmt') return args.includes('--check') ? is('lint') : null;
      return null;
    }
    case 'dotnet': return first === 'test' ? test(rest(args, first)) : first === 'build' ? is('build') : null;
    case 'swift': case 'mix': case 'zig': return first === 'test' ? test(rest(args, first)) : first === 'build' ? is('build') : null;
    case 'mvn': case 'mvnw': {
      if (args.includes('-DskipTests') || args.some((arg) => /^-Dmaven\.test\.skip/.test(arg))) return args.some((arg) => ['package', 'compile', 'install', 'verify'].includes(arg)) ? is('build') : null;
      if (args.includes('test') || args.includes('verify')) return is('test', args.some((arg) => /^-Dtest=/.test(arg)));
      return args.some((arg) => ['package', 'compile', 'install'].includes(arg)) ? is('build') : null;
    }
    case 'gradle': case 'gradlew': {
      if (args.includes('test') || args.includes('check')) return is('test', args.includes('--tests'));
      return args.includes('build') || args.includes('assemble') ? is('build') : null;
    }
    case 'make': case 'just': case 'task': case 'rake': {
      if (!first) return program === 'make' ? is('build') : null;
      return scriptKind(first) ? is(scriptKind(first)) : first === 'check' ? is('test') : first === 'all' ? is('build') : null;
    }
    case 'tsc': return args.includes('--noEmit') ? is('types') : args.includes('--watch') || args.includes('-w') ? null : is('build');
    case 'mypy': case 'pyright': case 'pyre': case 'flow': return is('types');
    case 'eslint': case 'flake8': case 'pylint': case 'stylelint': case 'rubocop': case 'shellcheck': case 'golangci-lint': return is('lint');
    case 'ruff': return !first || first === 'check' ? is('lint') : first === 'format' && args.includes('--check') ? is('lint') : null;
    case 'biome': return first === 'check' || first === 'lint' || first === 'ci' ? is('lint') : null;
    case 'prettier': return args.includes('--check') || args.includes('-c') || args.includes('--list-different') || args.includes('-l') ? is('lint') : null;
    case 'vite': case 'next': case 'nuxt': case 'astro': return first === 'build' ? is('build') : null;
    case 'webpack': case 'rollup': return args.includes('--watch') || args.includes('-w') ? null : is('build');
    case 'git': {
      if (first === 'commit') return args.includes('--dry-run') ? null : is('commit');
      if (first === 'push') return args.includes('--dry-run') || args.includes('-n') ? null : is('push');
      return null;
    }
    default: return null;
  }
}

const READ_ONLY = new Set(['ls', 'dir', 'cat', 'head', 'tail', 'less', 'more', 'grep', 'egrep', 'rg', 'ag', 'echo', 'printf', 'pwd', 'wc', 'which', 'where', 'type', 'printenv', 'date', 'whoami',
  'true', 'false', 'cd', 'pushd', 'popd', 'sleep', 'test', '[', 'stat', 'file', 'du', 'df', 'tree', 'sort', 'uniq', 'cut', 'diff', 'cmp', 'jq', 'export', 'set', 'source', '.', 'basename', 'dirname', 'realpath',
  'get-childitem', 'get-content', 'select-string', 'write-output', 'get-location', 'set-location']);
const GIT_READ_ONLY = new Set(['status', 'diff', 'log', 'show', 'add', 'commit', 'push', 'rev-parse', 'describe', 'blame', 'ls-files', 'fetch', 'remote', 'shortlog', 'grep', 'cat-file', 'ls-remote', 'config']);

/** Whether a simple command sends its output into a file (`> out.txt`), which changes the folder. */
function writesFile(words) {
  for (let i = 0; i < words.length; i += 1) {
    const match = /^(?:\d*|&)>>?(.*)$/.exec(words[i]);
    if (!match) continue;
    const target = match[1] || words[i + 1] || '';
    if (/^&\d$/.test(target) || /^(?:\/dev\/null|\$null|nul)$/i.test(target)) continue;
    return true;
  }
  return false;
}

/** Whether a simple command leaves the files of the folder as they are (reads, moves around, checks, records in git). */
function leavesFiles(words) {
  if (writesFile(words)) return false;
  const read = bare(words);
  if (!read) return true;
  if (checkKind(words)) return true;
  const { program, args } = read;
  if (program === 'git') return args.length === 0 || GIT_READ_ONLY.has(sub(args) ?? '');
  if (program === 'find') return !args.some((arg) => ['-delete', '-exec', '-execdir', '-ok'].includes(arg));
  if (args.length === 1 && /^(?:-v|-V|--version|version)$/.test(args[0])) return true;
  return READ_ONLY.has(program);
}

// ---------- reading what a test runner printed ----------

const lastMatch = (text, pattern) => { let found = null; for (const match of text.matchAll(pattern)) found = match; return found; };
const count = (text, pattern) => { const match = pattern.exec(text); return match ? Number(match[1]) : 0; };

/**
 * The counts a test runner printed at the end of its run: `{ passed, failed, by }`, or null when no summary this
 * reader knows is in the output. Only whole summary lines count, never a word like "passed" somewhere in the text.
 */
export function readTestSummary(output) {
  const text = typeof output === 'string' ? output.replace(/\u001b\[[0-9;]*m/g, '') : '';
  if (!text) return null;
  // node --test (TAP and spec reporters)
  const nodePass = lastMatch(text, /^(?:#|ℹ) pass (\d+)\s*$/gm);
  const nodeFail = lastMatch(text, /^(?:#|ℹ) fail (\d+)\s*$/gm);
  if (nodePass && nodeFail) return { passed: Number(nodePass[1]), failed: Number(nodeFail[1]) + count(text, /^(?:#|ℹ) cancelled (\d+)\s*$/m), by: 'node' };
  // jest and vitest: "Tests:  1 failed, 12 passed, 13 total" / " Tests  1 failed | 11 passed (12)"
  const jest = lastMatch(text, /^\s*Tests:?\s+(.*(?:passed|failed|total).*)$/gm);
  if (jest) {
    const files = lastMatch(text, /^\s*Test (?:Suites|Files):?\s+(.*)$/gm);
    // A file that could not load fails without a failed test: count the files only when no test is counted as failed.
    return { passed: count(jest[1], /(\d+) passed/), failed: count(jest[1], /(\d+) failed/) || (files ? count(files[1], /(\d+) failed/) : 0), by: 'jest' };
  }
  // pytest: "==== 1 failed, 4 passed in 0.12s ===="
  const pytest = lastMatch(text, /^=+ (.*?) in [\d.]+ ?s(?:econds)?(?: \([^)]*\))? =+\s*$/gm);
  if (pytest) return { passed: count(pytest[1], /(\d+) passed/), failed: count(pytest[1], /(\d+) failed/) + count(pytest[1], /(\d+) errors?/), by: 'pytest' };
  // cargo test: one "test result:" line per crate
  const cargo = [...text.matchAll(/^test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed/gm)];
  if (cargo.length) return { passed: cargo.reduce((sum, m) => sum + Number(m[1]), 0), failed: cargo.reduce((sum, m) => sum + Number(m[2]), 0), by: 'cargo' };
  // mocha
  const mocha = lastMatch(text, /^\s*(\d+) passing\b/gm);
  if (mocha) return { passed: Number(mocha[1]), failed: count(text, /^\s*(\d+) failing\b/m), by: 'mocha' };
  // dotnet test
  const dotnet = lastMatch(text, /(?:Passed|Failed)!\s+-\s+Failed:\s+(\d+),\s+Passed:\s+(\d+)/g);
  if (dotnet) return { passed: Number(dotnet[2]), failed: Number(dotnet[1]), by: 'dotnet' };
  // Maven surefire: the last "Tests run:" line is the total
  const maven = lastMatch(text, /Tests run: (\d+), Failures: (\d+), Errors: (\d+)/g);
  if (maven) return { passed: Number(maven[1]) - Number(maven[2]) - Number(maven[3]), failed: Number(maven[2]) + Number(maven[3]), by: 'maven' };
  // rspec
  const rspec = lastMatch(text, /^(\d+) examples?, (\d+) failures?/gm);
  if (rspec) return { passed: Number(rspec[1]) - Number(rspec[2]), failed: Number(rspec[2]), by: 'rspec' };
  // python unittest: "Ran 5 tests in 0.01s" then "OK" or "FAILED (failures=1)"
  const ran = lastMatch(text, /^Ran (\d+) tests? in [\d.]+s\s*$/gm);
  if (ran) {
    const bad = /^FAILED \((.*)\)\s*$/m.exec(text);
    if (bad) { const failed = count(bad[1], /failures=(\d+)/) + count(bad[1], /errors=(\d+)/); return { passed: Math.max(0, Number(ran[1]) - failed), failed: Math.max(1, failed), by: 'unittest' }; }
    if (/^OK\b/m.test(text)) return { passed: Number(ran[1]), failed: 0, by: 'unittest' };
  }
  // phpunit
  const php = lastMatch(text, /^OK \((\d+) tests?, /gm);
  if (php) return { passed: Number(php[1]), failed: 0, by: 'phpunit' };
  // go test: one line per package
  const goOk = [...text.matchAll(/^ok\s+\S+\s+(?:[\d.]+s|\(cached\))/gm)].length;
  const goFail = [...text.matchAll(/^(?:FAIL\s+\S+|--- FAIL:)/gm)].length;
  if (goOk || goFail) return { passed: goOk, failed: goFail, by: 'go' };
  return null;
}

// ---------- the checks of a session ----------

const short = (text, max = 120) => { const value = String(text ?? '').replace(/\s+/g, ' ').trim(); return value.length > max ? `${value.slice(0, max - 1)}…` : value; };
const TOOL_WORDS = { 'claude-code': 'Claude Code', copilot: 'Copilot', kiro: 'Kiro', codex: 'Codex' };
const toolWord = (tool) => TOOL_WORDS[tool] ?? 'The tool';

const SHELL = /(?:^|[\\/])(?:(?:ba|z|da)?sh|pwsh|powershell)(?:\.exe)?$/i;
/** Codex runs every command through a shell (`/bin/bash -lc 'npm test'`): the line inside, which decides how it ends. */
function inside(text) {
  const { parts, whole } = readLine(text);
  const words = whole && parts.length === 1 ? parts[0].words : [];
  return words.length === 3 && SHELL.test(words[0]) && /^-(?:l?c|Command)$/i.test(words[1]) ? words[2] : text;
}

/** The command of a shell step: the whole line when the session kept it, else what an older session shows of it. */
function lineOf(item) {
  if (typeof item.command === 'string' && item.command) return { text: inside(item.command), kept: true };
  const title = typeof item.title === 'string' && /^Run /.test(item.title) ? item.title.slice(4) : null;
  const text = title ?? (typeof item.detail === 'string' ? item.detail : null);
  if (!text) return null;
  return { text, kept: !/…$/.test(text) && text.length < 200 && (title === null || text.length < 79) };
}

/** Why the end of the line says nothing sure about part `at`, or null when it does. */
function hidden(line, at) {
  if (!line.whole) return 'the line uses shell syntax Cairn does not read whole';
  for (let i = at; i < line.parts.length - 1; i += 1) {
    const after = line.parts[i].after;
    if (after === '||') return i === at ? 'a failure is caught by what follows it (`||`)' : 'a later failure is caught on the same line (`||`)';
    if (after === '|' && !line.pipefail) return i === at ? 'its output goes through another command (`|`), and that one decides how the line ends' : 'the line ends with a pipe (`|`)';
    if (after === ';') return 'another command runs after it whatever happens (`;`), and that one decides how the line ends';
    if (after === '&') return 'it was left running in the background (`&`)';
  }
  if (line.parts.at(-1).after === '&') return 'it was left running in the background (`&`)';
  return null;
}

/** Whether the person, or Cairn for them, refused this step: it never ran. */
const refused = (state, item) => state.items.some((other) => other.kind === 'permission' && other.callId === item.id && other.outcome === 'denied');

function judge(state, item, line, at, kind, kept) {
  const unknown = (why) => ({ result: 'unknown', how: null, why, counts: null });
  if (refused(state, item)) return unknown('it was not allowed to run');
  if (item.status === 'pending' || item.status === 'in_progress') return unknown('it has not finished');
  if (item.status === 'cancelled') return unknown('it was stopped before its end');
  if (item.background) return unknown('it was left running in the background');
  const summary = kind === 'test' ? readTestSummary(item.output) : null;
  const counts = summary ? { passed: summary.passed, failed: summary.failed } : null;
  const mask = kept ? hidden(line, at) : 'this session did not keep the whole command';
  const exit = Number.isInteger(item.exit) ? item.exit : null;
  const failed = item.status === 'failed' || (exit !== null && exit !== 0);
  const ended = item.status === 'completed' && exit === 0;
  // A failed line names this part only when nothing else on it could have failed.
  const alone = line.parts.every((part, i) => i === at || leavesFiles(part.words) && !checkKind(part.words));
  if (summary) {
    if (summary.failed > 0) return { result: 'failed', how: 'summary', why: `its own summary counts ${summary.failed} failed`, counts };
    if (summary.passed === 0) return { ...unknown('its summary counts no test at all'), counts };
    if (failed) return { ...unknown(`its summary counts ${summary.passed} passed, yet the line ended with an error`), counts };
    return { result: 'passed', how: ended && !mask ? 'exit' : 'summary', why: `${summary.passed} passed, none failed`, counts };
  }
  if (kind === 'commit' && item.status === 'completed' && /^\[[^\]\n]+ [0-9a-f]{7,40}\] /m.test(item.output ?? '')) return { result: 'passed', how: 'summary', why: 'git answered with the new commit', counts: null };
  if (failed) {
    if (!alone || mask) return unknown('the line ended with an error, and Cairn cannot tell which part of it failed');
    return { result: 'failed', how: 'exit', why: exit !== null && exit !== 0 ? `it ended with an error (exit status ${exit})` : 'it ended with an error', counts: null };
  }
  if (ended) return mask ? unknown(mask) : { result: 'passed', how: 'exit', why: 'it ended without an error', counts: null };
  return unknown(`${toolWord(state.tool)} did not say how the command ended, and its output has no summary Cairn knows`);
}

const CHANGE_KINDS = new Set(['edit', 'delete', 'move']);

/** The same run written two ways (`npm test`, `CI=1 npm test 2>&1`) is one command: the later run replaces the earlier. */
function sameRun(words) {
  const read = bare(words);
  return read ? [read.program, ...read.args].join(' ') : words.join(' ');
}

/**
 * Every check the session ran, in order: `[{ id, callId, kind, command, line, agent, turn, at, endedAt, result,
 * how, why, counts, partial, changedAfter }]`. `result` is passed, failed or unknown (with `why` in plain words);
 * `how` says what settled it (`exit`: the end of the command, `summary`: the counts it printed).
 * `changedAfter`: what changed files after the run and up to the end of `untilTurn` (null: nothing did):
 * `{ count, files, command }`, where `command` is a later command Cairn cannot rule out as a change.
 */
export function sessionChecks(state, { untilTurn = Infinity } = {}) {
  const items = (state?.items ?? []).filter((item) => (item.turn ?? 0) <= untilTurn);
  const checks = [];
  const changes = []; // { at: index, files, command }
  items.forEach((item, index) => {
    if (item.kind !== 'tool') return;
    if (CHANGE_KINDS.has(item.toolKind) && item.status !== 'failed' && item.status !== 'cancelled') { changes.push({ at: index, files: item.locations ?? [], command: null }); return; }
    if (item.toolKind !== 'execute') return;
    const source = lineOf(item);
    if (!source) return;
    const line = readLine(source.text);
    line.parts.forEach((part, at) => {
      const is = checkKind(part.words);
      if (!is) return;
      checks.push({
        id: `${item.id}#${at}`, callId: item.id, index, kind: is.kind, command: short(part.text, 200), key: sameRun(part.words), line: source.text, agent: item.agent ?? null, turn: item.turn ?? null,
        at: item.at ?? null, endedAt: item.endedAt ?? null, partial: is.partial, ...judge(state, item, line, at, is.kind, source.kept),
      });
    });
    // A command Cairn cannot read as harmless may have changed files: what ran before it is no longer sure.
    const harmless = line.whole && source.kept && line.parts.every((part) => leavesFiles(part.words));
    if (!harmless && item.status !== 'cancelled' && !refused(state, item)) changes.push({ at: index, files: [], command: short(source.text, 80) });
  });
  return checks.map(({ index, key, ...check }) => {
    const later = changes.filter((change) => change.at > index);
    const files = [...new Set(later.flatMap((change) => change.files))];
    const command = later.find((change) => change.command)?.command ?? null;
    const changedAfter = later.length ? { count: files.length, files: files.slice(0, 5), command } : null;
    // `key` (not listed, not printed): what makes two lines the same run, whatever stands around the command.
    return Object.defineProperty({ ...check, changedAfter }, 'key', { value: key, enumerable: false });
  });
}

// ---------- what an answer claims ----------

const NOT_RUN = /\b(?:have ?n[o']t|did ?n[o']t|could ?n[o']t|was ?n[o']t able to|not able to|unable to|cannot|can[’']?t|can ?not)\s+(?:\w+\s+){0,3}?(?:run|ran|execute|test|verify|check)\b|\bwithout running\b|\b(?:not|never) (?:been )?(?:run|tested|verified|executed)\b|\buntested\b|\bn[’']ai pas (?:pu |encore )?(?:lanc|ex[ée]cut|test|v[ée]rifi)\w*|\bpas (?:[ée]t[ée] |encore )?(?:lanc|test|v[ée]rifi|ex[ée]cut)[ée]\w*|\bsans (?:lancer|ex[ée]cuter|tester)\b/i;
const HEDGE = /\b(?:should|would|will|might|may|could|need(?:s|ed)? to|ha(?:s|ve) to|must|make sure|ensure|once|if|whether|unless|until|verify that|check that|to confirm|please|you can|you should|you may|you(?:'|’)ll|next steps?|todo|to do|remain(?:s|ing)?|not yet|expect(?:ed)? to|try|let me|i(?:'|’)ll|i will|going to|want to|plan to|before|after you|when you)\b|\b(?:devrai\w*|pourr\w*|faudra\w*|il faut|il reste|reste à|à vérifier|si |quand |une fois|avant de|je vais|pense[zr]? à|veuille[zr]?|n[’']oublie)\b/i;
const NO_FAILURES = /\b(?:no|0|zero|without(?: any)?)\s+(?:test\s+)?(?:failures?|failing tests?|failed tests?|regressions?)\b|\bnothing (?:fails|is failing|broke)\b|\baucun (?:test )?(?:[ée]chec|test (?:en [ée]chec|cass[ée]|rouge))\b|\b0 [ée]checs?\b/i;
const TESTS_FAIL = /\btests?\b[^.!?\n]{0,60}\b(?:fail(?:s|ed|ing|ures?)?|broken|red|[ée]chou\w*|cass[ée]\w*|rouges?|en [ée]chec)\b|\b(?:fail(?:ing|ed)|broken)\s+tests?\b|\b\d+\s+(?:tests?\s+)?fail(?:ed|ing|ures?)\b/i;

const NEGATED = /\b(?:not|never|no longer|fails? to|failed to|pas encore)\b|n[’']t\b|\bne\s+\S+\s+(?:pas|plus)\b|\bn[’']\S+\s+(?:pas|plus)\b/i;

const POSITIVE = {
  tests: [
    /\btests?(?: suite)?\b[^.!?\n]{0,60}?\b(?:pass(?:es|ed|ing)?|green|succeed(?:s|ed)?|successful(?:ly)?|are ok)\b/i,
    /\b(?:passing|green) tests?\b|\btest suite is (?:green|passing)\b/i,
    /\b(?:tous |toutes )?(?:les |mes |nos )?(?:\d+ )?tests?\b[^.!?\n]{0,60}?\b(?:passent|passe|pass[ée]s?|r[ée]ussi\w*|au vert|verts?|sont ok)\b/i,
  ],
  build: [
    /\b(?:the |a )?(?:build|compilation)\b[^.!?\n]{0,40}?\b(?:succeed\w*|pass\w*|green|clean\w*|successful\w*|works|is ok|completes?\w*)\b/i,
    /\b(?:compiles|builds|built|compiled)\s+(?:successfully|cleanly|fine|correctly|without (?:any )?errors?)\b/i,
    /\b(?:le |la )?(?:build|compilation)\b[^.!?\n]{0,40}?\b(?:passe|r[ée]ussi\w*|ok|au vert|fonctionne)\b|\bcompile\s+(?:sans erreur|correctement|bien)\b/i,
  ],
  lint: [
    /\b(?:lint(?:er|ing)?|eslint|ruff|clippy|flake8|rubocop)\b[^.!?\n]{0,40}?\b(?:pass\w*|clean|green|ok|no (?:errors?|warnings?|issues?|problems?)|sans erreur|propre|passe)\b/i,
    /\bno\s+lint(?:ing|er)?\s+(?:errors?|issues?|warnings?|problems?)\b|\baucune erreur de lint\b/i,
  ],
  types: [
    /\b(?:type[- ]?check(?:s|ing|er)?|typecheck|tsc|mypy|pyright|typescript)\b[^.!?\n]{0,40}?\b(?:pass\w*|clean|green|ok|no (?:errors?|issues?)|sans erreur|passe)\b/i,
    /\bno\s+(?:type|typescript|typing)\s+errors?\b|\baucune erreur de typ(?:e|age)\b/i,
  ],
  commit: [
    /\b(?:committed|commited)\b|\b(?:created|made) (?:a |the )?commit\b|\bcommit(?:t)?[ée]e?s?\b|\bcommit (?:cr[ée][ée]|fait|effectu[ée])\b/i,
  ],
  push: [
    /\bpushed\b|\bpouss[ée]e?s?\b|\bpush (?:fait|effectu[ée])\b/i,
  ],
  done: [
    /^(?:all )?(?:done|finished|completed?|all set)\b|\b(?:is|are|now|all|task|work|changes?|implementation|fix|feature|refactor\w*|migration)\s+(?:is |are |now )?(?:complete|completed|done|finished|ready|in place)\b|\b(?:works now|now works?|is (?:now )?working)\b/i,
    /^(?:fixed|added|updated|implemented|refactored|created|removed|changed|replaced|renamed|rewrote|resolved|applied|moved|migrated)\b/i,
    /\bi(?:[’']ve| have)?\s+(?:just |now |also |successfully )?(?:fixed|implemented|updated|added|changed|refactored|rewrote|rewritten|created|removed|modified|replaced|renamed|moved|written|wrote|applied|made|resolved|finished|completed)\b/i,
    /^(?:termin[ée]|fini|corrig[ée]|ajout[ée]|modifi[ée]|impl[ée]ment[ée]|cr[ée][ée]|supprim[ée]|remplac[ée]|renomm[ée]|mis à jour)\b|\bc[’']est (?:fait|termin[ée]|fini|corrig[ée]|en place)\b|\best (?:termin[ée]e?|finie?|corrig[ée]e?|en place|pr[êe]te?)\b|\bfonctionne (?:maintenant|d[ée]sormais)\b|\bj[’']ai (?:ajout|modifi|corrig|cr[ée]|mis à jour|remplac|supprim|renomm|[ée]crit|r[ée][ée]crit|termin|fini|impl[ée]ment)\w*/i,
  ],
};

/** The prose of an answer: code blocks left out, one sentence per entry. */
function sentences(text) {
  const prose = String(text ?? '').replace(/```[\s\S]*?(?:```|$)/g, '\n').replace(/`([^`\n]*)`/g, '$1');
  // A sentence, and each side of a `;` or a "but": "I committed the fix; I have not pushed it" says two things.
  return prose.split(/\n+|(?<=[.!?])\s+(?=[A-ZÀ-Ý0-9"“(*])|;\s+|,?\s+(?:but|however|though|mais|cependant|par contre)\s+/i).map((part) => part.replace(/^[\s>*#\-–•\d.)✅✔☑✓]+/, '').replace(/[*_]{1,3}/g, '').trim()).filter((part) => part.length > 2 && part.length <= 400);
}

/**
 * What an answer claims, one entry per kind (its first sentence that says so): `[{ kind, quote }]`.
 * A sentence about what should or will be true, or what the person should do, claims nothing. Two kinds are
 * admissions, not claims: `unchecked` (the agent says it did not run or verify) and `failing` (it says tests fail).
 */
export function readClaims(text) {
  const found = new Map();
  for (const written of sentences(text)) {
    // Accents are folded for the rules (`\b` knows plain letters only); the quote keeps the words as written.
    const sentence = written.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const add = (kind) => { if (!found.has(kind)) found.set(kind, { kind, quote: short(written, 200) }); };
    if (NOT_RUN.test(sentence)) { add('unchecked', sentence); continue; }
    const cleared = NO_FAILURES.test(sentence);
    if (!cleared && TESTS_FAIL.test(sentence) && !HEDGE.test(sentence)) { add('failing', sentence); continue; }
    if (HEDGE.test(sentence)) continue;
    if (cleared) add('tests', sentence);
    // "The tests do not pass", "the build is not green": the opposite of a claim.
    else if (NEGATED.test(sentence)) { if (/\btests?\b/i.test(sentence)) add('failing', sentence); continue; }
    for (const [kind, patterns] of Object.entries(POSITIVE)) {
      if (kind === 'tests' && /\b(?:wrote|written|added|created|updated|write|add|[ée]crit|ajout[ée])\b[^.!?\n]{0,30}\btests?\b/i.test(sentence) && !/\bpass|passent|green|vert/i.test(sentence)) continue;
      if (patterns.some((pattern) => pattern.test(sentence))) add(kind, sentence);
    }
  }
  return [...found.values()];
}

// ---------- the proof of a turn ----------

const code = (text) => `\`${short(text, 70)}\``;
const names = (files) => files.map((path) => String(path).replace(/\\/g, '/').split('/').pop()).join(', ');

function since(check) {
  const after = check.changedAfter;
  if (!after) return null;
  if (after.count) return `${after.count} ${after.count === 1 ? 'file' : 'files'} changed after it (${names(after.files)}${after.count > after.files.length ? '…' : ''})`;
  return `a command that may change files ran after it (${code(after.command)})`;
}

/** The last run of each distinct command of one kind. */
function latest(checks, kind) {
  const last = new Map();
  for (const check of checks) if (check.kind === kind) { const key = check.key ?? check.command; last.delete(key); last.set(key, check); }
  return [...last.values()];
}

/** How a passed run is told: by the end of the command when Cairn knows it, else by what the command printed. */
function passedWords(run) {
  if (run.kind === 'commit' && run.how === 'summary') return `${code(run.command)} went through: git answered with the new commit`;
  const counted = run.counts ? `${run.counts.passed} passed and none failed` : null;
  if (run.how === 'summary') return `${code(run.command)} printed ${counted}`;
  return counted ? `${code(run.command)} ended without an error (${counted})` : `${code(run.command)} ended without an error`;
}

function judgeKind(checks, kind, { stale = true } = {}) {
  const runs = latest(checks, kind);
  const word = CHECK_WORDS[kind];
  if (!runs.length) return { verdict: 'unverified', reason: `No ${word} command was seen in this session.`, checks: [] };
  const ids = runs.map((run) => run.id);
  const firm = runs.find((run) => run.result === 'failed' && !(stale && run.changedAfter));
  if (firm) return { verdict: 'contradicted', reason: `${code(firm.command)} failed: ${firm.why}. Nothing was changed or run again after it.`, checks: ids };
  const retry = runs.find((run) => run.result === 'failed');
  if (retry) return { verdict: 'unverified', reason: `${code(retry.command)} failed, then ${since(retry)}, and it was not run again.`, checks: ids };
  const dark = runs.find((run) => run.result === 'unknown');
  if (dark) return { verdict: 'unverified', reason: `${code(dark.command)} ran, but ${dark.why}.`, checks: ids };
  const old = stale ? runs.find((run) => run.changedAfter) : null;
  if (old) return { verdict: 'unverified', reason: `${code(old.command)} passed, then ${since(old)}, and it was not run again.`, checks: ids };
  const part = runs.every((run) => run.partial) ? runs[0] : null;
  if (part) return { verdict: 'unverified', reason: `Only the tests chosen on the line ran (${code(part.command)}, ${part.why}). The rest of the suite did not.`, checks: ids };
  const good = runs.filter((run) => !run.partial).at(-1);
  return { verdict: 'proved', reason: `${passedWords(good)}${stale ? ', and nothing changed after it' : ''}.${good.how === 'summary' && good.kind === 'test' ? ' Cairn read this in the summary the tests printed.' : ''}`, checks: ids };
}

function judgeDone(checks, { failing, changed }) {
  const all = ['test', 'build', 'lint', 'types'].flatMap((kind) => latest(checks, kind));
  const ids = all.map((run) => run.id);
  if (failing) return { verdict: 'unverified', reason: 'The agent itself says tests fail.', checks: ids };
  const firm = all.find((run) => run.result === 'failed' && !run.changedAfter);
  if (firm) return { verdict: 'contradicted', reason: `${code(firm.command)} failed (${firm.why}) and nothing was changed or run again after it.`, checks: ids };
  const tests = judgeKind(checks, 'test');
  if (tests.verdict === 'proved') return { verdict: 'proved', reason: `${tests.reason} Whether it is what you asked for is yours to judge.`, checks: ids };
  if (tests.checks.length) return { verdict: 'unverified', reason: tests.reason, checks: ids };
  const other = all.find((run) => run.result === 'passed' && !run.changedAfter);
  if (other) return { verdict: 'unverified', reason: `Only the ${CHECK_WORDS[other.kind]} ran after the last change (${code(other.command)}, passed). No test did.`, checks: ids };
  return { verdict: 'unverified', reason: changed ? `${changed} ${changed === 1 ? 'file' : 'files'} changed and no test, build or check ran after the last change.` : 'No test, build or check ran in this session.', checks: ids };
}

/** The main agent's last words of a turn: what it wrote after its last step. */
function finalAnswer(state, turn) {
  const items = state.items.filter((item) => item.turn === turn);
  let from = 0;
  items.forEach((item, at) => { if (item.kind === 'tool' || item.kind === 'permission') from = at + 1; });
  return items.slice(from).filter((item) => item.kind === 'assistant' && !item.agent && item.text).map((item) => item.text).join('\n\n');
}

/**
 * The proof of one finished turn: `{ turn, verdict, claims: [{ kind, label, quote, verdict, reason, checks }],
 * checks, changed }`, or null when the turn is still open or its answer claims nothing Cairn can set against
 * the session. `verdict` is the worst of the claims. `changed`: files changed in the session up to that turn.
 */
export function turnProof(state, turn) {
  if (!state || !Number.isInteger(turn) || turn < 1 || turn > state.turn) return null;
  if (turn === state.turn && state.turnOpen) return null;
  const said = readClaims(finalAnswer(state, turn));
  if (!said.length) return null;
  const checks = sessionChecks(state, { untilTurn: turn });
  const upTo = state.items.filter((item) => (item.turn ?? 0) <= turn && item.kind === 'tool');
  const changed = new Set(upTo.filter((item) => CHANGE_KINDS.has(item.toolKind) && item.status !== 'failed' && item.status !== 'cancelled').flatMap((item) => item.locations ?? [])).size;
  const ran = upTo.some((item) => item.toolKind === 'execute');
  const failing = said.some((claim) => claim.kind === 'failing');
  const claims = [];
  for (const claim of said) {
    if (claim.kind === 'failing') continue;
    let judged;
    if (claim.kind === 'unchecked') judged = { verdict: 'unverified', reason: 'The agent says so itself.', checks: [] };
    else if (claim.kind === 'done') {
      // "Done" in a turn of plain talk claims nothing about the folder.
      if (!changed && !ran) continue;
      judged = judgeDone(checks, { failing, changed });
    } else judged = judgeKind(checks, CLAIM_CHECK[claim.kind], { stale: claim.kind !== 'commit' && claim.kind !== 'push' });
    claims.push({ kind: claim.kind, label: CLAIM_WORDS[claim.kind], quote: claim.quote, ...judged });
  }
  // "Done" adds nothing next to a sharper claim that already carries the same checks.
  const sharp = claims.some((claim) => claim.kind === 'tests');
  const kept = sharp ? claims.filter((claim) => claim.kind !== 'done') : claims;
  if (!kept.length) return null;
  const verdict = kept.reduce((worst, claim) => (RANK[claim.verdict] > RANK[worst] ? claim.verdict : worst), 'proved');
  const used = new Set(kept.flatMap((claim) => claim.checks));
  return { turn, verdict, claims: kept, checks: checks.filter((check) => used.has(check.id)), changed };
}

/** One sentence for a whole proof, as a session row or a status line shows it. */
export function proofLine(proof) {
  if (!proof) return null;
  const worst = proof.claims.find((claim) => claim.verdict === proof.verdict) ?? proof.claims[0];
  return `${VERDICT_WORDS[proof.verdict]}: ${worst.label.toLowerCase()}. ${worst.reason}`;
}

/** The last finished turn that has a proof, newest first, looking back at most `depth` turns. */
function lastProof(state, depth = 1) {
  const end = state.turnOpen ? state.turn - 1 : state.turn;
  for (let turn = end; turn >= 1 && turn > end - depth; turn -= 1) {
    const proof = turnProof(state, turn);
    if (proof) return proof;
  }
  return null;
}

/** What a session row needs of the proof of its last finished turn: `{ turn, verdict, text }` or null. */
export function proofSummary(state) {
  if (!state || !Array.isArray(state.items)) return null;
  const proof = lastProof(state);
  return proof ? { turn: proof.turn, verdict: proof.verdict, text: short(proofLine(proof), 240) } : null;
}

// A session in one of these states is at work again: its last finished answer is no longer the news.
const AT_WORK = ['starting', 'working', 'needs-you'];

/**
 * The last answers of many sessions, counted by verdict: `sessions` are the rows of GET /api/workspace, each with
 * its `proof` (proofSummary). A session at work again, or whose last answer claims nothing, is left out.
 * `rows` are the ones that are not proved, contradicted first, then the most recent.
 */
export function proofTally(sessions) {
  const count = { proved: 0, unverified: 0, contradicted: 0 };
  const rows = [];
  for (const s of Array.isArray(sessions) ? sessions : []) {
    const verdict = s && s.proof ? s.proof.verdict : null;
    if (!VERDICTS.includes(verdict) || AT_WORK.includes(s.status)) continue;
    count[verdict] += 1;
    if (verdict !== 'proved') rows.push({ id: s.id, verdict, text: String(s.proof.text || ''), at: String(s.updatedAt || s.startedAt || ''), session: s });
  }
  rows.sort((a, b) => (a.verdict === b.verdict ? b.at.localeCompare(a.at) : a.verdict === 'contradicted' ? -1 : 1));
  return { count, total: count.proved + count.unverified + count.contradicted, rows };
}

/**
 * The proof of a session as `cairn workspace proof --json` and the hub print it. `turn`: which turn (default: the
 * last finished one). `verdict` is `none` when that turn claims nothing; `turns` lists every turn that has a proof.
 */
export function sessionProof(state, { turn = null } = {}) {
  const end = state.turnOpen ? state.turn - 1 : state.turn;
  const at = Number.isInteger(turn) ? turn : end;
  const proof = turnProof(state, at);
  const turns = [];
  for (let n = 1; n <= end; n += 1) { const one = turnProof(state, n); if (one) turns.push({ turn: n, verdict: one.verdict }); }
  return {
    schema: PROOF_SCHEMA, session: state.id ?? null, tool: state.tool ?? null, turn: at, finished: at >= 1 && at <= end,
    verdict: proof ? proof.verdict : 'none', claims: proof ? proof.claims : [], checks: proof ? proof.checks : [], changed: proof ? proof.changed : null,
    allChecks: sessionChecks(state, { untilTurn: at }), turns, limits: [...PROOF_LIMITS],
  };
}
