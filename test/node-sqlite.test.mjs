import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const loader = JSON.stringify(new URL('../core/node-sqlite.mjs', import.meta.url).href);

function run(source) {
  return spawnSync(process.execPath, ['--input-type=module', '-e', source], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } });
}

test('loading node:sqlite through Cairn prints nothing on stderr, on every supported Node line', () => {
  const result = run(`
    const { loadNodeSqlite } = await import(${loader});
    const { DatabaseSync } = loadNodeSqlite();
    const database = new DatabaseSync(':memory:');
    database.exec("CREATE VIRTUAL TABLE probe USING fts5(value)");
    database.close();
    process.stdout.write('ok');
  `);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'ok');
  assert.equal(result.stderr, '');
});

test('only the SQLite experimental warning is dropped: other warnings still reach stderr', () => {
  const result = run(`
    const { loadNodeSqlite } = await import(${loader});
    loadNodeSqlite();
    process.emitWarning('keep me', 'ExperimentalWarning');
    process.emitWarning('SQLite but a deprecation', 'DeprecationWarning');
  `);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /ExperimentalWarning: keep me/);
  assert.match(result.stderr, /DeprecationWarning: SQLite but a deprecation/);
  assert.doesNotMatch(result.stderr, /SQLite is an experimental feature/);
});

test('process.emitWarning is restored after loading', async () => {
  const { loadNodeSqlite } = await import('../core/node-sqlite.mjs');
  const before = process.emitWarning;
  loadNodeSqlite();
  assert.equal(process.emitWarning, before);
});
