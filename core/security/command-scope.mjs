// Which shell commands are ordinary work inside a folder, for the Assisted level (core/workspace/autonomy.mjs).
// An allow list, not a deny list: a command goes ahead only when every part of it is understood and known
// (read, search, test, build, lint, format, record work in local git) and every path it names stays inside the
// session folder. Anything else is asked: publishing, deleting, installing, going online, other folders,
// scripts Cairn does not know, and any shell syntax that could hide a second command.
//
// This is a limit on what is approved, not a sandbox: a project's tests and builds run the project's own code,
// with the person's rights on the computer. The screen and the documentation say so.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { editRefusal } from './edit-scope.mjs';
import { isInside, pathApi, realPathOf } from './real-path.mjs';

const MAX_COMMAND = 4000;
const NULL_SINK = /(^|\s)(?:[12]?>>?\s?(?:\/dev\/null|\$null)|2>&1)(?=\s|$|[;|&])/gi;

/**
 * Cut a command line into its simple commands, or say why it is not read. Quotes are honoured; whatever a shell
 * (bash, PowerShell or cmd) could expand, or read as another command inside quotes, is refused.
 * @returns {{ ok: true, commands: string[][] } | { ok: false, why: string }}
 */
export function splitCommand(text, { platform = process.platform } = {}) {
  const refuse = (why) => ({ ok: false, why });
  if (typeof text !== 'string' || !text.trim()) return refuse('no command to read');
  if (text.length > MAX_COMMAND) return refuse('a very long command');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b-\u001f\u007f\u0085\u2028\u2029]/.test(text.replace(/\r\n/g, '\n'))) return refuse('hidden characters');
  // PowerShell reads typographic quotes as quotes; no other reader does.
  if (platform === 'win32' && /[\u2018-\u201f]/.test(text)) return refuse('typographic quotes');
  const source = text.replace(/\r\n/g, '\n').replace(NULL_SINK, '$1 ').trim();
  const commands = [[]];
  let word = '';
  let started = false;
  let quote = null;
  const flush = () => { if (started) commands.at(-1).push(word); word = ''; started = false; };
  const next = () => { flush(); if (commands.at(-1).length) commands.push([]); };
  for (let at = 0; at < source.length; at += 1) {
    const char = source[at];
    if (quote) {
      if (char === quote) { quote = null; continue; }
      if ('&|;<>%^\n`$!'.includes(char) || (char === '\\' && platform !== 'win32')) return refuse('special characters inside quotes');
      word += char;
      continue;
    }
    if (char === '"' || char === "'") { quote = char; started = true; continue; }
    if (char === '\n' || char === ';') { next(); continue; }
    if (char === '&') { if (source[at + 1] !== '&') return refuse('a command left running in the background'); at += 1; next(); continue; }
    if (char === '|') { if (source[at + 1] === '|') at += 1; next(); continue; }
    if (/\s/.test(char)) { flush(); continue; }
    if (char === '<' || char === '>') return refuse('output written to a file, or input read from one');
    if ('`$(){}%^!#'.includes(char)) return refuse('a command built from another one or from a variable');
    if (char === '\\' && platform !== 'win32') return refuse('escaped characters');
    word += char;
    started = true;
  }
  if (quote) return refuse('an unclosed quote');
  flush();
  if (!commands.at(-1).length) commands.pop();
  return commands.length ? { ok: true, commands } : refuse('no command to read');
}

const only = (words, pattern) => words.every((word) => pattern.test(word));
const flagsOf = (words) => words.filter((word) => word.startsWith('-'));
const SAFE_SCRIPT = /^(?:test|tests|build|lint|check|typecheck|type-check|format|fmt|coverage|unit)(?:[:_-](?!.*(?:deploy|publish|release|push|prod|clean|reset))[\w:-]+)?$/i;
// These runners take options that write anywhere they are told, install, or send a report away: those are asked.
const RUNNER_ASKED = /^(?:-o\b|-o.|--(?:out|init|install|non-interactive|pa|basetemp|junit|report-log|result-log|migrate|upload|ui|api|host|open|serve))/i;
const runnerOk = (args) => !flagsOf(args).some((flag) => RUNNER_ASKED.test(flag));
const RUNNERS = new Set(['tsc', 'eslint', 'prettier', 'biome', 'vitest', 'jest', 'mocha', 'ava', 'stylelint', 'svelte-check', 'vue-tsc']);
const ANY = () => true;

// npm and friends: a known script, then only what goes to that script.
const packageScript = (bare) => (args) => {
  const words = args.filter((word) => !/^(?:-s|--silent)$/.test(word));
  const script = words[0] === 'run' || words[0] === 'run-script' ? words[1] : words[0];
  const rest = words.slice(words[0] === script ? 1 : 2);
  if (!script || !SAFE_SCRIPT.test(script)) return false;
  // Without `run`: `npm build` is not the project's script, `yarn build` is.
  if (words[0] === script && !bare && script !== 'test') return false;
  const cut = rest.indexOf('--');
  return flagsOf(cut === -1 ? rest : rest.slice(0, cut)).length === 0;
};

function gitCommand([verb, ...args]) {
  const flags = flagsOf(args);
  // Git accepts shortened long options: --out is --output.
  if (flags.some((flag) => /^--(?:ou|ex|te)/i.test(flag))) return false;
  switch (verb) {
    case 'status': case 'diff': case 'log': case 'show': case 'rev-parse': case 'ls-files': case 'blame': case 'shortlog': case 'describe': return true;
    case 'branch': return only(args, /^(?:-a|-v|-vv|-r|--list|--all|--show-current)$/);
    case 'add': return only(flags, /^(?:-A|--all|-u|--update|-v|--)$/);
    case 'commit': {
      for (let at = 0; at < args.length; at += 1) {
        if (/^-a?m$/.test(args[at])) { at += 1; if (at >= args.length) return false; continue; }
        if (!/^(?:-a|-q|--all|--quiet|--message=.*)$/.test(args[at])) return false;
      }
      return true;
    }
    case 'switch': return args.length === 2 && args[0] === '-c' && /^[\w][\w./-]*$/.test(args[1]);
    case 'checkout': return args.length === 2 && args[0] === '-b' && /^[\w][\w./-]*$/.test(args[1]);
    default: return false;
  }
}

const sub = (...verbs) => ([verb, ...args]) => verbs.includes(verb) && !flagsOf(args).some((flag) => /^--?(?:config|toolexec|exec|vettool)/i.test(flag));

// Program name -> may it run with these arguments? Paths are checked apart, for every program.
const PROGRAMS = {
  ls: ANY, dir: ANY, pwd: ANY, cat: ANY, type: ANY, head: ANY, tail: (a) => !flagsOf(a).some((f) => /^(?:-\w*f|--f|--retry|--pid)/i.test(f)),
  wc: ANY, grep: (a) => !flagsOf(a).some((flag) => /^(?:-[A-Za-z]*R|--deref)/.test(flag)), findstr: ANY, echo: ANY, which: ANY, where: ANY, stat: ANY, basename: ANY, dirname: ANY, true: (a) => !a.length,
  cut: ANY, diff: ANY, nl: ANY,
  sort: (a) => only(a, /^-[nrufVh]+$|^-k[\d.,nr]+$|^-t[,:]$/), uniq: (a) => only(a, /^-[cdui]+$/),
  rg: (a) => !flagsOf(a).some((flag) => /^--(?:pre|host|follow)|^-[A-Za-z]*L/.test(flag)),
  find: (a) => !a.some((word) => /^-(?:exec|ok|delete|fprint|fls|follow|L$|H$)/.test(word)),
  'get-childitem': ANY, gci: ANY, 'get-content': ANY, gc: ANY, 'select-string': ANY, 'select-object': ANY, 'measure-object': ANY, 'test-path': ANY, 'get-location': ANY,
  git: gitCommand,
  npm: packageScript(false), pnpm: packageScript(true), yarn: packageScript(true), bun: packageScript(false),
  node: (a) => (a[0] === '--test' && !flagsOf(a.slice(1)).some((flag) => !/^--test-(?:name-pattern|only|reporter|concurrency|timeout)(?:=[\w.-]+)?$/.test(flag))) || (/^(?:--check|-c)$/.test(a[0]) && a.length === 2) || (a.length === 1 && /^(?:-v|--version)$/.test(a[0])),
  pytest: runnerOk, mypy: runnerOk, ruff: (a) => sub('check', 'format')(a) && runnerOk(a), black: ANY,
  cargo: sub('test', 'build', 'check', 'clippy', 'fmt'),
  go: (a) => sub('test', 'build', 'vet', 'fmt')(a) && !flagsOf(a).some((flag) => /^--?(?:o$|o=|ldflags|gcflags|asmflags|gccgoflags|overlay|modfile)/i.test(flag)),
  // An MSBuild property can hold a whole command (PreBuildEvent), so none is let through.
  dotnet: (a) => sub('build', 'test', 'format')(a) && only(flagsOf(a), /^(?:-c|--configuration|--no-restore|--no-build|--nologo|-v|--verbosity|--filter|-f|--framework|--verify-no-changes)(?:=[\w.-]+)?$/) && !a.some((word) => /^[/@]/.test(word)),
  mvn: (a) => a.length > 0 && only(a, /^(?:test|compile|verify|package|-q|-B|-o)$/), mvnw: (a) => a.length > 0 && only(a, /^(?:test|compile|verify|package|-q|-B|-o)$/),
  gradle: (a) => a.length > 0 && only(a, /^(?:test|build|check|--quiet|-q|--offline)$/), gradlew: (a) => a.length > 0 && only(a, /^(?:test|build|check|--quiet|-q|--offline)$/),
  make: (a) => a.length > 0 && only(a, /^(?:test|build|lint|check|format|fmt)$/),
};
for (const name of ['python', 'python3', 'py']) PROGRAMS[name] = (a) => (a[0] === '-m' && ['pytest', 'unittest', 'mypy'].includes(a[1]) && runnerOk(a.slice(2))) || (a.length === 1 && a[0] === '--version');

/** File names that usually hold a password, a key or a token. By name only, so it is a reminder and not a guarantee. */
const SECRET_FILE = /(?:^|[\\/:])(?:\.env(?!\.(?:example|sample|template|dist)$)[\w.-]*|\.netrc|_netrc|\.npmrc|\.pypirc|\.pgpass|\.htpasswd|\.git-credentials|id_(?:rsa|dsa|ecdsa|ed25519)|credentials(?:\.\w+)?|secrets?\.\w+|[\w.-]+\.(?:pem|key|pfx|p12|jks|keystore|kdbx))$/i;
export const secretFile = (path) => SECRET_FILE.test(String(path ?? '')) || /(?:^|[\\/:])\.(?:[*?[]|e[*?[]|en[*?[])/i.test(String(path ?? ''));

// Programs that print what files hold. Named files are judged by their name; these also read files nobody named:
// a search through a folder, or a wildcard.
const PRINTS = new Set(['cat', 'type', 'head', 'tail', 'grep', 'findstr', 'rg', 'cut', 'diff', 'nl', 'sort', 'uniq', 'get-content', 'gc', 'select-string', 'sls', 'git']);
const LISTS = new Set(['get-childitem', 'gci', 'ls', 'dir', 'find']);
const SEARCHES = new Set(['grep', 'rg', 'findstr', 'select-string', 'sls']);
// Options of a search that take the next word as their value: that word is neither what is looked for nor a place.
const TAKES_VALUE = {
  grep: /^(?:-[A-Za-z]*[ABCmefdD]|--(?:after-context|before-context|context|max-count|regexp|file|directories|devices|include|exclude|exclude-dir|exclude-from|label|color|colour|binary-files))$/,
  rg: /^(?:-[A-Za-z.]*[ABCmefgtTjMErd]|--(?:after-context|before-context|context|max-count|regexp|file|glob|iglob|type|type-not|type-add|threads|max-columns|encoding|replace|max-depth|maxdepth|max-filesize|sort|sortr|color|colors|engine|pre|pre-glob|ignore-file|path-separator|context-separator|field-match-separator|field-context-separator|dfa-size-limit|regex-size-limit))$/,
};
const SWEEP_LIMIT = 20_000;
const SKIPPED = new Set(['.git', 'node_modules']);
// A file of code named like a secret (`secrets.mjs`) is the program that handles them, not a place to keep one.
const CODE = /\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kt|cs|php|swift|c|h|cpp|hpp|md|mdx|html|css)$/i;
const holdsSecret = (path) => secretFile(path) && !CODE.test(path);
/** `--recurs` for `--recursive`: an option cut short, as the programs accept it. */
const cut = (flag, full) => { const name = flag.split('=')[0]; return name.length >= 4 && full.startsWith(name); };
const isFolder = (path) => { try { return statSync(path).isDirectory(); } catch { return false; } };

/** The first file with a secret's name under `roots` (links are not followed), `true` when there is too much to look at, or null. */
function secretUnder(roots, { deep, hidden }) {
  let looked = 0;
  const queue = [...roots];
  while (queue.length) {
    const folder = queue.shift();
    let entries = [];
    try { entries = readdirSync(folder, { withFileTypes: true }); } catch { continue; }
    looked += entries.length;
    if (looked > SWEEP_LIMIT) return true;
    for (const entry of entries) {
      if (!hidden && entry.name.startsWith('.')) continue;
      if (entry.isDirectory()) { if (deep && !SKIPPED.has(entry.name)) queue.push(join(folder, entry.name)); continue; }
      if (holdsSecret(`/${entry.name}`)) return join(folder, entry.name);
    }
  }
  return null;
}

/** What a wildcard names in `dir`, by full path (at most a few thousand are looked at; `null` when there are more). */
function wildcardMatches(dir, part) {
  let bases = [dir];
  let looked = 0;
  for (const piece of part.split(/[\\/]/).filter((p) => p && p !== '.')) {
    if (!/[*?[]/.test(piece)) { bases = bases.map((base) => join(base, piece)); continue; }
    let pattern;
    try { pattern = new RegExp(`^${piece.replace(/\[[^\]]*\]|[*?[]|[.+^$(){}|\\\]]/g, (at) => (at === '*' ? '.*' : at === '?' || at.length > 1 ? '.' : `\\${at}`))}$`, 'i'); } catch { return null; }
    const found = [];
    for (const base of bases) {
      let names = [];
      try { names = readdirSync(base); } catch { /* not a folder */ }
      looked += names.length;
      if (looked > 5000) return null;
      for (const name of names) if (pattern.test(name)) found.push(join(base, name));
    }
    bases = found;
  }
  return bases;
}

/**
 * Why a command that prints file contents is asked although no word of it names a secret: it goes through a
 * folder (`grep -r`, `rg`, `findstr /s`, `diff` of folders, a listing piped into a reader) or takes a wildcard,
 * and a file with a secret's name is in its way. By name only, like `secretFile`. Where the command can be read
 * two ways, the wider one counts: the folder it runs in is looked at too.
 */
function sweepRefusal(name, args, dirs, { platform, piped }) {
  if (!PRINTS.has(name)) return null;
  const flags = flagsOf(args);
  if (name === 'git') {
    // The two uses of git that read files as they are on the disk, tracked or not.
    const use = args.find((word) => !word.startsWith('-'));
    if (!(use === 'grep' || (use === 'diff' && flags.some((flag) => cut(flag, '--no-index'))))) return null;
  }
  const switches = platform === 'win32' ? args.filter((word) => /^\/[a-z]{1,2}$/i.test(word)).map((word) => word.toLowerCase()) : [];
  const through = (word) => flags.some((flag) => cut(flag, `--${word}`));
  let deep = name === 'rg' || name === 'git'
    || (name === 'grep' && (flags.some((flag) => /^-[A-Za-z0-9]*[rRd]/.test(flag)) || through('recursive') || through('dereference-recursive') || through('directories')))
    || (name === 'findstr' && switches.includes('/s'))
    || Boolean(piped?.deep);
  // ripgrep leaves hidden files alone unless told otherwise, or handed a pattern of names; every other reader takes what it is given.
  const hidden = name !== 'rg' || flags.some((flag) => /^(?:--hidden|--no-ignore|--glob|--iglob|-[A-Za-z]*[.ug])/.test(flag));
  // The words that can be places: not the options, not the values of options, not what a search looks for.
  const takes = TAKES_VALUE[name] ?? null;
  const words = args.filter((word, at) => !word.startsWith('-') && !switches.includes(word.toLowerCase()) && !(takes && at > 0 && takes.test(args[at - 1])))
    .filter((word, at) => !(name === 'git' && at === 0));
  const given = flags.some((flag) => /^(?:-[A-Za-z]*[ef]|--regexp|--file|-pattern)/i.test(flag));
  const named = SEARCHES.has(name) && !given ? words.slice(1) : words;
  const roots = [];
  const tell = (found) => (found === true ? 'a search through more files than Cairn can check for passwords and keys'
    : `a search that would read \`${basename(found)}\`, which may hold a password or a key`);
  for (const dir of dirs) {
    let placed = false;
    for (const word of named) {
      if (/[*?[]/.test(word)) {
        const matches = wildcardMatches(dir, word);
        if (matches === null) return tell(true);
        const secret = matches.find((match) => holdsSecret(match));
        if (secret) return tell(secret);
        if (matches.length) placed = true;
        if (deep) roots.push(...matches);
        continue;
      }
      const path = resolve(dir, word);
      if (!existsSync(path)) continue;
      placed = true;
      // diff of two folders reads every file of both, with or without -r.
      if (name === 'diff' && isFolder(path)) deep = true;
      if (deep || name === 'diff') roots.push(path);
    }
    // A listing before the pipe: what it went through. Else, no place that exists was named: the folder the command runs in.
    if (piped) roots.push(...(piped.roots.map((word) => resolve(dir, word)).filter(isFolder).length ? piped.roots.map((word) => resolve(dir, word)).filter(isFolder) : [dir]));
    else if (deep && !placed) roots.push(dir);
  }
  if (!roots.length) return null;
  const found = secretUnder([...new Set(roots)], { deep, hidden });
  return found ? tell(found) : null;
}

const ENV_WORD = /^(?:CI=(?:1|true)|NODE_ENV=test|(?:FORCE_COLOR|NO_COLOR)=[01])$/;

/**
 * Every part of a word that a program could read as a path: the word, what follows `=` (or `:` in an option, as
 * PowerShell writes `-Path:C:\x`), what is stuck to a short option (`-f/etc/x`), each item of a comma list, and on
 * Windows each piece between spaces, since cmd does not honour single quotes.
 */
function pathParts(word, platform) {
  const parts = [];
  if (word.startsWith('-')) {
    for (const mark of ['=', ':']) { const at = word.indexOf(mark); if (at !== -1) parts.push(word.slice(at + 1)); }
    if (!word.startsWith('--') && /[\\/~]|\.\./.test(word)) parts.push(word.slice(2));
  } else {
    parts.push(word);
    const eq = word.indexOf('=');
    if (eq !== -1) parts.push(word.slice(eq + 1));
  }
  const split = platform === 'win32' ? /[,\s]+/ : /,/;
  return [...new Set(parts.flatMap((part) => [part, ...part.split(split)]))].filter(Boolean);
}

/** Where a word with a wildcard can lead: a link in the folder is reached by `l*k` as well as by its name. */
function wildcardEscapes(dir, part, root, { platform, seams }) {
  const api = pathApi(platform);
  const realRoot = realPathOf(root, seams);
  let bases = [dir];
  let looked = 0;
  for (const piece of part.split(platform === 'win32' ? /[\\/]/ : '/').filter((p) => p && p !== '.')) {
    if (!/[*?[]/.test(piece)) { bases = bases.map((base) => api.join(base, piece)); continue; }
    let pattern;
    try { pattern = new RegExp(`^${piece.replace(/\[[^\]]*\]|[*?[]|[.+^$(){}|\\\]]/g, (at) => (at === '*' ? '.*' : at === '?' || at.length > 1 ? '.' : `\\${at}`))}$`, 'i'); } catch { return true; }
    const found = [];
    for (const base of bases) {
      let names = [];
      try { names = readdirSync(base); } catch { /* not a folder */ }
      looked += names.length;
      if (looked > 5000) return true;
      for (const name of names) if (pattern.test(name)) found.push(api.join(base, name));
    }
    bases = found;
    if (bases.some((base) => { const real = realPathOf(base, seams); return !real || !realRoot || !isInside(realRoot, real, { platform, allowEqual: true }); })) return true;
  }
  return false;
}

function pathRefusal(word, dirs, root, { platform, seams }) {
  const api = pathApi(platform);
  for (const part of pathParts(word, platform)) {
    if (part.startsWith('~')) return 'a path in your home folder';
    // On Windows, Git Bash writes C:\ as /c/: not comparable, so asked.
    const drive = platform === 'win32' && /^[A-Za-z]:[\\/]/.test(part);
    if (!drive && /^[A-Za-z][\w+.-]*:(?:[\\/]|$)/.test(part)) return 'an address or another drive';
    if (/^(?:env|hklm|hkcu|cert|alias|function|variable):/i.test(part)) return 'an address or another drive';
    if (platform === 'win32' && (/^[\\/]/.test(part) || part.startsWith('\\\\'))) {
      if (/^\/[a-z]{1,2}$/i.test(part)) continue; // a cmd switch: dir /b
      return 'a path outside the session folder';
    }
    for (const dir of dirs) {
      const full = api.resolve(dir, part);
      if (!isInside(root, full, { platform, allowEqual: true })) return 'a path outside the session folder';
      const real = realPathOf(full, seams);
      const realRoot = realPathOf(root, seams);
      if (real && realRoot && !isInside(realRoot, real, { platform, allowEqual: true })) return 'a link that leads outside the session folder';
      if (/[*?[]/.test(part) && wildcardEscapes(dir, part, root, { platform, seams })) return 'a link that leads outside the session folder';
    }
  }
  return null;
}

/**
 * Why a command is not known as ordinary work, or null when it is.
 * `start`: the folder the tool runs it in, when it says so. Seams: platform, realpath, exists.
 */
export function commandRefusal(cwd, text, { platform = process.platform, realpath, exists = existsSync, start = null } = {}) {
  const parsed = splitCommand(text, { platform });
  if (!parsed.ok) return parsed.why;
  const api = pathApi(platform);
  const seams = { platform, ...(realpath ? { realpath } : {}), ...(exists === existsSync ? {} : { exists }) };
  const context = { platform, seams };
  let dirs = [cwd];
  if (start) {
    const why = pathRefusal(start, [cwd], cwd, context);
    if (why) return why;
    dirs = [api.resolve(cwd, start)];
  }
  // A listing earlier on the line (`gci -r | select-string x`, `find . | grep x`): what it went through may be read next.
  let piped = null;
  for (const words of parsed.commands) {
    let rest = words;
    while (rest.length && ENV_WORD.test(rest[0])) rest = rest.slice(1);
    if (!rest.length) return 'a command Cairn does not know';
    const [program, ...args] = rest;
    // A program is named, never pointed at: `./tool` could be anything. The build wrappers are the exception.
    const wrapper = /^\.[\\/](gradlew|mvnw)(?:\.bat|\.cmd)?$/.exec(program);
    if (!wrapper && !/^[A-Za-z][\w-]*(?:\.exe|\.cmd)?$/.test(program)) return 'a program or script Cairn does not know';
    const name = wrapper ? wrapper[1] : program.replace(/\.(?:exe|cmd)$/i, '').toLowerCase();
    for (const word of args) { const why = pathRefusal(word, dirs, cwd, context); if (why) return why; }
    if (args.some((word) => pathParts(word, platform).some(secretFile))) return 'a file that may hold a password or a key';
    if (name === 'cd' || name === 'set-location') {
      if (args.length !== 1 || args[0].startsWith('-')) return 'a change of folder Cairn cannot follow';
      // The change may fail and the next command still run: every later path must be fine from both folders.
      dirs = [...new Set([...dirs, ...dirs.map((dir) => api.resolve(dir, args[0]))])];
      if (dirs.length > 8) return 'too many changes of folder';
      continue;
    }
    if (name === 'mkdir' || name === 'touch') {
      const targets = args.filter((word) => word !== '-p');
      if (!targets.length || targets.some((word) => word.startsWith('-') || /[*?[\]]/.test(word))) return 'a command Cairn does not know';
      for (const dir of dirs) for (const target of targets) { const why = editRefusal(cwd, api.resolve(dir, target), { platform, ...(realpath ? { realpath } : {}), ...(exists === existsSync ? {} : { exists }) }); if (why) return why; }
      continue;
    }
    if (name === 'npx') {
      const tool = args[0] === '--no-install' ? args[1] : args[0];
      if (!RUNNERS.has(tool) || !dirs.every((dir) => exists(api.join(dir, 'node_modules', '.bin', tool)))) return 'a tool that is not installed in this project';
      if (!runnerOk(args)) return `this use of \`${tool}\` is asked`;
      continue;
    }
    if (!Object.hasOwn(PROGRAMS, name)) return `\`${name}\` is not one of the commands Cairn lets through`;
    if (!PROGRAMS[name](args)) return `this use of \`${name}\` is asked`;
    const swept = sweepRefusal(name, args, dirs, { platform, piped: platform === 'win32' && PRINTS.has(name) ? piped : null });
    if (swept) return swept;
    if (LISTS.has(name)) piped = { deep: name === 'find' || flagsOf(args).some((flag) => /^-(?:r|rec\w*|s|depth)$/i.test(flag) || /^-[A-Za-z]*R/.test(flag)) || args.some((word) => /^\/s$/i.test(word)), roots: args.filter((word) => !word.startsWith('-') && !/^\/[a-z]{1,2}$/i.test(word) && !/[*?[]/.test(word)) };
  }
  return null;
}

const RUNS_CODE = new Set(['npm', 'pnpm', 'yarn', 'bun', 'npx', 'node', 'pytest', 'python', 'python3', 'py', 'mypy', 'cargo', 'go', 'dotnet', 'mvn', 'mvnw', 'gradle', 'gradlew', 'make']);
const WRITES = /^(?:touch|mkdir|black|git (?:add|commit|switch|checkout)|(?:ruff|dotnet|make|npm|pnpm|yarn|bun) (?:run |run-script )?(?:format|fmt)\S*|(?:cargo|go) fmt|npx (?:--no-install )?prettier)(?: |$)/;

/**
 * What a command that is ordinary work (commandRefusal gave null) still does: `writes`, it changes files; `code`,
 * it runs the project's own code, which can do anything and which the agent may have written a moment ago.
 */
export function ordinaryEffects(text, { platform = process.platform } = {}) {
  const parsed = splitCommand(text, { platform });
  const effects = { writes: false, code: false };
  for (const words of parsed.ok ? parsed.commands : []) {
    let rest = words;
    while (rest.length && ENV_WORD.test(rest[0])) rest = rest.slice(1);
    const name = String(rest[0] ?? '').replace(/^\.[\\/]/, '').replace(/\.(?:exe|cmd|bat)$/i, '').toLowerCase();
    const line = [name, ...rest.slice(1)].join(' ');
    if (WRITES.test(line) || rest.some((word) => /^--(?:fix|write)/.test(word))) effects.writes = true;
    if (RUNS_CODE.has(name) && !/^(?:\S+ (?:-v|--version)|node (?:-c|--check)|(?:cargo|go) fmt)(?: |$)/.test(line)) effects.code = true;
  }
  return effects;
}
