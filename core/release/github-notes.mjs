import { compareVersions, parseVersion } from '../spec/semver.mjs';
import { changelogVersions, versionSection } from './notes.mjs';
import { REPOSITORY_URL, linkTarget, shapeNotes } from './whats-new.mjs';
import { STORIES_DIR, readStory, storyView } from './stories.mjs';

// The body of a GitHub release, laid out for reading on GitHub: the Waymark banner (light or dark, like the
// README), why the version is worth having, what it means for brains, packs and settings, then everything
// that changed, one folded group per section, and the links to compare, install and read more.
// Same source as the app's "What's new" page and update window: the version's section of CHANGELOG.md.
//
//   githubReleaseNotes(changelog, '1.0.0', { repository: 'Nathan2BLK/C.A.I.R.N' })

const bullet = (item) => (item.title ? `- **${item.title}.** ${item.body}` : `- ${item.body}`).trim();

/** The version just before `version` in the file (the one a "full changelog" compares with), or null. */
export function previousVersion(changelog, version) {
  const target = parseVersion(version);
  if (!target) return null;
  const older = changelogVersions(changelog)
    .map((entry) => ({ ...entry, parsed: parseVersion(entry.version) }))
    .filter((entry) => entry.parsed && compareVersions(entry.parsed, target) < 0)
    .sort((a, b) => compareVersions(b.parsed, a.parsed));
  return older[0]?.version ?? null;
}

export function githubReleaseNotes(changelog, version, { repository = null, storiesDir = STORIES_DIR, linux = false } = {}) {
  const text = versionSection(changelog, version);
  if (text === null) throw new Error(`CHANGELOG.md has no section for ${version}`);
  const repoUrl = repository ? `https://github.com/${repository}` : REPOSITORY_URL;
  const tag = `v${version}`;
  const ref = tag;
  // Links to repository files point at the file as it was at this tag.
  const notes = shapeNotes(text, { docs: 'github', ref });
  const fixLinks = (s) => s.replaceAll(`${REPOSITORY_URL}/blob/`, `${repoUrl}/blob/`);
  const parsed = parseVersion(version);
  const prerelease = Boolean(parsed?.pre);
  const raw = `https://raw.githubusercontent.com/${repoUrl.replace('https://github.com/', '')}/${ref}/docs/readme`;
  const lines = [];

  lines.push('<p align="center">', '  <picture>',
    `    <source media="(prefers-color-scheme: light)" srcset="${raw}/release-notes-light.svg">`,
    `    <img src="${raw}/release-notes-dark.svg" width="100%" alt="Cairn ${version}: release notes">`,
    '  </picture>', '</p>', '');

  if (prerelease) {
    lines.push('> [!NOTE]', '> **Pre-release, for testing.** Installed apps do not propose it, unless *Preview versions* is on. Install it by hand to try it; the latest final release stays the default download.', '');
  }
  if (notes.intro) lines.push(fixLinks(notes.intro), '');

  // The release story first: each feature with its picture (light or dark, like GitHub's own mode), its figures
  // or chart, where to try it in the app and a link to read more.
  const story = storyView(readStory(version, { dir: storiesDir }), version, { link: (path) => fixLinks(linkTarget(path, { docs: 'github', ref })) });
  if (story) {
    const ui = `https://raw.githubusercontent.com/${repoUrl.replace('https://github.com/', '')}/${ref}/hub/ui`;
    lines.push(`## ${story.headline}`, '');
    if (story.summary) lines.push(story.summary, '');
    for (const h of story.highlights) {
      lines.push(`### ${h.title}`, '');
      if (h.image) {
        lines.push('<picture>', `  <source media="(prefers-color-scheme: light)" srcset="${ui}/${h.image.light}">`, `  <img src="${ui}/${h.image.dark}" width="100%" alt="${h.image.alt.replace(/"/g, '&quot;')}">`, '</picture>', '');
      }
      lines.push(h.pitch, '');
      if (h.figures.length) lines.push(h.figures.map((f) => `**${f.value}** ${f.label}`).join(' | '), '');
      if (h.chart) {
        const top = Math.max(...h.chart.items.map((item) => item.value), 1);
        lines.push(`| ${h.chart.label} | |`, '|---|---|');
        for (const item of h.chart.items) lines.push(`| ${item.label} | \`${'█'.repeat(Math.max(1, Math.round((item.value / top) * 20)))}\` ${item.display ?? item.value} |`);
        lines.push('');
      }
      const more = [h.try ? `In the app: **${h.try.label}**` : null, h.docs ? `[Read how it works](${h.docs})` : null].filter(Boolean);
      if (more.length) lines.push(more.join(' | '), '');
    }
  }

  if (notes.highlights.length) {
    lines.push(story ? '## In short' : '## Why update', '');
    notes.highlights.forEach((item) => lines.push(fixLinks(bullet(item))));
    lines.push('');
  }
  if (notes.compatibility.length) {
    lines.push('## Your brains, packs and settings', '');
    notes.compatibility.forEach((item) => lines.push(fixLinks(`- ${item}`)));
    lines.push('');
  }
  if (notes.sections.length) {
    lines.push(`## Everything in ${version}`, '');
    for (const section of notes.sections) {
      lines.push(`<details${section.kind === 'security' ? ' open' : ''}>`, `<summary><b>${section.title}</b> (${section.items.length})</summary>`, '');
      section.items.forEach((item) => lines.push(fixLinks(bullet(item))));
      lines.push('', '</details>', '');
    }
  }

  lines.push('---', '');
  if (!prerelease) {
    lines.push(`**Install**: download \`Cairn-setup-x64.exe\` below and run it (no admin rights).${linux ? ' On Linux: `Cairn-linux-x64.deb` (Ubuntu, Debian) or `Cairn-linux-x64.AppImage` (one file to run).' : ''} Installed apps propose this version with these notes; nothing installs without your OK. Every older version stays on this page if you prefer to stay on one or go back.`, '');
  }
  const previous = previousVersion(changelog, version);
  const links = [
    previous ? `[Every commit since ${previous}](${repoUrl}/compare/v${previous}...${tag})` : null,
    `[Changelog](${repoUrl}/blob/${ref}/CHANGELOG.md)`,
    `[Documentation](${repoUrl}/tree/${ref}/docs)`,
  ].filter(Boolean);
  lines.push(links.join(' | '), '');
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}
