// Every documented `--json` output carries a `schema` id (docs/STABILITY.md, "--json outputs"):
// run each one in a fresh Cairn home and check that stdout is one JSON object with a `schema` string.
// The usage lines of `cairn --help` that take --json are the list: a new one must be added here.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const ROOT = fileURLToPath(new URL('..', import.meta.url));

// Usage key (the words after `cairn` up to the first option) to the arguments the test runs.
// `{home}` is the fresh home; `{tmp}` a scratch folder next to it.
const RUNS = {
  'setup': ['setup', '--dry-run', '--yes', '--json'],
  'doctor': ['doctor', '--json'],
  'doctor --report': ['doctor', '--report', '--out', '{tmp}/report.json', '--json'],
  'doctor --fix': ['doctor', '--fix', '--json'],
  'brief': ['brief', '--json'],
  'changelog': ['changelog', '--json'],
  'changelog --mark-seen': ['changelog', '--mark-seen', '--json'],
  'security scan': ['security', 'scan', '--path', 'cli/bin', '--json'],
  'lint': ['lint', '--json'],
  'budget': ['budget', '--json'],
  'check': ['check', '--json'],
  'eval replay': ['eval', 'replay', '--no-write', '--sessions', '{tmp}', '--json'],
  'audit': ['audit', '--no-collect', '--json'],
  'propose': ['propose', 'list', '--json'],
  'service': ['service', 'status', '--json'],
  'statusline': ['statusline', '--json'],
  'demo': ['demo', '--dir', '{tmp}/demo', '--json'],
  'showcase': ['showcase', '--out', '{tmp}/showcase', '--json'],
  'install': ['install', '--dry-run', '--json'],
  'verify': ['verify', '--json'],
  'portability': ['portability', '--json'],
  'backup status': ['backup', 'status', '--json'],
  'brand': ['brand', 'list', '--json'],
  'pack': ['pack', 'list', '--json'],
  'pack validate': ['pack', 'validate', 'packs/core', '--json'],
  'pack outdated': ['pack', 'outdated', '--json'],
  'pack search': ['pack', 'search', '--index', 'docs/pack-index.json', '--json'],
  'preset': ['preset', 'list', '--json'],
  'preset apply': ['preset', 'apply', 'core:developer', '--json'],
  'policy': ['policy', '--json'],
  'rollback': ['rollback', '--json'],
  'uninstall': ['uninstall', '--dry-run', '--json'],
  'workspace': ['workspace', 'list', '--json'],
  'new': ['new', 'skill', '--name', 'probe', '--description', 'Use when probing the json output of cairn new.', '--steps', 'one', '--done', 'two', '--check', '--json'],
  'new list': ['new', 'list', '--json'],
  'new guide': ['new', 'guide', '--json'],
  'compat': ['compat', '--json'],
  'guarantees': ['guarantees', '--json'],
  'guarantees journal': ['guarantees', 'journal', '--json'],
  'recipe list': ['recipe', 'list', '--json'],
  'pack migrate': ['pack', 'migrate', 'test/fixtures/packs/example-org', '--json'],
  'logs': ['logs', '--json'],
  'logs summary': ['logs', 'summary', '--json'],
  'logs status': ['logs', 'status', '--json'],
  // A failure with --json still answers JSON: the error envelope has its schema too.
  'error': ['verify', 'no-such-tool', '--json'],
};

// Documented with --json but not run here, each with the reason.
const NOT_RUN = {
  'eval compare': 'needs two result files; same writer as eval replay',
  'eval baseline': 'needs recorded sessions',
  'eval profile': 'prints cairn.eval-profile/1, checked in test/eval-profile.test.mjs',
  'eval check': 'prints cairn.eval-check/1, checked in test/eval-check.test.mjs',
  'eval run': 'spends model credits; its --json plan and result carry schema ids, checked in test/eval-run.test.mjs',
  'pack card': 'its --json carries cairn.pack-card/1, checked in test/pack-card.test.mjs',
  'recipe show': 'an early feature; its --json is checked in test/recipes.test.mjs',
  'recipe run': 'an early feature; its --json carries cairn.recipe-run/1, checked in test/recipes.test.mjs',
  'recipe test': 'an early feature; its --json is checked in test/recipes.test.mjs',
  'pack review': 'an early feature; its --json carries cairn.pack-review/1, checked in test/pack-review.test.mjs',
  'verify --live': 'starts a real agent CLI',
  'portability check': 'starts the real agent CLIs of this computer; its --json carries cairn.portability-check/1, checked in test/portability.test.mjs',
  'backup init': 'needs a git remote',
  'backup run': 'needs a git remote',
  'backup restore': 'needs a git remote',
  'preset revert': 'needs an applied preset (covered by test/preset.test.mjs)',
  'usage': 'owned by the usage commands, which have their own schema tests',
  'brain': 'owned by the brain commands',
  'team': 'team graph has cairn.team-graph/1 (test/team-graph.test.mjs)',
  'workspace proof': 'needs a kept session; its --json carries cairn.proof/1, checked in test/workspace-proof.test.mjs',
};

function usageKeys() {
  const help = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' }).stdout;
  const keys = new Set();
  for (const line of help.split('\n')) {
    for (const usage of line.split(' | cairn ').map((part, index) => (index === 0 ? part : `cairn ${part}`))) {
      const match = /^\s*cairn (.+)$/.exec(usage);
      if (!match || !usage.includes('--json')) continue;
      const words = [];
      for (const word of match[1].split(/\s+/)) {
        if (word.startsWith('[') || word.startsWith('<') || word.startsWith('(')) break;
        words.push(word);
        if (words.length === 2 || word.startsWith('--')) break;
      }
      keys.add(words.join(' '));
    }
  }
  return [...keys];
}

const covered = (key) => Object.hasOwn(RUNS, key) || Object.hasOwn(NOT_RUN, key) || Object.hasOwn(NOT_RUN, key.split(' ')[0]);

test('json schema ids: every usage line with --json is run here or listed with a reason', () => {
  const keys = usageKeys();
  assert.ok(keys.length > 20, `found ${keys.length} usage lines`);
  assert.deepEqual(keys.filter((key) => !covered(key)), [], 'add the new --json command to RUNS (or NOT_RUN with a reason)');
});

test('json schema ids: each --json output in a fresh home is a JSON object with a schema string', { timeout: 300_000 }, () => {
  const home = mkdtempSync(join(tmpdir(), 'cairn-json-schema-'));
  const tmp = mkdtempSync(join(tmpdir(), 'cairn-json-schema-tmp-'));
  try {
    const env = { ...process.env, HOME: home, USERPROFILE: home, CAIRN_HOME: join(home, '.cairn'), CAIRN_NO_UPDATE_CHECK: '1' };
    const failures = [];
    for (const [key, template] of Object.entries(RUNS)) {
      const args = template.map((arg) => arg.replace('{tmp}', tmp));
      const result = spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: 'utf8', env, input: '', timeout: 120_000 });
      let parsed;
      try { parsed = JSON.parse(result.stdout); } catch { failures.push(`${key}: not JSON (${result.stdout.slice(0, 80)} / ${result.stderr.slice(0, 160)})`); continue; }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) failures.push(`${key}: not an object`);
      else if (typeof parsed.schema !== 'string' || !/^cairn\.[a-z0-9.-]+\/\d+$/.test(parsed.schema)) failures.push(`${key}: schema ${JSON.stringify(parsed.schema)}`);
      if (key === 'error' && parsed?.schema !== 'cairn.error/1') failures.push('error: the error envelope is cairn.error/1');
    }
    assert.deepEqual(failures, []);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(tmp, { recursive: true, force: true });
  }
});
