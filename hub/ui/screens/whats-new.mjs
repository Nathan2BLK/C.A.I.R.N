// What's new: the release notes of the running Cairn, version by version, from its CHANGELOG.md
// (GET /api/changelog, shaped by core/release/whats-new.mjs, viewed through lib/model-whats-new.mjs).
// Each version reads top-down: why it is worth having (highlights), what it means for your brains, packs and
// settings (compatibility), then everything that changed, folded. A trail on the side jumps between versions.
// Opening the page marks the notes read (POST /api/changelog/seen), like `cairn changelog --mark-seen`; the
// "New" tags of this visit stay until the page is left.
import { html, useEffect, useRef, useState } from '../vendor/preact-htm.mjs';
import { useResource, invalidate } from '../lib/hooks.mjs';
import { markChangelogSeen } from '../lib/api.mjs';
import { whatsNewModel, versionId } from '../lib/model-whats-new.mjs';
import { parseInline } from '../lib/model-brain.mjs';
import { fmtDate, plural } from '../lib/format.mjs';
import { PageHeader } from '../components/page.mjs';
import { Button } from '../components/controls.mjs';
import { Icon, Stones, Waymark } from '../components/icons.mjs';
import { Bars } from '../components/charts.mjs';
import { EmptyState, ErrorState, Skeleton } from '../components/states.mjs';

// Inline Markdown of one release-note line (bold, code, links); never injects HTML.
function Nodes({ nodes }) {
  return nodes.map((n) => {
    switch (n.t) {
      case 'code': return html`<code>${n.text}</code>`;
      case 'strong': return html`<strong><${Nodes} nodes=${n.children} /></strong>`;
      case 'em': return html`<em><${Nodes} nodes=${n.children} /></em>`;
      case 'link': return html`<a href=${n.href} target="_blank" rel="noopener noreferrer">${n.text}</a>`;
      default: return n.text;
    }
  });
}
const Inline = ({ text }) => html`<${Nodes} nodes=${parseInline(String(text || ''))} />`;

const dateText = (date) => (date ? fmtDate(`${date}T12:00:00Z`) : null);

function VersionName({ entry, size = 'lg' }) {
  if (entry.upcoming) return html`<span class=${`wn-vname is-${size}`}>Coming next</span>`;
  return html`<span class=${`wn-vname is-${size}`}><span class="num">${entry.parts.main}</span>${entry.parts.tail ? html`<span class="wn-vtail num">-${entry.parts.tail}</span>` : null}</span>`;
}

function Tags({ entry }) {
  return html`<span class="wn-tags">
    ${entry.upcoming ? html`<span class="tag is-dashed"><${Waymark} kind="pending" size=${12} /> Not released yet</span>` : null}
    ${entry.installed ? html`<span class="tag wn-tag-installed"><${Waymark} kind="ok" size=${12} /> Installed</span>` : null}
    ${entry.isNew ? html`<span class="tag wn-tag-new"><${Icon} name="spark" size=${12} /> New to you</span>` : null}
    ${entry.prerelease ? html`<span class="tag is-dashed">Pre-release</span>` : null}
  </span>`;
}

function Highlights({ items, lead }) {
  if (!items.length) return null;
  return html`<ol class=${`wn-highlights ${lead ? 'is-lead' : ''}`} aria-label="Why update">
    ${items.map((item, i) => html`<li class="wn-hl settle-in" data-k=${String(Math.min(i, 7))}>
      <span class="wn-hl-mark num" aria-hidden="true">${i + 1}</span>
      <div class="wn-hl-text">
        ${item.title ? html`<h4 class="wn-hl-title"><${Inline} text=${item.title} /></h4>` : null}
        ${item.body ? html`<p class="wn-hl-body"><${Inline} text=${item.body} /></p>` : null}
      </div>
    </li>`)}
  </ol>`;
}


// The showcase of a version (its release story, hub/ui/releases/<version>.json): the few features worth
// trying, each with a picture in the current theme, figures or a small chart, a button that opens the screen
// and a link to read more. The changelog's lines stay below, folded.
function Shot({ image, hero }) {
  return html`<figure class=${`wn-shot ${hero ? 'is-hero' : ''}`}>
    <img class="wn-shot-img is-dark" src=${image.dark} alt=${image.alt} loading="lazy" width="1280" height="800" />
    <img class="wn-shot-img is-light" src=${image.light} alt=${image.alt} loading="lazy" width="1280" height="800" />
  </figure>`;
}

function Feature({ f, index }) {
  return html`<li class=${`wn-feature ${f.hero ? 'is-hero' : ''} ${f.image ? 'has-image' : 'no-image'} settle-in`} data-k=${String(Math.min(index, 7))}>
    ${f.image ? html`<${Shot} image=${f.image} hero=${f.hero} />` : null}
    <div class="wn-feature-text">
      <h4 class="wn-feature-title">${f.title}</h4>
      <p class="wn-feature-pitch">${f.pitch}</p>
      ${f.figures.length ? html`<dl class="wn-figures">${f.figures.map((x) => html`<div class="wn-figure"><dt class="wn-figure-label">${x.label}</dt><dd class="figure num">${x.value}</dd></div>`)}</dl>` : null}
      ${f.chart ? html`<div class="wn-chart"><p class="wn-chart-label small">${f.chart.label}</p><${Bars} items=${f.chart.items} label=${f.chart.label} /></div>` : null}
      ${f.try || f.docs ? html`<div class="wn-feature-actions">
        ${f.try ? html`<a class=${`btn ${f.hero ? 'btn-primary' : 'btn-secondary'} btn-sm`} href=${f.try.href}><${Icon} name="arrowRight" size=${14} /> ${f.try.label}</a>` : null}
        ${f.docs ? html`<a class="btn btn-ghost btn-sm" href=${f.docs} target="_blank" rel="noopener noreferrer"><${Icon} name="book" size=${14} /> Read how it works</a>` : null}
      </div>` : null}
    </div>
  </li>`;
}

function Showcase({ story }) {
  return html`<section class="wn-showcase" aria-label="Highlights">
    <h3 class="wn-story-headline">${story.headline}</h3>
    ${story.summary ? html`<p class="wn-story-summary">${story.summary}</p>` : null}
    <ol class="wn-features">${story.features.map((f, i) => html`<${Feature} key=${f.id} f=${f} index=${i} />`)}</ol>
  </section>`;
}

function Compatibility({ items }) {
  if (!items.length) return null;
  return html`<section class="wn-compat sunk" aria-label="Compatibility">
    <h4 class="wn-compat-title"><${Waymark} kind="ok" size=${14} /> Your brains, packs and settings</h4>
    <ul class="wn-compat-list">${items.map((text) => html`<li><${Inline} text=${text} /></li>`)}</ul>
  </section>`;
}

function Everything({ entry, open = false }) {
  if (!entry.total && !(entry.story && entry.highlights.length)) return null;
  return html`<details class="wn-all" open=${open}>
    <summary>
      <${Icon} name="chevronRight" size=${14} className="wn-all-chev" />
      <span class="wn-all-label">Everything in ${entry.upcoming ? 'the next version' : 'this version'}</span>
      <span class="wn-all-counts">${entry.sections.map((s) => html`<span class="wn-count"><${Icon} name=${s.icon} size=${12} /><span class="num">${s.count}</span> ${s.word.toLowerCase()}</span>`)}</span>
    </summary>
    <div class="wn-all-body">
      ${entry.story && entry.highlights.length ? html`<section class="wn-sec is-summary">
        <h4 class="wn-sec-title"><${Icon} name="spark" size=${14} /> In short</h4>
        <ul class="wn-items">${entry.highlights.map((item) => html`<li>${item.title ? html`<strong><${Inline} text=${item.title} />.</strong> ` : null}<${Inline} text=${item.body} /></li>`)}</ul>
      </section>` : null}
      ${entry.sections.map((s) => html`<section class=${`wn-sec is-${s.kind}`}>
        <h4 class="wn-sec-title"><${Icon} name=${s.icon} size=${14} /> ${s.title} <span class="faint num">${s.count}</span></h4>
        <ul class="wn-items">${s.items.map((item) => html`<li>
          ${item.title ? html`<strong><${Inline} text=${item.title} />.</strong> ` : null}<${Inline} text=${item.body} />
        </li>`)}</ul>
      </section>`)}
    </div>
  </details>`;
}

function Entry({ entry, lead = false }) {
  const date = dateText(entry.date);
  return html`<article id=${entry.id} class=${`wn-entry ${lead ? 'is-lead' : ''} ${entry.upcoming ? 'is-upcoming' : ''} ${entry.isNew ? 'is-new' : ''}`} aria-labelledby=${`${entry.id}-title`} tabindex="-1">
    <header class="wn-entry-head">
      <h2 id=${`${entry.id}-title`} class="wn-entry-title"><${VersionName} entry=${entry} size=${lead ? 'xl' : 'lg'} /></h2>
      <div class="wn-entry-meta">
        ${date ? html`<time datetime=${entry.date} class="wn-date">${date}</time>` : null}
        <${Tags} entry=${entry} />
      </div>
      ${lead ? html`<${Stones} placed=${4} size=${72} className="wn-entry-stones" />` : null}
    </header>
    ${entry.intro ? html`<p class="wn-entry-intro"><${Inline} text=${entry.intro} /></p>` : null}
    ${entry.story ? html`<${Showcase} story=${entry.story} />` : html`<${Highlights} items=${entry.highlights} lead=${lead} />`}
    ${entry.preview.length ? html`<ul class="wn-preview">${entry.preview.map((item) => html`<li>${item.title ? html`<strong><${Inline} text=${item.title} />.</strong> ` : null}<${Inline} text=${item.body} /></li>`)}</ul>` : null}
    <${Compatibility} items=${entry.compatibility} />
    <${Everything} entry=${entry} open=${!entry.highlights.length && !entry.preview.length} />
  </article>`;
}

// Coming next: what is merged but not released, as a dashed band that opens on demand (the installed
// version stays the first thing to read).
function Upcoming({ entry, open = false }) {
  const titles = entry.highlights.map((h) => h.title).filter(Boolean);
  return html`<details id=${entry.id} class="wn-upcoming" open=${open} tabindex="-1">
    <summary>
      <${Icon} name="chevronRight" size=${14} className="wn-all-chev" />
      <span class="wn-up-name">Coming next</span>
      <span class="tag is-dashed"><${Waymark} kind="pending" size=${12} /> Not released yet</span>
      <span class="wn-up-what">${entry.story ? entry.story.headline : titles.length ? titles.join(', ') : plural(entry.total, 'change')}</span>
    </summary>
    <div class="wn-up-body">
      <p class="wn-entry-intro muted">Already merged, waiting for the next release. Preview versions have it already.</p>
      ${entry.story ? html`<${Showcase} story=${entry.story} />` : html`<${Highlights} items=${entry.highlights} />`}
      <${Compatibility} items=${entry.compatibility} />
      <${Everything} entry=${entry} />
    </div>
  </details>`;
}

function Trail({ items, active, onJump }) {
  return html`<nav class="wn-trail" aria-label="Versions">
    <ol class="wn-trail-list">
      ${items.map((t) => html`<li class=${`wn-trail-item ${t.upcoming ? 'is-upcoming' : ''} ${t.installed ? 'is-installed' : ''} ${t.isNew ? 'is-new' : ''} ${active === t.id ? 'is-active' : ''}`}>
        <button type="button" class="wn-trail-btn" onClick=${() => onJump(t.id)} aria-current=${active === t.id ? 'location' : undefined}>
          <span class="wn-trail-dot" aria-hidden="true"></span>
          <span class="wn-trail-name">${t.upcoming ? 'Coming next' : html`<span class="num">${t.label}</span>`}</span>
          <span class="wn-trail-note">${t.installed ? 'Installed' : t.isNew ? 'New' : t.date ? dateText(t.date) : ''}</span>
        </button>
      </li>`)}
    </ol>
  </nav>`;
}

export function WhatsNewScreen({ route }) {
  const res = useResource('/api/changelog');
  const [showEarlier, setShowEarlier] = useState(false);
  const [active, setActive] = useState(null);
  // The first answer of this visit: its "New" tags stay while the page is open, even once marked read.
  const first = useRef(null);
  if (res.data && !first.current) first.current = res.data;
  useEffect(() => { document.title = "What's new · Cairn Hub"; }, []);

  // Opening the page is reading it: mark the notes read once, then refresh the top-bar dot.
  useEffect(() => {
    if (!res.data || res.data.lastSeen === res.data.current) return;
    let gone = false;
    markChangelogSeen().then(() => { if (!gone) invalidate('/api/changelog'); }).catch(() => {});
    return () => { gone = true; };
  }, [res.data && res.data.current, res.data && res.data.lastSeen]);

  const m = first.current ? whatsNewModel(first.current) : null;
  const wanted = route && route.query && route.query.v ? versionId(route.query.v) : null;

  const jump = (id) => {
    const at = m && m.earlier.some((e) => e.id === id);
    if (id === 'v-next') { const el = document.getElementById(id); if (el) el.open = true; }
    if (at) setShowEarlier(true);
    setActive(id);
    requestAnimationFrame(() => {
      const el = document.getElementById(id);
      if (!el) return;
      el.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
      el.focus({ preventScroll: true });
    });
  };
  useEffect(() => { if (m && wanted) jump(wanted); }, [Boolean(m), wanted]);

  const github = m ? `${m.repository}/releases` : null;
  const header = html`<${PageHeader} title="What's new" className="wn-head"
    lede="Every Cairn version in plain words: why it is worth having, what it means for your brains, packs and settings, then everything that changed."
    actions=${github ? html`<a class="btn btn-secondary" href=${github} target="_blank" rel="noopener noreferrer"><${Icon} name="external" size=${16} /> Releases on GitHub</a>` : null} />`;

  if (res.status === 'error' && !m) return html`<div class="page wn-page">${header}<${ErrorState} error=${res.error} onRetry=${res.reload} what="the release notes" /></div>`;
  if (!m) return html`<div class="page wn-page">${header}<div class="wn-layout"><div class="wn-trail"><${Skeleton} lines=${8} /></div><div class="wn-main"><${Skeleton} block /><${Skeleton} lines=${6} /></div></div></div>`;
  if (!m.entries.length && !m.upcoming) return html`<div class="page wn-page">${header}<${EmptyState} icon="spark" title="No release notes yet" body="This Cairn has no released version in its changelog. Notes appear here with the first release." /></div>`;

  const [lead, ...rest] = m.recent;
  return html`<div class="page wn-page">
    ${header}
    <p class="wn-headline">${m.unread ? html`<${Icon} name="spark" size=${16} /> ` : null}${m.headline}</p>
    <div class="wn-layout">
      <aside class="wn-side"><${Trail} items=${m.trail} active=${active} onJump=${jump} /></aside>
      <div class="wn-main">
        ${m.upcoming ? html`<${Upcoming} entry=${m.upcoming} open=${active === m.upcoming.id} />` : null}
        ${lead ? html`<${Entry} entry=${lead} lead=${true} />` : null}
        ${rest.map((entry) => html`<${Entry} key=${entry.id} entry=${entry} />`)}
        ${m.earlier.length ? (showEarlier
          ? m.earlier.map((entry) => html`<${Entry} key=${entry.id} entry=${entry} />`)
          : html`<div class="wn-earlier"><${Button} variant="secondary" icon="history" onClick=${() => setShowEarlier(true)}>Show ${plural(m.earlier.length, 'earlier version')}</${Button}></div>`) : null}
        <p class="wn-foot small muted">From the changelog shipped with this Cairn (<code>CHANGELOG.md</code>). In a terminal: <code>cairn changelog</code>.</p>
      </div>
    </div>
  </div>`;
}
