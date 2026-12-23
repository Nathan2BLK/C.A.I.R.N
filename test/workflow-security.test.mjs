import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// Static guards on .github/workflows (no YAML parser: zero dependencies, line-based checks). zizmor and
// CodeQL check the same in CI (security.yml, codeql.yml); these keep a local `npm test` honest too.

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = join(root, '.github', 'workflows');
const workflows = readdirSync(dir).filter((name) => /\.ya?ml$/.test(name))
  .map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8').replace(/\r\n/g, '\n') }));
const job = (text, name) => {
  const start = text.indexOf(`\n  ${name}:\n`);
  assert.notEqual(start, -1, `job ${name}`);
  const next = text.slice(start + 1).search(/\n  [a-z][a-z0-9-]*:\n/);
  return next === -1 ? text.slice(start) : text.slice(start, start + 1 + next);
};

test('workflows: every action is pinned to a full commit SHA with its version', () => {
  for (const { name, text } of workflows) {
    for (const line of text.split('\n').filter((item) => /^\s*(- )?uses:/.test(item))) {
      // A workflow of this repository, at the same commit: nothing to pin.
      if (/uses: \.\/\.github\/workflows\/[\w-]+\.yml$/.test(line)) continue;
      assert.match(line, /uses: [\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d/, `${name}: ${line.trim()}`);
    }
  }
});

test('workflows: no checkout keeps its token, and the default token is read-only', () => {
  for (const { name, text } of workflows) {
    const lines = text.split('\n');
    lines.forEach((line, index) => {
      if (!/uses: actions\/checkout@/.test(line)) return;
      assert.match(lines.slice(index + 1, index + 4).join('\n'), /persist-credentials: false/, `${name}:${index + 1}`);
    });
    assert.match(text, /\npermissions:( \{\}|\n  contents: read)\n/, `${name}: workflow-level permissions`);
  }
});

test('workflows: no expression is spliced into a script (values go through env)', () => {
  for (const { name, text } of workflows) {
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const run = lines[i].match(/^(\s*)(?:- )?run: ?(.*)$/);
      if (!run) continue;
      assert.doesNotMatch(run[2], /\$\{\{/, `${name}:${i + 1}`);
      const indent = run[1].length;
      for (let j = i + 1; j < lines.length && (lines[j].trim() === '' || lines[j].search(/\S/) > indent + 2); j += 1) {
        assert.doesNotMatch(lines[j], /\$\{\{/, `${name}:${j + 1}: ${lines[j].trim()}`);
      }
    }
  }
});

test('desktop workflow: the updater key reaches one step of the tag-only, environment-protected sign job', () => {
  const { text } = workflows.find(({ name }) => name === 'desktop.yml');
  const sign = job(text, 'sign');
  assert.match(sign, /if: >-\n\s+startsWith\(github\.ref, 'refs\/tags\/v'\) && /);
  assert.match(sign, /environment: release/);
  assert.doesNotMatch(sign, /contents: write/);
  for (const secret of ['TAURI_SIGNING_PRIVATE_KEY', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD']) {
    assert.equal(text.split(`secrets.${secret} }}`).length - 1, 1, `${secret} is set once`);
    assert.ok(sign.includes(`secrets.${secret} }}`), `${secret} only in the sign job`);
  }
  for (const name of ['rust', 'windows', 'linux', 'publish', 'test-build']) {
    assert.doesNotMatch(job(text, name), /secrets\./, `${name} sees no secret`);
  }
  assert.match(job(text, 'windows'), /permissions:\n      contents: read\n/);
  assert.doesNotMatch(job(text, 'sign'), /actions\/cache@/, 'the signing job restores no cache');
  assert.doesNotMatch(text, /npx --yes|playwright-core@1[^.]/, 'npm tools at an exact version');
});
