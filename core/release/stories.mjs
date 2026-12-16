import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseVersion } from '../spec/semver.mjs';
import { parseJson } from '../fs/json.mjs';

// Release stories: the showcase of a version, what the app's What's new page and the GitHub release put first.
// One file per version, hub/ui/releases/<version>.json (`next.json` while it is not released: scripts/release.mjs
// renames it), with its pictures in hub/ui/releases/img/<version>/<name>-dark.jpg and -light.jpg (drawn from
// sample data by scripts/release-art.mjs). CHANGELOG.md keeps every line; a story picks the few features worth
// trying and says how: a picture, a figure or a small chart, a "Try it" button that opens the screen, a link to
// the documentation. A final release that is not a patch needs one (scripts/release.mjs, test/whats-new.test.mjs).

export const STORY_SCHEMA = 'cairn.release-story/1';
export const STORIES_DIR = fileURLToPath(new URL('../../hub/ui/releases/', import.meta.url));
export const NEXT = 'next';
export const IMAGE_THEMES = ['dark', 'light'];

const ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
const ROUTE = /^#\/(?:[a-z][a-z0-9-]*(?:\/[A-Za-z0-9._~-]+)*(?:\?[a-z]+=[a-z0-9-]+(?:&[a-z]+=[a-z0-9-]+)*)?)?$/;
const DOC = /^(?:docs\/[A-Za-z0-9/_.-]+\.md|[A-Z]+\.md)(?:#[a-z0-9-]+)?$/;
const LIMITS = { headline: 90, summary: 240, title: 70, pitch: 360, alt: 200, figureValue: 14, figureLabel: 48, tryLabel: 32 };

export const storyFile = (version, dir = STORIES_DIR) => join(dir, `${version}.json`);
export const imagePath = (version, name, theme) => `releases/img/${version}/${name}-${theme}.jpg`;

/** A version that needs a story when released: a final release that is not a patch (x.y.0). */
export function needsStory(version) {
  const parsed = parseVersion(version);
  return Boolean(parsed && !parsed.pre && parsed.patch === 0);
}

/**
 * Problems of one story, in plain words (an empty list when it is good). `version`: the name of its file
 * (`next` for the next release). `dir`: where its pictures are looked for; `root`: the repository, for docs links.
 */
export function validateStory(story, { version, dir = STORIES_DIR, root = null } = {}) {
  const problems = [];
  const say = (text) => problems.push(`${version}: ${text}`);
  const text = (value, name, max, required = true) => {
    if (value === undefined || value === null || value === '') { if (required) say(`${name} is missing`); return; }
    if (typeof value !== 'string') say(`${name} must be text`);
    else if (value.length > max) say(`${name} is ${value.length} characters, at most ${max}`);
    else if (/[\u0000-\u001f​-‏‪-‮⁦-⁩]/.test(value)) say(`${name} holds a control or hidden character`);
  };
  if (!story || typeof story !== 'object' || Array.isArray(story)) return [`${version}: not a JSON object`];
  if (story.schema !== STORY_SCHEMA) say(`schema must be ${STORY_SCHEMA}`);
  if (story.version !== version) say(`version must be "${version}" (the file name)`);
  text(story.headline, 'headline', LIMITS.headline);
  text(story.summary, 'summary', LIMITS.summary, false);
  const highlights = Array.isArray(story.highlights) ? story.highlights : [];
  if (!highlights.length || highlights.length > 6) say('highlights: 1 to 6 features');
  const ids = new Set();
  let pictures = 0;
  highlights.forEach((h, index) => {
    const at = `highlight ${h?.id ?? index + 1}`;
    if (!h || typeof h !== 'object') { say(`${at} is not an object`); return; }
    if (!ID.test(h.id ?? '')) say(`${at}: id must be lowercase words joined by "-"`);
    if (ids.has(h.id)) say(`${at}: id used twice`);
    ids.add(h.id);
    text(h.title, `${at} title`, LIMITS.title);
    text(h.pitch, `${at} pitch`, LIMITS.pitch);
    if (h.image !== undefined) {
      if (!ID.test(h.image?.name ?? '')) say(`${at}: image.name must be lowercase words joined by "-"`);
      text(h.image?.alt, `${at} image.alt`, LIMITS.alt);
      if (h.image?.shot !== undefined && !ROUTE.test(h.image.shot?.route ?? '')) say(`${at}: image.shot.route must be a hub address like "#/brain"`);
      for (const theme of IMAGE_THEMES) {
        if (ID.test(h.image?.name ?? '') && !existsSync(join(dir, imagePath(version, h.image.name, theme).replace(/^releases\//, '')))) say(`${at}: picture ${imagePath(version, h.image.name, theme)} is missing (node scripts/release-art.mjs ${version})`);
      }
      pictures += 1;
    }
    const figures = h.figures ?? [];
    if (!Array.isArray(figures) || figures.length > 3) say(`${at}: figures is a list of at most 3`);
    else figures.forEach((f, i) => { text(f?.value, `${at} figure ${i + 1} value`, LIMITS.figureValue); text(f?.label, `${at} figure ${i + 1} label`, LIMITS.figureLabel); });
    if (h.chart !== undefined) {
      text(h.chart?.label, `${at} chart label`, LIMITS.figureLabel + 30);
      const items = Array.isArray(h.chart?.items) ? h.chart.items : [];
      if (items.length < 2 || items.length > 8) say(`${at}: chart.items holds 2 to 8 bars`);
      items.forEach((item, i) => {
        text(item?.label, `${at} chart bar ${i + 1} label`, 32);
        if (typeof item?.value !== 'number' || !Number.isFinite(item.value) || item.value < 0) say(`${at}: chart bar ${i + 1} value must be a number of 0 or more`);
        if (item?.display !== undefined) text(item.display, `${at} chart bar ${i + 1} display`, 16);
      });
    }
    if (h.try !== undefined) {
      text(h.try?.label, `${at} try.label`, LIMITS.tryLabel);
      if (!ROUTE.test(h.try?.href ?? '')) say(`${at}: try.href must be a hub address like "#/brain/own?tab=map"`);
    }
    if (h.docs !== undefined) {
      if (!DOC.test(h.docs)) say(`${at}: docs must be a repository Markdown file like docs/howto/hub.md#anchor`);
      else if (root && !existsSync(join(root, h.docs.split('#')[0]))) say(`${at}: docs file ${h.docs} does not exist`);
    }
  });
  if (highlights.length && !pictures) say('at least one highlight needs a picture');
  return problems;
}

/** The story of `version` (or `next`), or null when it has none. A story that does not read is an error. */
export function readStory(version, { dir = STORIES_DIR } = {}) {
  const file = storyFile(version, dir);
  if (!existsSync(file)) return null;
  try {
    return parseJson(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`The release story ${file} is not valid JSON: ${error.message}`);
  }
}

/**
 * A story shaped for reading: pictures as paths under the hub UI (`releases/img/…`), documentation links
 * through `link` (a function from a repository path to an address). Fields a story leaves out stay out.
 */
export function storyView(story, version, { link = (path) => path } = {}) {
  if (!story) return null;
  return {
    headline: story.headline,
    summary: story.summary ?? '',
    highlights: (story.highlights ?? []).map((h) => ({
      id: h.id,
      title: h.title,
      pitch: h.pitch,
      ...(h.image ? { image: { alt: h.image.alt, dark: imagePath(version, h.image.name, 'dark'), light: imagePath(version, h.image.name, 'light') } } : {}),
      figures: h.figures ?? [],
      ...(h.chart ? { chart: { label: h.chart.label, unit: h.chart.unit ?? '', items: h.chart.items } } : {}),
      ...(h.try ? { try: { label: h.try.label, href: h.try.href } } : {}),
      ...(h.docs ? { docs: link(h.docs) } : {}),
    })),
  };
}
