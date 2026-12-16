// What's new: view model of GET /api/changelog (cairn.whats-new/1, built by core/release/whats-new.mjs from the
// CHANGELOG.md of the running Cairn). Pure: no DOM, no fetch.
import { plural } from './format.mjs';

// How many released versions open fully before "Earlier versions".
export const RECENT_VERSIONS = 4;

const SECTION_META = {
  added: { icon: 'plus', word: 'New' },
  changed: { icon: 'refresh', word: 'Changed' },
  fixed: { icon: 'check', word: 'Fixed' },
  security: { icon: 'shield', word: 'Security' },
  removed: { icon: 'minus', word: 'Removed' },
  docs: { icon: 'book', word: 'Docs' },
  other: { icon: 'note', word: 'Other' },
};

/** "1.0.0-rc.1" -> "v-1-0-0-rc-1": a stable element id for one version. */
export const versionId = (version) => `v-${String(version).replace(/[^0-9A-Za-z]+/g, '-')}`;

/** "1.0.0-rc.1" -> { main: '1.0.0', tail: 'rc.1' }: the pre-release part is drawn smaller. */
export function versionParts(version) {
  const [main, ...rest] = String(version).split('-');
  return { main, tail: rest.length ? rest.join('-') : null };
}

function shapeEntry(entry, { upcoming = false } = {}) {
  const sections = (entry.sections || []).map((section) => ({
    ...section,
    ...(SECTION_META[section.kind] || SECTION_META.other),
    count: section.items.length,
  }));
  const total = sections.reduce((sum, section) => sum + section.count, 0);
  // A version without "Why update" (the early ones) still shows something to read: its first few changes.
  const preview = (entry.highlights || []).length || (entry.story && (entry.story.highlights || []).length) ? [] : sections.flatMap((section) => section.items.map((item) => ({ ...item, kind: section.kind }))).slice(0, 3);
  const story = entry.story && (entry.story.highlights || []).length ? {
    headline: entry.story.headline,
    summary: entry.story.summary || '',
    features: entry.story.highlights.map((h, i) => ({
      ...h,
      hero: i === 0 && Boolean(h.image),
      figures: h.figures || [],
      chart: h.chart ? { ...h.chart, items: h.chart.items.map((it) => ({ label: it.label, value: it.value, display: it.display ?? String(it.value) })) } : null,
      docsExternal: Boolean(h.docs && /^https?:/.test(h.docs)),
    })),
  } : null;
  return {
    id: upcoming ? 'v-next' : versionId(entry.version),
    story,
    version: upcoming ? null : entry.version,
    parts: upcoming ? null : versionParts(entry.version),
    date: entry.date || null,
    installed: Boolean(entry.installed),
    isNew: Boolean(entry.isNew),
    prerelease: Boolean(entry.prerelease),
    upcoming,
    intro: entry.intro || '',
    highlights: entry.highlights || [],
    compatibility: entry.compatibility || [],
    sections,
    total,
    preview,
    summary: total ? `${plural(total, 'change')}${sections.length > 1 ? `: ${sections.map((s) => `${s.count} ${s.word.toLowerCase()}`).join(', ')}` : ''}` : 'No other changes listed',
  };
}

/**
 * whatsNewModel(data) -> { current, unread, lastSeen, entries, recent, earlier, upcoming, trail, docs, repository, headline }
 * `entries` newest first; `recent` opens fully, `earlier` sits behind "Earlier versions". `trail` is the side list.
 */
export function whatsNewModel(data) {
  const d = data || {};
  const entries = (d.versions || []).map((entry) => shapeEntry(entry));
  const upcoming = d.upcoming ? shapeEntry(d.upcoming, { upcoming: true }) : null;
  const installedAt = entries.findIndex((e) => e.installed);
  // Recent: everything new since the last read, the installed version, and at least RECENT_VERSIONS.
  const lastNew = entries.reduce((at, e, i) => (e.isNew ? i : at), -1);
  const cut = Math.max(RECENT_VERSIONS, lastNew + 1, installedAt + 1);
  const recent = entries.slice(0, cut);
  const earlier = entries.slice(cut);
  const unread = Number(d.unread) || 0;
  const newest = entries[0] || null;
  const headline = unread > 1
    ? `${plural(unread, 'version')} since you last looked, ${d.lastSeen ? `after ${d.lastSeen}` : 'up to this one'}.`
    : unread === 1 && newest?.isNew ? `Cairn ${newest.version} is new to you.`
      : 'You are up to date with these notes.';
  const trail = [
    ...(upcoming ? [{ id: upcoming.id, label: 'Coming next', date: null, upcoming: true, installed: false, isNew: false, prerelease: false }] : []),
    ...entries.map((e) => ({ id: e.id, label: e.version, parts: e.parts, date: e.date, upcoming: false, installed: e.installed, isNew: e.isNew, prerelease: e.prerelease })),
  ];
  return {
    current: d.current || null,
    lastSeen: d.lastSeen || null,
    unread,
    entries,
    recent,
    earlier,
    upcoming,
    trail,
    docs: d.docs || 'github',
    repository: d.repository || 'https://github.com/Nathan2BLK/C.A.I.R.N',
    headline,
  };
}

/** The top-bar button: { dot, label } (a dot while some release notes are unread). */
export function whatsNewButton(data) {
  const unread = Number(data?.unread) || 0;
  return { dot: unread > 0, label: unread ? `What's new: ${plural(unread, 'version')} not read yet` : "What's new" };
}

/**
 * Home's one-line offer after an update: null on a first install (nothing read yet, nothing to nag about) and
 * when the notes are read. "Cairn 1.0.0 is installed: 2 versions of release notes to read."
 */
export function whatsNewOffer(data) {
  const unread = Number(data?.unread) || 0;
  if (!unread || !data?.lastSeen || !data?.current) return null;
  return { text: `Cairn ${data.current} is installed: ${unread === 1 ? 'see what is new in it' : `${plural(unread, 'version')} of release notes since ${data.lastSeen}`}.`, action: "See what's new" };
}
