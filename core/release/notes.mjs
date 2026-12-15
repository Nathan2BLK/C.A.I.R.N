// Release notes from a Keep a Changelog file (CHANGELOG.md): one version's section, its `### ...`
// subsections, and the notes with `### Why update` and `### Compatibility` first. Shared by
// scripts/release-notes.mjs (the desktop app and the GitHub release), scripts/release.mjs (which
// refuses a release without the two required sections) and `cairn changelog`.

export const REQUIRED_SECTIONS = ['Why update', 'Compatibility'];

/** The text under `## [<version>]` (or `## [Unreleased]`), or null. */
export function versionSection(changelog, version) {
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = changelog.match(new RegExp(`^## \\[${escaped}\\][^\\n]*\\r?\\n([\\s\\S]*?)(?=^## \\[|(?![\\s\\S]))`, 'm'));
  return match ? match[1].trim() : null;
}

/** `### Heading` sections in order, with any text before the first heading as `intro`. */
export function subsections(text) {
  const parts = text.split(/^### +(.+?)\s*$/m);
  const intro = parts[0].trim();
  const sections = [];
  for (let index = 1; index < parts.length; index += 2) sections.push({ title: parts[index].trim(), body: parts[index + 1].trim() });
  return { intro, sections };
}

/** Which required sections are missing or empty. */
export function missingSections(text) {
  const { sections } = subsections(text ?? '');
  return REQUIRED_SECTIONS.filter((title) => !sections.some((section) => section.title.toLowerCase() === title.toLowerCase() && section.body));
}

/** The notes with Why update and Compatibility first. */
export function releaseNotes(changelog, version) {
  const text = versionSection(changelog, version);
  if (text === null) throw new Error(`CHANGELOG.md has no section for ${version}`);
  const { intro, sections } = subsections(text);
  const rank = (title) => { const at = REQUIRED_SECTIONS.findIndex((name) => name.toLowerCase() === title.toLowerCase()); return at === -1 ? REQUIRED_SECTIONS.length : at; };
  const ordered = [...sections].sort((a, b) => rank(a.title) - rank(b.title));
  return [intro, ...ordered.map(({ title, body }) => `### ${title}\n\n${body}`)].filter(Boolean).join('\n\n');
}

/** Every released `## [x.y.z] - date` heading, in file order (newest first in a Keep a Changelog file). */
export function changelogVersions(changelog) {
  const versions = [];
  for (const match of String(changelog).matchAll(/^## \[([^\]\r\n]+)\](?:[ \t]*-[ \t]*(\d{4}-\d{2}-\d{2}))?[^\r\n]*$/gm)) {
    if (match[1].toLowerCase() === 'unreleased') continue;
    versions.push({ version: match[1], date: match[2] ?? null });
  }
  return versions;
}
