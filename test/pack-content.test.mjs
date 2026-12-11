import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { findSecretCategory } from '../core/brain/secrets.mjs';

const repository = fileURLToPath(new URL('../', import.meta.url));

function files(root) {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name);
    return entry.isDirectory() ? files(path) : [path];
  });
}

test('pack content contains no detected secrets', () => {
  for (const path of files(join(repository, 'packs'))) {
    const category = findSecretCategory(readFileSync(path, 'utf8'));
    assert.equal(category, null, `${path.slice(repository.length)} looks like a ${category}`);
  }
});
