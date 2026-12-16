// The release story (hub/ui/releases/, core/release/stories.mjs) at release time: `next.json` and its pictures
// become the version's own. A final release that is not a patch (x.y.0) needs one, so What's new and the GitHub
// release open on its best features, not on a list of lines. Self-contained (scripts/release.mjs runs it before
// any change, and its tests copy it alone).
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseJson } from '../core/fs/json.mjs';

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/** True for a final release that is not a patch: 1.0.0, 1.2.0 (not 1.2.3, not 2.0.0-rc.1). */
export function needsStory(version) {
  const match = VERSION.exec(version);
  return Boolean(match && !match[4] && match[3] === '0');
}

/**
 * What the release does with the story: { action: 'none' | 'use-next' | 'keep', refuse?: message }.
 * `root`: the repository. Changes nothing.
 */
export function storyPlan(root, version) {
  const dir = join(root, 'hub', 'ui', 'releases');
  const own = existsSync(join(dir, `${version}.json`));
  const next = existsSync(join(dir, 'next.json'));
  if (next) return { action: 'use-next', dir };
  if (own) return { action: 'keep', dir };
  if (needsStory(version)) {
    return { action: 'none', dir, refuse: `Release stopped before any change: ${version} needs its release story, the showcase What's new and the GitHub release open with. Write hub/ui/releases/next.json (a headline and 1 to 6 features, each with a picture, figures or a chart, a "Try it" address and a docs link; see the other files there), draw its pictures with node scripts/release-art.mjs next, then release again.` };
  }
  return { action: 'none', dir };
}

/**
 * Applies the plan: next.json becomes <version>.json (its `version` field too) and img/next becomes
 * img/<version>. A pre-release copies them and keeps next for the final release; a final release moves them.
 * Returns the paths to add to the release commit.
 */
export function applyStory(plan, version, { prerelease }) {
  if (plan.action !== 'use-next') return [];
  const story = parseJson(readFileSync(join(plan.dir, 'next.json'), 'utf8'));
  story.version = version;
  writeFileSync(join(plan.dir, `${version}.json`), `${JSON.stringify(story, null, 2)}\n`);
  const from = join(plan.dir, 'img', 'next');
  if (existsSync(from)) cpSync(from, join(plan.dir, 'img', version), { recursive: true });
  if (!prerelease) {
    rmSync(join(plan.dir, 'next.json'));
    rmSync(from, { recursive: true, force: true });
  }
  return [plan.dir];
}
