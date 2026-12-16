import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// The automatic checks of docs/SECURITY-STANDARDS.md. Each test is named after the rule it enforces.
// Static scans over the tracked source files: pure Node, no network, a few hundred milliseconds.
//
// Exceptions live in one place, test/fixtures/security-allowlist.json: { "SEC-nn": [{ file, match, reason }] }.
// An entry covers a finding when `file` is the finding's file and the line contains `match`. Every entry needs
// a reason, and an entry that no longer matches anything fails its rule's test, so the list only shrinks.
//
// The MCP tools contract is compared with test/fixtures/mcp-tools.snapshot.json. After a deliberate change
// to a tool's name, description, schema or annotations: UPDATE_SNAPSHOTS=1 node --test test/security-standards.test.mjs

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');
const ALLOWLIST_PATH = 'test/fixtures/security-allowlist.json';
const SNAPSHOT_PATH = 'test/fixtures/mcp-tools.snapshot.json';
const allowlist = JSON.parse(read(ALLOWLIST_PATH));

/** Tracked files (git ls-files), or a walk of the tree when this is not a git checkout. */
function trackedFiles() {
  try {
    const env = { ...process.env };
    for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[name];
    return execFileSync('git', ['ls-files', '-z'], { cwd: root, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
      .split('\0').filter(Boolean).filter((path) => existsSync(join(root, path)));
  } catch {
    const out = [];
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        if (['.git', 'node_modules', 'target', 'dist'].includes(name)) continue;
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else out.push(relative(root, full).replaceAll('\\', '/'));
      }
    };
    walk(root);
    return out;
  }
}

const FILES = trackedFiles();
// Vendored libraries, built output and test fixtures are not Cairn's source.
const SKIPPED = /^(hub\/ui\/vendor\/|docs-site\/dist\/|docs-site\/node_modules\/|test\/fixtures\/|.*\/fixtures\/)/;
const CODE = /\.(mjs|cjs|js|ts|tsx|jsx)$/;
// Shipped and tooling code: everything but tests.
const SOURCE = FILES.filter((path) => CODE.test(path) && !SKIPPED.test(path) && !path.startsWith('test/'));
const under = (...prefixes) => SOURCE.filter((path) => prefixes.some((prefix) => path.startsWith(prefix)));

const textOf = new Map();
const text = (path) => {
  if (!textOf.has(path)) textOf.set(path, read(path).replace(/\r\n/g, '\n'));
  return textOf.get(path);
};
/** Line-comment and block-comment text are blanked (kept as spaces, so offsets and line numbers hold). */
const codeOf = new Map();
const code = (path) => {
  if (!codeOf.has(path)) {
    codeOf.set(path, text(path)
      .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
      .replace(/(^|[^:\\'"`])\/\/[^\n]*/g, (line, before) => before + ' '.repeat(line.length - before.length)));
  }
  return codeOf.get(path);
};
const lineAt = (body, index) => body.slice(0, index).split('\n').length;
const lineText = (path, line) => text(path).split('\n')[line - 1] ?? '';

/** Every match of `pattern` (global) in the code of each file, as findings { file, line, text, index }. */
function scan(files, pattern, { keep = () => true } = {}) {
  const findings = [];
  for (const file of files) {
    const body = code(file);
    for (const match of body.matchAll(pattern)) {
      const line = lineAt(body, match.index);
      const finding = { file, line, text: lineText(file, line).trim(), index: match.index, match };
      if (keep(finding, body)) findings.push(finding);
    }
  }
  return findings;
}

/** Fails on a finding no allowlist entry covers, and on an entry that covers nothing. */
function enforce(rule, findings) {
  const entries = allowlist[rule] ?? [];
  for (const entry of entries) {
    assert.ok(typeof entry.reason === 'string' && entry.reason.length >= 20, `${ALLOWLIST_PATH} ${rule}: every entry needs a reason (${entry.file})`);
  }
  const used = new Set();
  const left = findings.filter((finding) => {
    const index = entries.findIndex((entry) => entry.file === finding.file && finding.text.includes(entry.match));
    if (index === -1) return true;
    used.add(index);
    return false;
  });
  assert.deepEqual(left.map(({ file, line, text: shown }) => `${file}:${line}: ${shown.slice(0, 160)}`), [],
    `${rule}: see docs/SECURITY-STANDARDS.md. Fix the code, or add a reviewed entry with a reason to ${ALLOWLIST_PATH}`);
  const stale = entries.filter((_, index) => !used.has(index)).map(({ file, match }) => `${file} (${match})`);
  assert.deepEqual(stale, [], `${rule}: these ${ALLOWLIST_PATH} entries match nothing any more; remove them`);
}

const CHILD_PROCESS = /from ['"](?:node:)?child_process['"]|require\(['"](?:node:)?child_process['"]\)/;

// ---------------------------------------------------------------------------------------------------------
// Processes

test('SEC-01 no shell: child processes never run through a shell, except reviewed cases with safe arguments', async () => {
  const findings = scan(SOURCE, /\bshell\s*:(?!\s*false\b)\s*[^,}\n]+/g, {
    keep: ({ file, match }) => /^\s*shell\s*:\s*true\b/.test(match[0]) || CHILD_PROCESS.test(text(file)),
  });
  enforce('SEC-01', findings);

  // The reviewed cases, checked: what reaches the shell is constant or plain characters.
  const { ENGINES } = await import('../core/engines/registry.mjs');
  for (const engine of ENGINES) {
    for (const platform of ['win32', 'darwin', 'linux']) {
      let probes = [];
      try { probes = engine.detect?.probes?.({ platform, env: {} }) ?? []; } catch { probes = []; }
      for (const probe of probes.filter((item) => item.shim)) {
        for (const part of [probe.command, ...probe.args]) assert.match(part, /^[@A-Za-z0-9/._-]+$/, `${engine.id}: shim probe ${part}`);
      }
    }
  }
  const { liveCommand } = await import('../core/verify/live.mjs');
  assert.throws(() => liveCommand('haiku & calc'), /characters/);
  assert.throws(() => liveCommand('"%PATH%"'), /characters/);
  for (const arg of liveCommand('claude-haiku-4-5').args) assert.match(arg, /^[A-Za-z0-9 _.,:*\-[\]/]*$/, `live check argument ${arg}`);
  const release = code('scripts/release.mjs');
  for (const call of release.matchAll(/\brun\(([^)]*)\)/g)) {
    if (/^command, args$/.test(call[1].trim())) continue;
    assert.match(call[1], /^npm, \[(?:'[a-z:-]+'(?:, )?)+\]$/, `scripts/release.mjs: run(${call[1]}) takes constant npm arguments only`);
  }
});

test('SEC-02 no exec or execSync: commands are a program and an argument array', () => {
  const imports = scan(SOURCE, /import\s*\{([^}]*)\}\s*from\s*['"](?:node:)?child_process['"]/g, {
    keep: ({ match }) => match[1].split(',').some((name) => /^(exec|execSync)$/.test(name.trim().split(/\s+as\s+/)[0])),
  });
  const members = scan(SOURCE, /\b(?:child_process|childProcess|cp)\.(?:exec|execSync)\s*\(/g);
  const required = scan(SOURCE, /require\(['"](?:node:)?child_process['"]\)\.(?:exec|execSync)\b/g);
  enforce('SEC-02', [...imports, ...members, ...required]);
});

test('SEC-03 no code from strings: no eval, new Function or vm compilation', () => {
  const findings = scan(SOURCE, /(?<![\w$.])eval\s*\(|\bnew\s+Function\s*\(|\bvm\.(?:runIn\w+|compileFunction|Script)\b|\bsetTimeout\(\s*['"`]|\bsetInterval\(\s*['"`]/g);
  enforce('SEC-03', findings);
});

test('SEC-06 child environments: processes the hub and Workspace start get childEnv(), never process.env as is', () => {
  const files = under('core/hub/', 'core/workspace/', 'core/service/');
  const findings = scan(files, /\benv\s*:\s*(?:process\.env\b|\{\s*\.\.\.process\.env\b)/g);
  enforce('SEC-06', findings);
});

// ---------------------------------------------------------------------------------------------------------
// Git

test('SEC-07 one git runner: git is started only by core/security/git.mjs', () => {
  const runner = 'core/security/git.mjs';
  const files = SOURCE.filter((path) => path !== runner && !path.startsWith('scripts/'));
  const findings = scan(files, /\b(?:execFileSync|execFile|spawnSync|spawn|spawnProcess)\(\s*['"]git(?:\.exe)?['"]/g);
  enforce('SEC-07', findings);
});

// ---------------------------------------------------------------------------------------------------------
// Files and paths

test('SEC-11 temporary folders: mkdtemp, never a predictable name in the shared temp folder', () => {
  const findings = scan(SOURCE, /\btmpdir\(\)/g, {
    // A name built in the shared temp folder (join(tmpdir(), ...) outside mkdtemp), or that folder used as a
    // working folder, where another local user can plant files first.
    keep: ({ text: line }) => (/join\(\s*tmpdir\(\)/.test(line) && !/mkdtemp(?:Sync)?\(\s*join\(\s*tmpdir\(\),\s*['"`][\w.-]+['"`]\s*\)\s*\)/.test(line))
      || /cwd\s*:\s*tmpdir\(\)|\bgit\(\s*tmpdir\(\)/.test(line),
  });
  enforce('SEC-11', findings);
});

// ---------------------------------------------------------------------------------------------------------
// Network

test('SEC-13 loopback only: every server listens on 127.0.0.1', async () => {
  const { HUB_HOST } = await import('../core/hub/server.mjs');
  assert.equal(HUB_HOST, '127.0.0.1');
  const findings = scan(SOURCE, /\b([\w$]+)\.listen\(/g, {
    keep: ({ match, index }, body) => {
      if (['event', 'bridge', 'hub', 'tauri'].includes(match[1])) return false; // app events and the hub's own wrapper
      const call = body.slice(index, index + 200);
      return !/'127\.0\.0\.1'|HUB_HOST/.test(call);
    },
  });
  enforce('SEC-13', findings);
});

test('SEC-15 outbound requests refuse redirects, and plain http goes to loopback only', () => {
  const files = under('core/', 'cli/', 'adapters/', 'brain-adapters/', 'packs/');
  const fetches = scan(files, /(?<![\w$.])(?:fetch|fetchImpl)\(/g, {
    keep: ({ index }, body) => !/redirect\s*:\s*['"]error['"]/.test(body.slice(index, index + 400)),
  });
  const LOOPBACK = /^(?:127\.0\.0\.1|localhost|\[::1\]|\$\{HUB_HOST\})(?:[:/'"`]|$)/;
  const PARSE_BASES = /^(?:x|docs\.local|www\.w3\.org|www\.apple\.com)(?:[/'"`]|$)/; // URL parsing bases and XML namespaces, never fetched
  const plain = scan(under('core/', 'cli/', 'adapters/', 'brain-adapters/', 'packs/', 'hub/', 'desktop/ui/'), /['"`]http:\/\/([^\s'"`]*)/g, {
    keep: ({ match }) => !LOOPBACK.test(match[1]) && !PARSE_BASES.test(match[1]),
  });
  enforce('SEC-15', [...fetches, ...plain]);
});

test('SEC-16 TLS is always verified', () => {
  const findings = scan(SOURCE, /rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED|checkServerIdentity\s*:\s*\(\)\s*=>/g);
  enforce('SEC-16', findings);
});

test('SEC-18 one random source for secrets: tokens, nonces and ids come from node:crypto', () => {
  const findings = scan(SOURCE, /Math\.random\(\)/g, {
    keep: ({ index }, body) => /token|secret|nonce|key|password|salt|session|csrf/i.test(body.slice(Math.max(0, index - 200), index + 120)),
  });
  enforce('SEC-18', findings);
});

// ---------------------------------------------------------------------------------------------------------
// Data

test('SEC-19 labels: privacy and classification of a note are read through core/brain/labels.mjs', () => {
  const files = under('core/', 'cli/', 'brain-adapters/').filter((path) => path !== 'core/brain/labels.mjs');
  const findings = scan(files, /\b(?:props|properties|frontmatter|fm|meta|note\.props|note\.properties)\??\.(?:privacy|classification)\s*[!=]==?/g);
  enforce('SEC-19', findings);
});

test('SEC-22 safe keys: every JSON merge in the hub and config refuses __proto__, constructor and prototype', () => {
  const findings = [];
  for (const file of under('core/hub/', 'core/config/', 'core/workspace/', 'core/service/')) {
    const body = code(file);
    if (!/\bfunction\s+merge\w*\s*\(/.test(body)) continue;
    if (/\b(?:assertSafeKeys|unsafeKey|ownValue|UNSAFE_KEYS)\b|Object\.hasOwn\(|Object\.create\(null\)/.test(body)) continue;
    const at = body.search(/\bfunction\s+merge\w*\s*\(/);
    findings.push({ file, line: lineAt(body, at), text: lineText(file, lineAt(body, at)).trim() });
  }
  enforce('SEC-22', findings);
});

// The "Rules File Backdoor" class: characters a reviewer cannot see in files that agents read as instructions.
const HIDDEN = /[​-‏‪-‮⁠-⁤⁦-⁩﻿\u{E0000}-\u{E007F}]/u;
const HIDDEN_ALL = new RegExp(HIDDEN.source, 'gu');
const TEXT = /\.(md|mdx|txt|json|jsonc|ya?ml|toml|mjs|js|cjs|css|html|svg|prompt|instructions)$/i;

test('SEC-24 no hidden Unicode in shipped instructions, templates, packs, adapters and the UI', async () => {
  const shipped = FILES.filter((path) => TEXT.test(path) && !SKIPPED.test(path)
    && /^(packs\/|adapters\/|brain-adapters\/|brain-templates\/|vault-template\/|hub\/ui\/|desktop\/ui\/|core\/mcp\/|core\/schema\/|AGENTS\.md$|CLAUDE\.md$)/.test(path));
  assert.ok(shipped.length > 50, 'the scan sees the shipped files');
  const findings = [];
  for (const file of shipped) {
    const body = read(file);
    for (const match of body.matchAll(HIDDEN_ALL)) {
      if (match[0] === '﻿' && match.index === 0) continue; // a byte order mark at the start is fine
      const line = lineAt(body, match.index);
      findings.push({ file, line, text: `U+${match[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0')} at line ${line}` });
    }
  }
  enforce('SEC-24', findings);
  const { brainTools } = await import('../core/mcp/tools.mjs');
  assert.doesNotMatch(JSON.stringify(brainTools), HIDDEN, 'MCP tool descriptions and schemas');
});

/** The MCP tools contract as an agent sees it in tools/list, in a stable order. */
function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys(value[key])]));
}

test('SEC-25 MCP tools contract: names, descriptions, schemas and annotations match the reviewed snapshot', async () => {
  const { brainTools } = await import('../core/mcp/tools.mjs');
  const tools = brainTools.map(({ name, description, inputSchema, annotations }) => sortKeys({ name, description, inputSchema, annotations }));
  const sha256 = createHash('sha256').update(JSON.stringify(tools)).digest('hex');
  const snapshot = { note: 'Reviewed MCP tools/list of cairn mcp. Update: UPDATE_SNAPSHOTS=1 node --test test/security-standards.test.mjs', sha256, tools };
  const path = join(root, SNAPSHOT_PATH);
  if (process.env.UPDATE_SNAPSHOTS === '1') writeFileSync(path, `${JSON.stringify(snapshot, null, 2)}\n`);
  const committed = JSON.parse(readFileSync(path, 'utf8'));
  assert.deepEqual(committed.tools, tools, `MCP tools changed: review the diff, then UPDATE_SNAPSHOTS=1 node --test test/security-standards.test.mjs`);
  assert.equal(committed.sha256, sha256);
});

test('SEC-26 MCP input schemas are closed: additionalProperties false, bounded strings and arrays', async () => {
  const { brainTools } = await import('../core/mcp/tools.mjs');
  const open = [];
  const walk = (tool, schema, where) => {
    if (!schema || typeof schema !== 'object') return;
    // Closed, or a bounded map (`where` filters: typed values, at most maxProperties keys).
    const boundedMap = typeof schema.additionalProperties === 'object' && Number.isInteger(schema.maxProperties);
    if (schema.type === 'object' && schema.additionalProperties !== false && !boundedMap) {
      open.push({ file: 'core/mcp/tools.mjs', line: '-', text: `${tool} ${where}: additionalProperties` });
    }
    if (boundedMap) walk(tool, schema.additionalProperties, `${where}{}`);
    for (const [key, child] of Object.entries(schema.properties ?? {})) walk(tool, child, `${where}.${key}`);
    for (const child of [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])]) walk(tool, child, where);
    if (schema.items) walk(tool, schema.items, `${where}[]`);
  };
  for (const tool of brainTools) {
    assert.equal(tool.inputSchema?.type, 'object', tool.name);
    walk(tool.name, tool.inputSchema, 'input');
    assert.equal(typeof tool.annotations?.readOnlyHint, 'boolean', `${tool.name}: readOnlyHint`);
    if (!tool.annotations.readOnlyHint) assert.equal(typeof tool.annotations.destructiveHint, 'boolean', `${tool.name}: destructiveHint`);
  }
  enforce('SEC-26', open);
});

// ---------------------------------------------------------------------------------------------------------
// UI

test('SEC-27 no markup from strings in the hub and app pages', () => {
  const files = SOURCE.filter((path) => /^(hub\/ui\/|desktop\/ui\/)/.test(path));
  assert.ok(files.length > 20, 'the scan sees the UI sources');
  const findings = scan(files, /\b(?:innerHTML|outerHTML|insertAdjacentHTML|dangerouslySetInnerHTML|srcdoc)\b|document\.write(?:ln)?\s*\(|\.createContextualFragment\(/g);
  enforce('SEC-27', findings);
});

test('SEC-28 links in rendered notes keep only https, http and mailto targets', async () => {
  const { parseInline } = await import('../hub/ui/lib/model-brain.mjs');
  for (const href of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd', ' javascript:x']) {
    const links = parseInline(`[x](${href})`).filter((token) => token.t === 'link');
    assert.deepEqual(links, [], href);
  }
  assert.equal(parseInline('[x](https://example.org)').filter((token) => token.t === 'link').length, 1);
});

// ---------------------------------------------------------------------------------------------------------
// Packs and adapters

test('SEC-31 absolute launchers: no hook or MCP entry starts a bare `cairn`', () => {
  const files = FILES.filter((path) => /^(adapters|packs)\//.test(path) && (CODE.test(path) || /\.json$/.test(path)) && !SKIPPED.test(path));
  const findings = [];
  for (const file of files) {
    const body = CODE.test(file) ? code(file) : text(file);
    for (const match of body.matchAll(/"command"\s*:\s*"cairn"|\bcommand\s*:\s*'cairn'|\bBARE_LAUNCHER\b|['"]cairn (?:hook|mcp)\b/g)) {
      const line = lineAt(body, match.index);
      findings.push({ file, line, text: lineText(file, line).trim() });
    }
  }
  enforce('SEC-31', findings);
});

// ---------------------------------------------------------------------------------------------------------
// Desktop app

test('SEC-33 desktop: strict CSP, no dangerous switch, local-only capabilities with no shell, fs or http', () => {
  const tauri = 'desktop/src-tauri';
  const conf = JSON.parse(read(`${tauri}/tauri.conf.json`));
  const csp = conf.app?.security?.csp ?? '';
  assert.match(csp, /(?:^|;\s*)script-src 'self'(?:;|$)/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|\*/);
  const dangerous = [];
  const walk = (value, where) => {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (/^dangerous/i.test(key) && child !== false) dangerous.push(`${where}.${key}`);
      walk(child, `${where}.${key}`);
    }
  };
  walk(conf, 'tauri.conf.json');
  assert.deepEqual(dangerous, []);
  const capabilities = readdirSync(join(root, tauri, 'capabilities')).filter((name) => name.endsWith('.json'));
  assert.ok(capabilities.length > 0);
  for (const name of capabilities) {
    const capability = JSON.parse(read(`${tauri}/capabilities/${name}`));
    assert.equal(capability.remote, undefined, `${name}: no remote origin may call the app`);
    assert.ok(Array.isArray(capability.windows) && capability.windows.length > 0, `${name}: named windows`);
    assert.ok(capability.windows.every((window) => !/[*?]/.test(window)), `${name}: no wildcard window`);
    for (const permission of capability.permissions ?? []) {
      const id = typeof permission === 'string' ? permission : permission.identifier;
      assert.doesNotMatch(id, /^(?:shell|fs|http|process|opener|dialog):|\*/, `${name}: ${id}`);
    }
  }
  // withGlobalTauri puts the IPC bridge on every page; that is fine only while no capability reaches a remote page.
  if (conf.app?.withGlobalTauri) assert.ok(capabilities.every((name) => JSON.parse(read(`${tauri}/capabilities/${name}`)).remote === undefined));
  assert.doesNotMatch(read(`${tauri}/Cargo.toml`), /tauri-plugin-(?:shell|fs|http)\b/);
});

test('SEC-34 desktop: developer switches are compiled out of release builds or need an admin-only marker', () => {
  const cairn = read('desktop/src-tauri/src/cairn.rs').replace(/\r\n/g, '\n');
  // CAIRN_REPO / CAIRN_NODE (run another Cairn) are read only by the debug-build developer_clone().
  assert.match(cairn, /#\[cfg\(debug_assertions\)\]\nfn developer_clone\(\)/);
  assert.match(cairn, /#\[cfg\(not\(debug_assertions\)\)\]\nfn developer_clone\(\)[^{]*\{\s*Ok\(None\)\s*\}/);
  assert.equal(cairn.split('"CAIRN_REPO"').length - 1, 1, 'CAIRN_REPO is read in one place');
  // The DevTools port needs CAIRN_WEBVIEW_DEBUG_PORT and the HKLM marker only an administrator can write.
  const main = read('desktop/src-tauri/src/main.rs').replace(/\r\n/g, '\n');
  assert.equal(main.split('"CAIRN_WEBVIEW_DEBUG_PORT"').length - 1, 1);
  assert.match(main, /fn webview_debug_port\(\)[\s\S]{0,300}machine_allows_webview_debug\(\)\.then_some\(port\)/);
  assert.match(main, /HKEY_LOCAL_MACHINE[\s\S]{0,200}CiWebviewDebug/);
  assert.match(main, /#\[cfg\(not\(windows\)\)\]\nfn machine_allows_webview_debug\(\) -> bool \{\s*false\s*\}/);
  // SmartScreen is turned off only together with that port.
  assert.equal(main.split('msSmartScreenProtection').length - 1, 1);
  assert.match(main, /if let Some\(port\) = webview_debug_port\(\) \{[^}]*msSmartScreenProtection/);
});

// ---------------------------------------------------------------------------------------------------------
// CI and supply chain

test('SEC-38 zero runtime dependencies, no install scripts, and lockfiles for build tools', () => {
  const pkg = JSON.parse(read('package.json'));
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies', 'bundledDependencies']) {
    assert.equal(pkg[field], undefined, `package.json: no ${field}`);
  }
  for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) assert.equal(pkg.scripts?.[hook], undefined, `package.json: no ${hook} script`);
  // Runtime code imports only Node built-ins and its own files.
  const runtime = under('core/', 'cli/', 'adapters/', 'brain-adapters/', 'hub/');
  const bare = scan(runtime, /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\(\s*)['"]([^'"]+)['"]/g, {
    keep: ({ match }) => !/^(?:node:|\.{1,2}\/|\/)/.test(match[1]),
  });
  enforce('SEC-38', bare);
  for (const lock of ['desktop/src-tauri/Cargo.lock', 'docs-site/package-lock.json']) assert.ok(FILES.includes(lock), `${lock} is committed`);
});

test('SEC-40 CI runs the security gate as its own step', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.match(pkg.scripts.security, /cairn\.mjs security scan --path \./);
  assert.match(pkg.scripts.security, /test\/security-standards\.test\.mjs/);
  const ci = read('.github/workflows/ci.yml').replace(/\r\n/g, '\n');
  assert.match(ci, /- name: Security gate[^\n]*\n\s+run: npm run security\n/);
});
