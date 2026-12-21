// Packs: the flagship of Cairn's personalisation, on its own screen (feature `packs`). The overview shows every
// pack as a card (its own cairn of stones, what it holds, a switch); #/packs/<name> opens one pack: each agent
// with its own switch, then skills, modes, MCP servers and what it needs. Reads /api/install through
// lib/model-setup.mjs (the same pack model as Setup); every change previews first.
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { useResource, invalidate } from '../lib/hooks.mjs';
import { action as postAction, apiMode, recordInstallMock } from '../lib/api.mjs';
import { confirmAction } from '../lib/ui.mjs';
import { useFeature } from '../lib/features.mjs';
import { href } from '../lib/router.mjs';
import { setupModel, mockAfterPack, resultSetup, packSourceResult } from '../lib/model-setup.mjs';
import { packsView, packFilter, PACK_FILTERS } from '../lib/model-packs.mjs';
import { fmtInt, plural } from '../lib/format.mjs';
import { PageHeader, StatStrip } from '../components/page.mjs';
import { Button, Segmented, Switch, CommandHint } from '../components/controls.mjs';
import { Badge } from '../components/badge.mjs';
import { Icon } from '../components/icons.mjs';
import { EmptyState, ErrorState, Skeleton } from '../components/states.mjs';
import { toast } from '../components/toast.mjs';
import { SetupPreviewDialog } from '../components/setup-preview.mjs';
import { PackSourceDialog } from '../components/pack-source-dialog.mjs';
import { PackArt } from '../components/pack-art.mjs';

// Sample data: an agent switched in a preview is replayed onto the mock install, so the screen follows.
function mockAfterAgent(env, pack, agent, enabled) {
  const d = JSON.parse(JSON.stringify(env.data || env));
  for (const p of (d.packs && d.packs.available) || []) {
    if (p.name !== pack || !p.contents) continue;
    p.contents.agents = p.contents.agents.map((a) => (a.name === agent ? { ...a, off: !enabled } : a));
  }
  return env.data ? { ...env, data: d } : d;
}

function FeatureOff() {
  return html`<div class="page page-packs">
    <${PageHeader} title="Packs" lede="What each pack holds, and one switch per agent." />
    <${EmptyState} icon="pack" stones=${2} title="This screen comes with Cairn 1.1"
      body="Until then, packs are in Setup. To try it now, turn on “Packs screen” in Settings › Early features."
      action=${{ label: 'Open Setup › Packs', href: href('setup', 'packs') }} />
  </div>`;
}

function Loading() {
  return html`<div class="page page-packs" aria-busy="true">
    <${PageHeader} title="Packs"><${Skeleton} lines=${1} label="Loading your packs" /></${PageHeader}>
    <div class="pk-grid">${[0, 1, 2, 3, 4, 5].map((i) => html`<div key=${i} class="pk-card is-skel"><${Skeleton} lines=${5} /></div>`)}</div>
  </div>`;
}

/** The small counts row of a card: agents (on of all), skills, modes, MCP servers. */
function Counts({ c }) {
  if (!c) return html`<p class="pk-counts faint small">Holds what you accept in Improvements.</p>`;
  const items = [
    c.agents ? { icon: 'team', text: c.agentsOn === c.agents ? plural(c.agents, 'agent') : `${c.agentsOn} of ${plural(c.agents, 'agent')}` } : null,
    c.skills ? { icon: 'spark', text: plural(c.skills, 'skill') } : null,
    c.modes ? { icon: 'route', text: plural(c.modes, 'mode') } : null,
    c.mcp ? { icon: 'terminal', text: plural(c.mcp, 'MCP server') } : null,
  ].filter(Boolean);
  if (!items.length) return html`<p class="pk-counts faint small">Rules and settings only.</p>`;
  return html`<ul class="pk-counts" aria-label="What it holds">${items.map((it) => html`<li key=${it.icon}><${Icon} name=${it.icon} size=${13} /><span>${it.text}</span></li>`)}</ul>`;
}

function PackSwitch({ p, onToggle }) {
  if (!p.toggleable) {
    return html`<span class="pk-fixed small">${p.enabled ? html`<${Badge} tone="ok">On</${Badge}>` : html`<${Badge} tone="neutral">${p.kind === 'external' ? 'Not loaded' : 'Empty'}</${Badge}>`}
      <span class="faint">${p.base ? 'Always on' : p.kind === 'personal' ? 'Fills from Improvements' : ''}</span></span>`;
  }
  return html`<${Switch} checked=${p.enabled} onChange=${() => onToggle(p)} label=${`${p.title}: ${p.enabled ? 'on' : 'off'}. ${p.enabled ? 'Turn off' : 'Turn on'} with a preview first`} />`;
}

function PackCard({ p, i, onToggle }) {
  return html`<article class=${`pk-card lively-card ${p.enabled ? 'is-on' : ''} settle-in`} data-k=${String(Math.min(i, 7))} aria-labelledby=${`pk-${p.name}`}>
    <div class="pk-card-top">
      <${PackArt} name=${p.name} layer=${p.layerId} stones=${p.stones} />
      <div class="pk-card-tags">
        ${p.layer ? html`<span class="pk-layer">${p.layer}</span>` : null}
        ${p.update && p.update.available ? html`<${Badge} tone=${p.update.major ? 'warn' : 'info'} icon="arrowUp">Update</${Badge}>` : null}
        ${p.problems && p.problems.length ? html`<${Badge} tone="warn">Not loaded</${Badge}>` : null}
      </div>
    </div>
    <h2 class="pk-card-title" id=${`pk-${p.name}`}><a class="pk-card-link" href=${href('packs', p.name)}>${p.title}</a></h2>
    <p class="pk-card-meta small faint"><code>${p.name}</code>${p.version ? html` · v${p.version}` : null}${p.words !== null && p.words !== undefined ? html` · <span class="num">+${fmtInt(p.words)}</span> always-loaded words` : null}</p>
    <p class="pk-card-blurb muted">${p.blurb}</p>
    <${Counts} c=${p.counts} />
    <div class="pk-card-foot">
      <${PackSwitch} p=${p} onToggle=${onToggle} />
      <a class="btn btn-ghost btn-sm pk-open" href=${href('packs', p.name)} aria-label=${`Open ${p.title}`}><span>Open</span><${Icon} name="arrowRight" size=${14} /></a>
    </div>
  </article>`;
}

function AgentRow({ a, p, canSwitch, onAgent }) {
  const off = a.off;
  return html`<li class=${`pk-agent ${off ? 'is-off' : ''}`}>
    <div class="pk-agent-text">
      <p class="pk-agent-name"><code>${a.name}</code>${a.tier ? html`<${Badge} tone="neutral">${a.tier}</${Badge}>` : null}${off ? html`<span class="tag is-dashed">Off</span>` : null}</p>
      ${a.text ? html`<p class="pk-agent-line muted small">${a.text}</p>` : null}
      ${a.lock ? html`<p class="pk-agent-lock faint small"><${Icon} name="shield" size=${12} /><span>${a.lock.text}</span></p>` : null}
    </div>
    <div class="pk-agent-ctl">
      ${a.lock && !off ? html`<span class="pk-agent-kept small faint" title=${a.lock.text}>Always with the pack</span>`
        : canSwitch ? html`<${Switch} checked=${!off} onChange=${() => onAgent(p, a)} label=${`${a.name}: ${off ? 'off' : 'on'}. ${off ? 'Turn on' : 'Turn off'} with a preview first`} />`
          : null}
    </div>
  </li>`;
}

function Group({ title, items, code = true }) {
  if (!items || !items.length) return null;
  return html`<section class="pk-group" aria-label=${title}>
    <h3 class="sub-head">${title} <span class="faint num">${items.length}</span></h3>
    <ul class="pk-items">${items.map((it) => html`<li key=${it.name}>
      <span class="pk-item-name">${code ? html`<code>${it.name}</code>` : it.name}${it.badge ? html` <${Badge} tone="neutral">${it.badge}</${Badge}>` : null}</span>
      ${it.text ? html`<span class="pk-item-text muted small">${it.text}</span>` : null}
    </li>`)}</ul>
  </section>`;
}

function PackDetail({ p, onToggle, onAgent, onSource }) {
  const c = p.contents;
  const groups = c ? Object.fromEntries(c.groups.map((g) => [g.id, g.items])) : {};
  const canSwitch = p.kind !== 'personal' && !p.base;
  const switchable = c ? c.agents.filter((a) => !a.lock).length : 0;
  return html`<div class="pk-detail fade-in">
    <a class="pk-back link-btn small" href=${href('packs')}><${Icon} name="arrowLeft" size=${14} /><span>All packs</span></a>
    <header class="pk-hero lively-card">
      <${PackArt} name=${p.name} layer=${p.layerId} stones=${p.stones} size=${128} />
      <div class="pk-hero-text">
        <p class="pk-hero-tags">${p.layer ? html`<span class="pk-layer">${p.layer}</span>` : null}<code>${p.name}</code>${p.version ? html`<span class="faint num">v${p.version}</span>` : null}</p>
        <h1 class="pk-hero-title">${p.title}</h1>
        <p class="lede">${p.blurb}</p>
        <dl class="pk-hero-facts">
          <div><dt>Always-loaded words</dt><dd class="num">${p.base ? 'counted in the base' : p.words !== null && p.words !== undefined ? `+${fmtInt(p.words)}` : 'measured after install'}</dd></div>
          ${c ? html`<div><dt>Agents on</dt><dd class="num">${c.counts.agentsOn} of ${c.counts.agents}</dd></div>` : null}
          ${p.kind === 'external' ? html`<div><dt>From</dt><dd><code>${p.source || 'a local folder'}</code>${p.ref ? html` at <code>${p.ref}</code>` : null}</dd></div>` : null}
        </dl>
      </div>
      <div class="pk-hero-ctl"><${PackSwitch} p=${p} onToggle=${onToggle} />
        ${p.kind === 'external' ? html`<div class="pk-hero-source">
          ${p.fromGit ? html`<${Button} size="sm" variant=${p.update && p.update.available ? 'secondary' : 'ghost'} icon="refresh" onClick=${() => onSource('pack-update', p)}>${p.update && p.update.available && p.update.label ? `Update to ${p.update.label}…` : 'Update…'}</${Button}>` : null}
          ${p.enabled ? null : html`<${Button} size="sm" variant="ghost" icon="minus" onClick=${() => onSource('pack-remove', p)}>Remove…</${Button}>`}
        </div>` : null}
      </div>
    </header>
    ${p.offWarning && p.enabled ? html`<p class="pk-warn small muted"><${Icon} name="info" size=${14} /><span>${p.offWarning}</span></p>` : null}
    ${c && c.problems.length ? html`<p class="pk-warn small"><${Badge} tone="warn">Check</${Badge}><span>${c.problems.join('; ')}</span></p>` : null}
    ${!c ? html`<${EmptyState} compact icon="spark" title="Your accepted improvements" body="This pack fills with the rules and skills you accept from the coach. Revert one in Improvements." action=${{ label: 'Open Improvements', href: href('improvements') }} />` : html`
    <div class="pk-detail-grid">
      <section class="card pk-agents" aria-labelledby="pk-agents-h">
        <div class="card-pad">
          <h2 id="pk-agents-h" class="card-title">Agents</h2>
          <p class="small muted">${!c.agents.length ? 'This pack adds no agent.'
            : !canSwitch ? 'The base of the team: these agents are always there.'
              : switchable ? `Turn off an agent you do not need: the rest of the pack stays. ${p.enabled ? 'Your tools follow at once.' : 'It applies when the pack is on.'}`
                : 'Each agent here is part of how the coordinator works, so they come with the pack together.'}</p>
          ${c.agents.length ? html`<ul class="pk-agent-list">${c.agents.map((a) => html`<${AgentRow} key=${a.name} a=${a} p=${p} canSwitch=${canSwitch} onAgent=${onAgent} />`)}</ul>` : null}
        </div>
      </section>
      <div class="pk-side">
        <${Group} title="Skills" items=${groups.skills} />
        <${Group} title="Coordinator modes" items=${groups.modes} />
        <${Group} title="MCP servers" items=${groups.mcp} />
        <${Group} title="Also" items=${groups.other} code=${false} />
        <${Group} title="Needs" items=${groups.needs} code=${false} />
      </div>
    </div>`}
    <p class="faint small pk-cli">Same from a terminal: <${CommandHint} cmd=${`cairn pack info ${p.name}`} /></p>
  </div>`;
}

export function PacksScreen({ route }) {
  const on = useFeature('packs');
  const res = useResource('/api/install');
  const [request, setRequest] = useState(null);
  const [sourceRequest, setSourceRequest] = useState(null);
  const [checking, setChecking] = useState(false);
  const query = (route && route.query) || {};
  const [filter, setFilter] = useState(PACK_FILTERS.includes(query.show) ? query.show : 'all');
  const mock = apiMode().mode === 'mock';
  const name = route && route.params && route.params.id;
  useEffect(() => { document.title = 'Packs · Cairn'; }, []);
  if (!on) return html`<${FeatureOff} />`;
  if (res.status === 'loading' || res.status === 'idle') return html`<${Loading} />`;
  if (res.status === 'error') return html`<div class="page page-packs"><${PageHeader} title="Packs" /><${ErrorState} error=${res.error} onRetry=${res.reload} what="your packs" /></div>`;

  const m = setupModel(res.data, { notes: (res.env && res.env.notes) || [] });
  const v = packsView(m.packs);

  const onToggle = (p) => {
    const turnOn = !p.enabled;
    const packsAfter = m.packs.filter((x) => x.kind === 'shipped' && (x.name === p.name ? turnOn : x.enabled)).map((x) => x.name);
    setRequest({ key: Date.now(), action: turnOn ? 'pack-enable' : 'pack-disable', params: { name: p.name }, pack: p, packsAfter,
      title: `${turnOn ? 'Turn on' : 'Turn off'} ${p.title}`, verb: turnOn ? 'Turn on and install' : 'Turn off and install', tone: turnOn ? 'primary' : 'danger' });
  };
  const onApplied = (req, data) => {
    setRequest(null);
    if (mock) recordInstallMock((e) => mockAfterPack(e, req.params.name, req.action === 'pack-enable'));
    invalidate('/api/');
    const t = resultSetup(req.action, data, {});
    toast({ tone: t.tone, title: t.title, body: t.body, timeout: 9000 });
  };
  const onAgent = (p, a) => {
    const enabled = a.off;
    confirmAction({ action: 'pack-agent', params: { pack: p.name, agent: a.name, enabled }, title: `${enabled ? 'Turn on' : 'Turn off'} ${a.name}`,
      verb: enabled ? 'Turn on' : 'Turn off', tone: enabled ? 'primary' : 'danger', invalidates: ['/api/'],
      done: () => { if (mock) recordInstallMock((e) => mockAfterAgent(e, p.name, a.name, enabled)); } });
  };
  const onSource = (kind, p) => setSourceRequest({ key: Date.now(), action: kind, pack: p });
  const onSourceApplied = (req, data) => {
    setSourceRequest(null);
    invalidate('/api/');
    const t = packSourceResult(req.action, data);
    toast({ tone: mock ? 'info' : t.tone, title: t.title, body: mock ? 'Sample data: nothing was fetched or written.' : t.body, timeout: 9000 });
  };
  const runCheck = async () => {
    setChecking(true);
    try {
      const env = await postAction('pack-check', {});
      invalidate('/api/install');
      const r = (env.data && env.data.result) || {};
      toast({ tone: r.failed ? 'warn' : 'ok', title: r.available ? plural(r.available, 'pack update') + ' available' : 'Your packs are up to date', timeout: 8000 });
    } catch (err) {
      toast({ tone: 'error', title: 'The update check did not run', body: err.message, timeout: 9000 });
    } finally { setChecking(false); }
  };
  const dialogs = html`<${SetupPreviewDialog} request=${request} onClose=${() => setRequest(null)} onApplied=${onApplied} />
    <${PackSourceDialog} request=${sourceRequest} onClose=${() => setSourceRequest(null)} onApplied=${onSourceApplied} />`;

  if (name) {
    const p = v.packs.find((x) => x.name === name);
    return html`<div class="page page-packs">
      ${p ? html`<${PackDetail} p=${p} onToggle=${onToggle} onAgent=${onAgent} onSource=${onSource} />`
        : html`<${EmptyState} icon="pack" title=${`No pack called ${name}`} body="It may have been removed, or the address is from another laptop." action=${{ label: 'All packs', href: href('packs') }} />`}
      ${dialogs}
    </div>`;
  }

  const shown = packFilter(v.packs, filter);
  return html`<div class="page page-packs">
    <${PageHeader} title="Packs"
      lede="A pack is a set of agents, skills and rules for your AI tools. Turn on the packs you use, and inside a pack, only the agents you want."
      actions=${html`${v.fromGit ? html`<${Button} variant="ghost" icon="refresh" busy=${checking} onClick=${runCheck}>Check for updates</${Button}>` : null}
        <${Button} variant="primary" icon="plus" className="magnetic" onClick=${() => onSource('pack-add', null)}>Add a pack…</${Button}>`} />
    <${StatStrip} label="Packs at a glance" items=${v.stats} />
    <div class="pk-toolbar">
      <${Segmented} size="sm" label="Show" value=${filter} onChange=${setFilter} options=${v.filters} />
      <span class="faint small">Every switch shows what changes first. A backup is kept.</span>
    </div>
    ${shown.length ? html`<div class="pk-grid">${shown.map((p, i) => html`<${PackCard} key=${p.name} p=${p} i=${i} onToggle=${onToggle} />`)}</div>`
      : html`<${EmptyState} compact icon="pack" title="No pack here" body="Nothing matches this filter." action=${{ label: 'Show all packs', onClick: () => setFilter('all') }} />`}
    ${dialogs}
  </div>`;
}
