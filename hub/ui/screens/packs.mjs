// Packs: the flagship of Cairn's personalisation, on its own screen. The overview shows every
// pack as a card (its own cairn of stones, what it holds, a switch); #/packs/<name> opens one pack: each agent
// with its own switch, then skills, modes, MCP servers, brand, models, rules and what it needs. Every part opens
// in the side panel (components/pack-part.mjs) to show what is inside. Reads /api/install through
// lib/model-setup.mjs (the same pack model as Setup); every change previews first.
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { useAsk, useResource, invalidate } from '../lib/hooks.mjs';
import { action as postAction, apiMode, recordInstallMock, setMockOverride } from '../lib/api.mjs';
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
import { thing } from '../lib/things.mjs';
import { packThing, partThing } from '../components/thing-kinds.mjs';
import { openPackPart } from '../components/pack-part.mjs';

// While optional modules are switched off every pack is whole (the server sends no choice then; the sample always has one).
function withoutChoice(d) {
  const packs = d && d.packs;
  return packs && Array.isArray(packs.available) ? { ...d, packs: { ...packs, available: packs.available.map(({ choice: _choice, ...p }) => p) } } : d;
}

// Sample data: the same for the optional modules.
function mockAfterModules(env, pack, next) {
  const d = JSON.parse(JSON.stringify(env.data || env));
  const choice = (((d.packs && d.packs.available) || []).find((p) => p.name === pack) || {}).choice;
  if (choice) {
    choice.modules = choice.modules.map((m) => ({ ...m, on: next.profile === 'default' ? m.default : next.on(m), chosen: next.profile !== 'default' }));
    const on = choice.modules.filter((m) => m.on).map((m) => m.id).join();
    choice.profile = (choice.profiles.find((x) => choice.modules.filter((m) => x.modules.includes(m.id)).map((m) => m.id).join() === on) || {}).id || null;
  }
  return env.data ? { ...env, data: d } : d;
}

// Sample data: an agent switched in a preview is replayed onto the mock install, so the screen follows.
function mockAfterAgent(env, pack, agent, enabled) {
  const d = JSON.parse(JSON.stringify(env.data || env));
  for (const p of (d.packs && d.packs.available) || []) {
    if (p.name !== pack || !p.contents) continue;
    p.contents.agents = p.contents.agents.map((a) => (a.name === agent ? { ...a, off: !enabled } : a));
  }
  return env.data ? { ...env, data: d } : d;
}

// The same choice on the sample team, so Team follows the switch as it does on real data.
const mockOff = new Map();
function mockTeamAfterAgent(pack, agent, enabled) {
  mockOff.set(`${pack}/${agent}`, { pack, name: agent, off: !enabled });
  setMockOverride('agents', (env) => {
    const off = [...mockOff.values()].filter((x) => x.off);
    return { ...env, data: { ...env.data, turnedOff: off.map(({ pack: p, name }) => ({ name, pack: p })),
      agents: env.data.agents.filter((a) => !off.some((x) => x.pack === a.pack && x.name === a.name)) } };
  });
}

function Loading() {
  return html`<div class="page page-packs" aria-busy="true">
    <${PageHeader} title="Packs"><${Skeleton} lines=${1} label="Loading your packs" /></${PageHeader}>
    <div class="pk-grid">${[0, 1, 2, 3, 4, 5].map((i) => html`<div key=${i} class="pk-card is-skel"><${Skeleton} lines=${5} /></div>`)}</div>
  </div>`;
}

/** The small counts row of a card: agents (on of all), skills, modes, MCP servers, recipes. */
function Counts({ c }) {
  if (!c) return html`<p class="pk-counts faint small">Holds what you accept in Improvements.</p>`;
  const items = [
    c.agents ? { icon: 'team', text: c.agentsOn === c.agents ? plural(c.agents, 'agent') : `${c.agentsOn} of ${plural(c.agents, 'agent')}` } : null,
    c.skills ? { icon: 'spark', text: plural(c.skills, 'skill') } : null,
    c.modes ? { icon: 'route', text: plural(c.modes, 'mode') } : null,
    c.mcp ? { icon: 'terminal', text: plural(c.mcp, 'MCP server') } : null,
    c.recipes ? { icon: 'check', text: plural(c.recipes, 'recipe') } : null,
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

function PackCard({ p, i, onToggle, packs }) {
  return html`<article class=${`pk-card lively-card ${p.enabled ? 'is-on' : ''} settle-in`} data-k=${String(Math.min(i, 7))} aria-labelledby=${`pk-${p.name}`} data-morph-group ...${thing('pack', p.name, () => packThing(p, { onToggle, packs, art: html`<${PackArt} name=${p.name} layer=${p.layerId} stones=${p.stones} size=${52} />` }))}>
    <div class="pk-card-top">
      <span class="pk-card-art" data-morph=${`pack:${p.name}`}><${PackArt} name=${p.name} layer=${p.layerId} stones=${p.stones} /></span>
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

function AgentRow({ a, p, canSwitch: can, onAgent }) {
  const off = a.off || !!a.out;
  // An agent of a module that is off comes back with its module, not on its own.
  const canSwitch = can && !a.out;
  const item = { ...a, open: { kind: 'agent', name: a.name } };
  const open = () => openPackPart(p, item);
  const flips = canSwitch && !(a.lock && !off);
  return html`<li class=${`pk-agent ${off ? 'is-off' : ''}`} ...${thing('pack-agent', `${p.name}/${a.name}`, () => partThing(p, item, { open, flip: flips ? () => onAgent(p, a) : null }))}>
    <button type="button" class="pk-open-row pk-agent-text" aria-haspopup="dialog" onClick=${open}>
      <span class="pk-agent-name"><code>${a.name}</code>${a.tier ? html`<${Badge} tone="neutral">${a.tier}</${Badge}>` : null}${off ? html`<span class="tag is-dashed">${a.out ? `Off with ${a.out}` : 'Off'}</span>` : null}<${Icon} name="chevronRight" size=${14} /></span>
      ${a.text ? html`<span class="pk-agent-line muted small">${a.text}</span>` : null}
      ${a.lock ? html`<span class="pk-agent-lock faint small"><${Icon} name="shield" size=${12} /><span>${a.lock.text}</span></span>` : null}
    </button>
    <div class="pk-agent-ctl">
      ${a.lock && !off ? html`<span class="pk-agent-kept small faint" title=${a.lock.text}>Always on</span>`
        : canSwitch ? html`<${Switch} checked=${!off} onChange=${() => onAgent(p, a)} label=${`${a.name}: ${off ? 'off' : 'on'}. ${off ? 'Turn on' : 'Turn off'} with a preview first`} />`
          : null}
    </div>
  </li>`;
}

// One kind of thing a pack holds, as a card of rows. A row with something inside is a button that opens it.
function Group({ g, p }) {
  return html`<section class="card pk-group" aria-labelledby=${`pk-g-${g.id}`}>
    <header class="card-head"><h2 class="card-title" id=${`pk-g-${g.id}`}>${g.title} <span class="card-count">${g.items.length}</span></h2></header>
    <ul class="pk-items">${g.items.map((it) => {
      const body = html`<span class="pk-item-name">${g.plain ? it.name : html`<code>${it.name}</code>`}${it.badge ? html` <${Badge} tone="neutral">${it.badge}</${Badge}>` : null}${it.out ? html`<span class="tag is-dashed">Off with ${it.out}</span>` : null}${it.open ? html`<${Icon} name="chevronRight" size=${14} />` : null}</span>
        ${it.text ? html`<span class="pk-item-text muted small">${it.text}</span>` : null}`;
      return html`<li key=${`${it.name} ${it.open ? it.open.name : ''}`} class=${it.out ? 'is-off' : ''}>${it.open
        ? html`<button type="button" class="pk-open-row" aria-haspopup="dialog" ...${thing(`pack-${it.open.kind}`, `${p.name}/${it.open.name}`, () => partThing(p, it, { open: () => openPackPart(p, it) }))} onClick=${() => openPackPart(p, it)}>${body}</button>`
        : html`<div class="pk-item">${body}</div>`}</li>`;
    })}</ul>
  </section>`;
}

// The optional parts of a pack: a profile to choose them in one go, then one switch each.
function Modules({ p, onModule, onProfile }) {
  const { modules, profiles, on, chosen } = p.modules;
  return html`<section class="card pk-modules" aria-labelledby="pk-modules-h">
    <header class="card-head"><h2 id="pk-modules-h" class="card-title">Take only what you need <span class="card-count">${on} of ${modules.length} on</span></h2></header>
    <div class="card-pad">
      <p class="small muted">This pack comes in parts. Turn off a part you do not use and its agents, skills and tools leave together, with their words. Everything else in the pack is always there.</p>
      ${profiles.length ? html`<div class="pk-profiles" role="group" aria-label="Choose for a role">
        <span class="small faint">Choose for a role</span>
        ${profiles.map((x) => html`<button key=${x.id} type="button" class="pk-profile" aria-pressed=${x.on ? 'true' : 'false'} title=${x.text || undefined} onClick=${() => (x.on ? null : onProfile(p, x))}>${x.on ? html`<${Icon} name="check" size=${13} />` : null}<span>${x.title}</span></button>`)}
        ${chosen ? html`<button type="button" class="link-btn small" onClick=${() => onProfile(p, { id: 'default', title: 'What the author proposes' })}>Back to what the author proposes</button>` : null}
      </div>` : null}
      <ul class="pk-module-list">${modules.map((m) => html`<li key=${m.id} class=${`pk-module ${m.on ? '' : 'is-off'}`}>
        <div class="pk-module-text">
          <p class="pk-module-name">${m.title}${m.on ? null : html`<span class="tag is-dashed">Off</span>`}</p>
          <p class="small muted">${m.text}</p>
          <p class="small faint">${m.brings}${m.words ? html` · <span class="num">+${fmtInt(m.words)}</span> words in every message` : null}</p>
          ${m.needed ? html`<p class="pk-agent-lock faint small"><${Icon} name="shield" size=${12} /><span>${m.needed}</span></p>` : null}
        </div>
        <div class="pk-agent-ctl">${m.needed && m.on ? html`<span class="pk-agent-kept small faint" title=${m.needed}>Needed</span>`
          : html`<${Switch} checked=${m.on} onChange=${() => onModule(p, m)} label=${`${m.title}: ${m.on ? 'on' : 'off'}. ${m.on ? 'Turn off' : 'Turn on'} with a preview first`} />`}</div>
      </li>`)}</ul>
    </div>
  </section>`;
}

function PackDetail({ p, onToggle, onAgent, onSource, onModule, onProfile }) {
  const c = p.contents;
  const groups = c ? c.groups.filter((g) => g.id !== 'agents') : [];
  const canSwitch = p.kind !== 'personal';
  const switchable = c ? c.agents.filter((a) => !a.lock).length : 0;
  return html`<div class="pk-detail fade-in" data-morph-group>
    <a class="pk-back link-btn small" href=${href('packs')}><${Icon} name="arrowLeft" size=${14} /><span>All packs</span></a>
    <header class="pk-hero lively-card">
      <span class="pk-hero-art" data-morph=${`pack:${p.name}`}><${PackArt} name=${p.name} layer=${p.layerId} stones=${p.stones} size=${128} /></span>
      <div class="pk-hero-text">
        <p class="pk-hero-tags">${p.layer ? html`<span class="pk-layer">${p.layer}</span>` : null}<code>${p.name}</code>${p.version ? html`<span class="faint num">v${p.version}</span>` : null}</p>
        <h1 class="pk-hero-title">${p.title}</h1>
        <p class="lede">${p.blurb}</p>
        <dl class="pk-hero-facts">
          <div><dt>Always-loaded words</dt><dd class="num">${p.base ? 'counted in the base' : p.words !== null && p.words !== undefined ? `+${fmtInt(p.words)}` : 'measured after install'}</dd></div>
          ${c && c.agents.length ? html`<div><dt>Agents on</dt><dd class="num">${c.counts.agentsOn} of ${c.counts.agents}</dd></div>` : null}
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
    ${p.modules ? html`<${Modules} p=${p} onModule=${onModule} onProfile=${onProfile} />` : null}
    <div class=${`pk-detail-grid ${c.agents.length ? '' : 'is-parts'}`}>
      ${c.agents.length ? html`<section class="card pk-agents" aria-labelledby="pk-agents-h">
        <header class="card-head"><h2 id="pk-agents-h" class="card-title">Agents <span class="card-count">${c.agents.length}</span></h2></header>
        <div class="card-pad">
          <p class="small muted">${switchable ? `Turn off an agent you do not need: the rest of the pack stays. ${p.enabled ? 'Your tools follow at once.' : 'It applies when the pack is on.'}`
            : 'Each agent here is part of how the coordinator works, so they come with the pack together.'}</p>
          <ul class="pk-agent-list">${c.agents.map((a) => html`<${AgentRow} key=${a.name} a=${a} p=${p} canSwitch=${canSwitch} onAgent=${onAgent} />`)}</ul>
        </div>
      </section>` : null}
      <div class="pk-side">${groups.map((g) => html`<${Group} key=${g.id} g=${g} p=${p} />`)}</div>
    </div>`}
    <p class="faint small pk-cli">Same from a terminal: <${CommandHint} cmd=${`cairn pack info ${p.name}`} /></p>
  </div>`;
}

export function PacksScreen({ route }) {
  const res = useResource('/api/install');
  const setup = useAsk();
  const source = useAsk();
  const query = (route && route.query) || {};
  const [filter, setFilter] = useState(PACK_FILTERS.includes(query.show) ? query.show : 'all');
  useEffect(() => { if (PACK_FILTERS.includes(query.show)) setFilter(query.show); }, [query.show]);
  const canModules = useFeature('pack-modules');
  const mock = apiMode().mode === 'mock';
  const name = route && route.params && route.params.id;
  useEffect(() => { document.title = 'Packs · Cairn'; }, []);
  if (res.status === 'loading' || res.status === 'idle') return html`<${Loading} />`;
  if (res.status === 'error') return html`<div class="page page-packs"><${PageHeader} title="Packs" /><${ErrorState} error=${res.error} onRetry=${res.reload} what="your packs" /></div>`;

  const m = setupModel(canModules ? res.data : withoutChoice(res.data), { notes: (res.env && res.env.notes) || [] });
  const v = packsView(m.packs);

  const onToggle = (p) => {
    const turnOn = !p.enabled;
    const packsAfter = m.packs.filter((x) => x.kind === 'shipped' && (x.name === p.name ? turnOn : x.enabled)).map((x) => x.name);
    return setup.ask({ action: turnOn ? 'pack-enable' : 'pack-disable', params: { name: p.name }, pack: p, packsAfter,
      title: `${turnOn ? 'Turn on' : 'Turn off'} ${p.title}`, verb: turnOn ? 'Turn on and install' : 'Turn off and install', tone: turnOn ? 'primary' : 'danger' });
  };
  const onApplied = (req, data) => {
    if (mock) recordInstallMock((e) => mockAfterPack(e, req.params.name, req.action === 'pack-enable'));
    setup.finish(invalidate('/api/'));
    const t = resultSetup(req.action, data, {});
    toast({ tone: t.tone, title: t.title, body: t.body, timeout: 9000 });
  };
  const onAgent = (p, a) => {
    const enabled = a.off;
    return confirmAction({ action: 'pack-agent', params: { pack: p.name, agent: a.name, enabled }, title: `${enabled ? 'Turn on' : 'Turn off'} ${a.name}`,
      verb: enabled ? 'Turn on' : 'Turn off', tone: enabled ? 'primary' : 'danger', invalidates: ['/api/'],
      done: () => {
        if (!mock) return;
        recordInstallMock((e) => mockAfterAgent(e, p.name, a.name, enabled));
        mockTeamAfterAgent(p.name, a.name, enabled);
      } });
  };
  const chooseModules = (p, params, title, on) => confirmAction({ action: 'pack-modules', params: { pack: p.name, ...params }, title, verb: 'Apply', tone: 'primary', invalidates: ['/api/'],
    done: () => { if (mock) recordInstallMock((e) => mockAfterModules(e, p.name, { profile: params.profile, on })); } });
  const onModule = (p, x) => chooseModules(p, { module: x.id, enabled: !x.on }, `${x.on ? 'Turn off' : 'Turn on'} ${x.title}`, (m) => (m.id === x.id ? !x.on : m.on));
  const onProfile = (p, x) => {
    const wanted = ((((res.data.packs || {}).available || []).find((row) => row.name === p.name) || {}).choice || { profiles: [] }).profiles.find((row) => row.id === x.id);
    return chooseModules(p, { profile: x.id }, `Choose “${x.title}”`, (m) => !!wanted && wanted.modules.includes(m.id));
  };
  const onSource = (kind, p) => source.ask({ action: kind, pack: p });
  const onSourceApplied = (req, data) => {
    source.finish(invalidate('/api/'));
    const t = packSourceResult(req.action, data);
    toast({ tone: mock ? 'info' : t.tone, title: t.title, body: mock ? 'Sample data: nothing was fetched or written.' : t.body, timeout: 9000 });
  };
  const runCheck = async () => {
    try {
      const env = await postAction('pack-check', {});
      await invalidate('/api/install');
      const r = (env.data && env.data.result) || {};
      toast({ tone: r.failed ? 'warn' : 'ok', title: r.available ? plural(r.available, 'pack update') + ' available' : 'Your packs are up to date', timeout: 8000 });
    } catch (err) {
      toast({ tone: 'error', title: 'The update check did not run', body: err.message, timeout: 9000 });
    }
  };
  const dialogs = html`<${SetupPreviewDialog} request=${setup.request} onClose=${setup.close} onApplied=${onApplied} />
    <${PackSourceDialog} request=${source.request} onClose=${source.close} onApplied=${onSourceApplied} />`;

  if (name) {
    const p = v.packs.find((x) => x.name === name);
    return html`<div class="page page-packs">
      ${p ? html`<${PackDetail} p=${p} onToggle=${onToggle} onAgent=${onAgent} onSource=${onSource} onModule=${onModule} onProfile=${onProfile} />`
        : html`<${EmptyState} icon="pack" title=${`No pack called ${name}`} body="It may have been removed, or the address is from another laptop." action=${{ label: 'All packs', href: href('packs') }} />`}
      ${dialogs}
    </div>`;
  }

  const shown = packFilter(v.packs, filter);
  return html`<div class="page page-packs">
    <${PageHeader} title="Packs"
      lede="A pack is a set of agents, skills and rules for your AI tools. Turn on the packs you use, and inside a pack, only the agents you want."
      actions=${html`${v.fromGit ? html`<${Button} variant="ghost" icon="refresh" onClick=${runCheck}>Check for updates</${Button}>` : null}
        <${Button} variant="primary" icon="plus" className="magnetic" onClick=${() => onSource('pack-add', null)}>Add a pack…</${Button}>`} />
    <${StatStrip} label="Packs at a glance" items=${v.stats} />
    <div class="pk-toolbar">
      <${Segmented} size="sm" label="Show" value=${filter} onChange=${setFilter} options=${v.filters} />
      <span class="faint small">Every switch shows what changes first. A backup is kept.</span>
    </div>
    ${shown.length ? html`<div class="pk-grid">${shown.map((p, i) => html`<${PackCard} key=${p.name} p=${p} i=${i} onToggle=${onToggle} packs=${shown} />`)}</div>`
      : html`<${EmptyState} compact icon="pack" title="No pack here" body="Nothing matches this filter." action=${{ label: 'Show all packs', onClick: () => setFilter('all') }} />`}
    ${dialogs}
  </div>`;
}
