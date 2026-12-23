// One changelog file per pull request (changelog.d/): where its lines land, what is refused, and that the
// files of this repository can all be placed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeFragments, parseFragment, readFragments } from '../scripts/changelog-fragments.mjs';
import { changelogVerdict } from '../scripts/changelog-check.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const CHANGELOG = '# Changelog\n\n## [Unreleased]\n\n### Why update\n- Old why.\n\n### Added\n- Old added.\n\n## [Upcoming 1.2.0]\n\n### Added\n- Later.\n\n## [1.0.0] - 2026-12-17\n\n### Added\n- First.\n';

test('fragments: lines go first in their section, new sections take their usual place, releases are untouched', () => {
  const out = mergeFragments(CHANGELOG, [
    { name: 'a.md', text: '### Why update\n- New why.\n\n### Fixed\n- A bug.\n  With details.\n' },
    { name: 'b.md', text: '\uFEFF### Compatibility\r\n- Nothing to do.\r\n' },
    { name: 'c.md', text: '## [Upcoming 1.2.0]\n\n### Added\n- Behind a switch.\n' },
  ]);
  assert.equal(out, '# Changelog\n\n## [Unreleased]\n\n### Why update\n- New why.\n- Old why.\n\n### Compatibility\n- Nothing to do.\n\n### Added\n- Old added.\n\n### Fixed\n- A bug.\n  With details.\n\n## [Upcoming 1.2.0]\n\n### Added\n- Behind a switch.\n- Later.\n\n## [1.0.0] - 2026-12-17\n\n### Added\n- First.\n');
  assert.equal(mergeFragments(CHANGELOG, []), CHANGELOG);
  // Right after a final release, Unreleased is empty.
  assert.equal(mergeFragments('## [Unreleased]\n\n## [1.0.0] - d\n\n- x\n', [{ name: 'a.md', text: '### Added\n- One.\n' }]), '## [Unreleased]\n\n### Added\n- One.\n\n## [1.0.0] - d\n\n- x\n');
});

test('fragments: what cannot be placed is refused by name', () => {
  assert.throws(() => parseFragment('- loose line\n', 'x.md'), /x\.md: text before/);
  assert.throws(() => parseFragment('', 'x.md'), /x\.md: no "### " section/);
  assert.throws(() => parseFragment('### New\n- a\n', 'x.md'), /unknown section "New"/);
  assert.throws(() => parseFragment('### Added\nprose\n', 'x.md'), /must be a list/);
  assert.throws(() => parseFragment('### Added\n- a\n\n## [9.9.9] - today\n\n### Added\n- b\n', 'x.md'), /only "## " heading/);
  assert.throws(() => mergeFragments(CHANGELOG, [{ name: 'x.md', text: '## [Upcoming 9.0.0]\n\n### Added\n- a\n' }]), /no "## \[Upcoming 9\.0\.0\]"/);
});

test('fragments: a file in changelog.d counts as the changelog line of a pull request', () => {
  const pull = { files: ['core/x.mjs', 'changelog.d/x.md'], before: CHANGELOG, after: CHANGELOG };
  assert.equal(changelogVerdict(pull).ok, false);
  assert.equal(changelogVerdict({ ...pull, fragments: [{ name: 'changelog.d/x.md', text: '### Added\n- One.\n' }] }).ok, true);
});

test('fragments: every file waiting in this repository can be placed', () => {
  mergeFragments(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'), readFragments(root));
});
