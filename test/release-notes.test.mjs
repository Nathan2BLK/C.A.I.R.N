import assert from 'node:assert/strict';
import test from 'node:test';
import { missingSections, releaseNotes, versionSection } from '../scripts/release-notes.mjs';

const changelog = `# Changelog

## [Unreleased]

### Added
- Something new.

## [0.11.0] - 2026-12-20

Intro line.

### Added
- The update window.

### Compatibility
- Brains and packs are kept.

### Why update
- Updates are proposed, never imposed.

## [0.10.0] - 2026-12-11

### Added
- Older things.
`;

test('release notes put Why update and Compatibility first, then the rest of the version', () => {
  const notes = releaseNotes(changelog, '0.11.0');
  assert.ok(notes.startsWith('Intro line.\n\n### Why update'));
  assert.ok(notes.indexOf('### Compatibility') < notes.indexOf('### Added'));
  assert.doesNotMatch(notes, /Older things|Something new/);
  assert.throws(() => releaseNotes(changelog, '9.9.9'), /no section for 9\.9\.9/);
});

test('a release needs both Why update and Compatibility, each with content', () => {
  assert.deepEqual(missingSections(versionSection(changelog, 'Unreleased')), ['Why update', 'Compatibility']);
  assert.deepEqual(missingSections(versionSection(changelog, '0.11.0')), []);
  assert.deepEqual(missingSections('### Why update\n\n### Compatibility\n- ok'), ['Why update']);
});
