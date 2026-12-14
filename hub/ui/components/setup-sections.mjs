// Setup sections: Your tools, Packs, Health, Always-loaded budget, Updates. Each takes the setupModel()
// slice it draws (lib/model-setup.mjs) and callbacks; none reads raw API fields.
import { html } from '../vendor/preact-htm.mjs';
import { fmtInt, plural, plainNote } from '../lib/format.mjs';
import { href } from '../lib/router.mjs';
import { openDrawer } from '../lib/ui.mjs';
import { Card } from './card.mjs';
import { Badge } from './badge.mjs';
import { Button, CommandHint } from './controls.mjs';
import { EmptyState } from './states.mjs';
import { Icon } from './icons.mjs';

const CHECK = {
  ok: { tone: 'ok', word: 'OK' }, warn: { tone: 'warn', word: 'Check' }, error: { tone: 'error', word: 'Problem' }, info: { tone: 'info', word: 'Optional' },
};

/* ---------- Your tools ---------- */

const KIND_TITLE = { agents: 'Agents', skills: 'Skills', instructions: 'Instructions and steering', mcp: 'MCP server', hooks: 'Hooks' };

export function toolDrawer(t) {
  const byKind = Object.entries(t.files.reduce((acc, f) => { (acc[f.kind] = acc[f.kind] || []).push(f); return acc; }, {}));
  openDrawer({
    title: `Start with ${t.name}`,
    subtitle: t.shares ? `${t.also} · reads ~/.copilot` : `${t.also} · ${t.home}`,
    render: () => html`<div class="stack tool-drawer">
      <ol class="tool-steps">${t.start.map((s, i) => html`<li><span class="tool-step-n num" aria-hidden="true">${i + 1}</span><p>${s}</p></li>`)}</ol>
      ${t.tip ? html`<p class="tool-tip"><${Icon} name="info" size=${14} /><span>${t.tip}</span></p>` : null}
      ${t.drifted.length ? html`<div><h3 class="sub-head">Changed since the last install</h3>
        <ul class="path-list">${t.drifted.map((f) => html`<li><${Badge} tone="warn">${f.status}</${Badge}><code>${f.path}</code></li>`)}</ul></div>` : null}
      ${t.shares ? html`<p class="muted">VS Code loads the agents, skills and MCP server Cairn writes for the Copilot app. Nothing VS Code-specific is written.</p>`
        : byKind.length ? html`<div><h3 class="sub-head">${t.configured ? 'What Cairn installed' : 'What the install adds'}</h3>
          ${byKind.map(([kind, list]) => html`<details class="tool-kind">
            <summary><${Icon} name="chevronRight" size=${14} /><span>${KIND_TITLE[kind] || kind}</span><span class="num faint">${list.length}</span></summary>
            <ul class="path-list">${list.map((f) => html`<li><code>${f.path}</code></li>`)}</ul>
          </details>`)}</div>` : null}
      <${CommandHint} cmd="cairn doctor" />
    </div>`,
  });
}

function ToolRow({ t, onInstall }) {
  // Installing is one action for every tool (the page header or the checklist); a row offers only what is specific to it.
  const action = t.state === 'changed' ? { label: 'Repair…' } : t.state === 'outdated' ? { label: 'Update…' } : null;
  const inventory = t.shares
    ? html`<span class="muted">Uses the same files as the Copilot app</span>`
    : t.items.length ? html`<span class="tool-items">${t.items.map((x) => html`<span class="tool-item"><span class="num">${fmtInt(x.count)}</span> ${x.label}</span>`)}</span>` : html`<span class="faint">Nothing to install for this tool</span>`;
  return html`<li class=${`tool-row state-${t.state}`}>
    <span class="tool-node" aria-hidden="true">${t.state === 'ready' ? html`<${Icon} name="check" size=${14} />` : null}</span>
    <div class="tool-id">
      <h3>${t.name}${t.lead ? html` <${Badge} tone="info" title="Cairn leads with this tool: its credits come first on Home and Usage">Main tool</${Badge}>` : null}</h3>
      <p class="faint small">${t.also} · <code>${t.shares ? '~/.copilot (shared)' : t.files === 'copilot' ? '~/.copilot' : t.home}</code></p>
    </div>
    <div class="tool-status"><${Badge} tone=${t.tone}>${t.word}</${Badge}></div>
    <div class="tool-what">
      <p class="tool-what-label faint small">${t.state === 'absent' ? 'Not found' : t.configured ? 'Installed' : 'Install adds'}</p>
      ${t.state === 'absent' ? html`<span class="muted">Install ${t.name}, then check again.</span>` : inventory}
      ${t.renderError ? html`<p class="small tone-warn">Could not prepare its files: ${t.renderError}</p>` : null}
    </div>
    <div class="tool-start">
      <p class="tool-what-label faint small">Start</p>
      <p class="small">New session, pick <code class="tool-agent">${t.agent}</code></p>
    </div>
    <div class="tool-actions">
      ${action ? html`<${Button} size="sm" variant="secondary" onClick=${onInstall}>${action.label}</${Button}>` : null}
      <${Button} size="sm" variant="ghost" iconRight="arrowRight" onClick=${() => toolDrawer(t)} aria-label=${`How to start with ${t.name}`}>How to start</${Button}>
    </div>
  </li>`;
}

export function ToolsCard({ m, env, onInstall }) {
  // Only the tools really on this laptop (the tool itself was found, not Cairn's files); the others
  // fold into one line, so nobody is told to start a tool they do not have.
  const shown = m.shownTools || m.tools;
  const absent = m.absentTools || [];
  const ready = shown.filter((t) => t.state === 'ready').length;
  const none = shown.length === 0;
  const leftover = absent.filter((t) => t.leftover);
  return html`<${Card} id="setup-tools" title="Your tools" count=${none ? null : `${ready} of ${shown.length} ready`} generatedAt=${env.generatedAt} staleAfter=${60} source="cairn doctor --json">
    ${none ? html`<${EmptyState} compact icon="search" title="No AI tool found on this laptop"
      body="Cairn works inside Claude Code, the GitHub Copilot app, VS Code or Kiro. Install one of them, then check your setup again." />` : null}
    ${shown.length ? html`<ul class="tool-list">${shown.map((t) => html`<${ToolRow} key=${t.id} t=${t} onInstall=${onInstall} />`)}</ul>` : null}
    ${absent.length ? html`<details class="tool-kind tools-absent">
      <summary class="faint small"><${Icon} name="chevronRight" size=${14} /><span>${m.absentText || `${plural(absent.length, 'tool')} not on this laptop`}</span></summary>
      <p class="faint small">Cairn looks for each tool's own program (on PATH, in its install folder, the Start menu or the installed programs), not for the files Cairn writes. Install one and choose Check again: it shows up here.</p>
      ${leftover.length ? html`<p class="faint small">Cairn's files for ${leftover.map((t) => t.name).join(' and ')} are still in your profile from an earlier install. They do nothing without the tool; <code>cairn rollback</code> removes them.</p>` : null}
    </details>` : null}
  </${Card}>`;
}

/* ---------- Packs ---------- */

// Where a pack you added comes from, its pin, and what can be done with it.
function PackSource({ p, onSource }) {
  return html`<div class="pack-source small">
    <p class="pack-origin"><${Icon} name="external" size=${12} /><span>From ${p.fromGit ? html`<code>${p.source}</code>` : (p.source || 'an unknown source')}${p.ref ? html` at <code>${p.ref}</code>` : null}${p.commit ? html` <span class="faint">(commit <code>${p.commit}</code>)</span>` : null}</span></p>
    ${p.problems.length ? html`<p class="pack-problem"><${Badge} tone="warn">Not loaded</${Badge}><span>${p.problems.join(', ')}: update it to check and pin it again, or remove it.</span></p>` : null}
    ${p.update && p.update.available ? html`<p class="pack-update"><${Badge} tone=${p.update.major ? 'warn' : 'info'}>Update available</${Badge}><span>${p.update.label ? html`<code>${p.update.label}</code>` : 'A newer version'}${p.update.major ? ' is a new major version: read its changelog first.' : ' is ready. Updating checks it and pins it again.'}</span></p>`
      : p.update && p.update.error ? html`<p class="pack-update faint">Could not check for updates: ${p.update.error}</p>`
      : p.update ? html`<p class="pack-update faint">Up to date when last checked.</p>` : null}
    <p class="pack-source-actions">
      ${p.fromGit ? html`<${Button} size="sm" variant=${p.update && p.update.available ? 'secondary' : 'ghost'} icon="refresh" onClick=${() => onSource('pack-update', p)}>${p.update && p.update.available && p.update.label ? `Update to ${p.update.label}…` : 'Update…'}</${Button}>` : null}
      ${p.enabled ? html`<span class="faint">Turn it off to remove it.</span>`
        : html`<${Button} size="sm" variant="ghost" icon="minus" onClick=${() => onSource('pack-remove', p)}>Remove…</${Button}>`}
    </p>
  </div>`;
}

// A pack's drop-down: what it would add to your tools, readable before the switch is turned on.
function PackContents({ p }) {
  const c = p.contents;
  if (!c) return null;
  return html`<details class="pack-contents">
    <summary class="small"><span class="pack-contents-label">${p.enabled ? 'What it adds' : 'What it would add'}</span><span class="faint">${c.summary}</span></summary>
    <div class="pack-contents-body">
      ${c.groups.map((g) => html`<section key=${g.id} class=${`pack-group pack-group-${g.id}`} aria-label=${g.title}>
        <h4 class="pack-group-title">${g.title}</h4>
        <ul class="pack-items">${g.items.map((it) => html`<li key=${it.name}>
          <span class="pack-item-name">${g.id === 'agents' || g.id === 'skills' || g.id === 'modes' || g.id === 'mcp' ? html`<code>${it.name}</code>` : it.name}${it.badge ? html` <${Badge} tone="neutral">${it.badge}</${Badge}>` : null}</span>
          ${it.text ? html`<span class="pack-item-text muted">${it.text}</span>` : null}
        </li>`)}</ul>
      </section>`)}
      ${c.empty ? html`<p class="faint small">Nothing your tools would load.</p>` : null}
      ${c.problems.length ? html`<p class="pack-problem small"><${Badge} tone="warn">Check</${Badge}><span>${c.problems.join('; ')}</span></p>` : null}
    </div>
  </details>`;
}

function PackRow({ p, onToggle, onSource }) {
  return html`<li class=${`pack-row ${p.enabled ? 'is-on' : ''}`}>
    <div class="pack-main">
      <h3 class="pack-title">${p.title} <code class="pack-code">${p.name}</code>${p.layer ? html`<${Badge} tone="neutral">${p.layer}</${Badge}>` : null}${p.version ? html`<span class="num faint small">v${p.version}</span>` : null}</h3>
      <p class="pack-blurb muted">${p.blurb}</p>
      <p class="pack-meta small">
        ${p.adds.length ? html`<span>Adds ${p.adds.join(', ')}</span>` : html`<span class="faint">Nothing yet. Accept an improvement to fill it.</span>`}
        ${p.base ? html`<span class="faint">Base pack: its words count in the instructions and coordinator</span>`
          : p.words !== null ? html`<span class="faint"><span class="num">+${fmtInt(p.words)}</span> always-loaded words</span>` : null}
      </p>
      <${PackContents} p=${p} />
      ${p.kind === 'external' && onSource ? html`<${PackSource} p=${p} onSource=${onSource} />` : null}
    </div>
    <div class="pack-control">
      ${p.toggleable
        ? html`<button type="button" role="switch" class="switch" aria-checked=${String(p.enabled)} onClick=${() => onToggle(p)}
            aria-label=${`${p.title}: ${p.enabled ? 'on' : 'off'}. ${p.enabled ? 'Turn off' : 'Turn on'} with a preview first`}>
            <span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span>
            <span class="switch-word">${p.enabled ? 'On' : 'Off'}</span>
          </button>`
        : html`<span class="pack-fixed small">${p.enabled ? html`<${Badge} tone="ok">On</${Badge}>` : html`<${Badge} tone="neutral">${p.kind === 'external' ? 'Off' : 'Empty'}</${Badge}>`}
            ${p.kind === 'personal' ? html`<a class="card-link" href=${href('improvements')}>Improvements<${Icon} name="arrowRight" size=${14} /></a>` : p.kind === 'external' ? html`<span class="faint">Update or remove it</span>` : html`<span class="faint">Always on</span>`}</span>`}
    </div>
  </li>`;
}

export function PacksCard({ m, env, onToggle, onSource, onCheck, checking = false }) {
  const on = m.packs.filter((p) => p.enabled).length;
  const fromGit = m.packs.some((p) => p.kind === 'external' && p.fromGit);
  const available = m.packs.filter((p) => p.update && p.update.available).length;
  return html`<${Card} id="setup-packs" title="Packs" count=${available ? `${on} on, ${available} to update` : `${on} on`} generatedAt=${env.generatedAt} staleAfter=${60} source="cairn pack list"
    actions=${onSource ? html`${fromGit && onCheck ? html`<${Button} size="sm" variant="ghost" icon="refresh" busy=${checking} onClick=${onCheck}>Check for updates</${Button}>` : null}<${Button} size="sm" variant="secondary" icon="plus" onClick=${() => onSource('pack-add', null)}>Add a pack…</${Button}>` : null}
    footer=${html`<span class="faint small">Each switch shows the files it changes first. A backup is kept.</span>`}>
    <p class="card-lede muted">A pack is a set of agents, skills and rules. Turn on only what you use: every pack adds words your tools load. A pack kept in its own repository (yours, your team’s) is added with <strong>Add a pack</strong>.</p>
    <ul class="pack-list">${m.packs.map((p) => html`<${PackRow} key=${p.name} p=${p} onToggle=${onToggle} onSource=${onSource} />`)}</ul>
  </${Card}>`;
}

/* ---------- Health ---------- */

function CheckRow({ c, onAction, vaultSlot, showAction = true }) {
  const s = CHECK[c.status] || CHECK.info;
  return html`<li class=${`check-row status-${c.status}`}>
    <span class="check-badge"><${Badge} tone=${s.tone}>${c.word || s.word}</${Badge}></span>
    <div class="check-text">
      <h3>${c.title}</h3>
      <p class="muted small">${c.detail}</p>
      ${c.fix ? html`<p class="check-fix small"><${Icon} name="arrowRight" size=${12} /><span>${c.fix}</span></p>` : null}
      ${c.action === 'vault' && vaultSlot ? vaultSlot : null}
    </div>
    <div class="check-act">
      ${c.action === 'vault' || !showAction ? null : c.action ? html`<${Button} size="sm" variant="secondary" onClick=${() => onAction(c)}>${c.actionLabel || 'Apply to my tools…'}</${Button}>` : null}
      ${c.link ? html`<a class="btn btn-sm btn-secondary" href=${c.link.href}>${c.link.label}</a>` : null}
      ${c.command ? html`<${CommandHint} cmd=${c.command} />` : null}
    </div>
  </li>`;
}

export function HealthCard({ m, env, onAction, onDoctor, doctorBusy, vaultSlot = null, installButtons = true }) {
  const toFix = m.counts.warn + m.counts.error;
  // One install button in the card at most (the first row that needs it); none while the checklist owns the install.
  const firstInstall = installButtons ? (m.checks.find((c) => c.action === 'install') || {}).id : null;
  return html`<${Card} id="setup-health" title="Health" count=${toFix ? `${toFix} to look at` : null} generatedAt=${env.generatedAt} staleAfter=${60} source="cairn doctor --json"
    actions=${html`<${Button} size="sm" variant="ghost" icon="refresh" busy=${doctorBusy} onClick=${onDoctor}>Check again</${Button}>`}>
    ${!m.checks.length ? html`<${EmptyState} compact icon="shield" title="Not checked yet" body="The doctor looks at Node.js, git, your tools, the installed files and the brain folder. It only reads." action=${{ label: 'Check my setup', onClick: onDoctor }} />`
      : html`<ul class="check-rows">${m.checks.map((c) => html`<${CheckRow} key=${c.id} c=${c} onAction=${onAction} vaultSlot=${vaultSlot} showAction=${c.action !== 'install' || c.id === firstInstall} />`)}</ul>`}
    ${m.drift.count ? html`<section class="setup-drift" aria-labelledby="drift-title">
      <h3 id="drift-title" class="sub-head">Changed since the last install</h3>
      <ul class="path-list">${m.drift.files.map((f) => html`<li><${Badge} tone="warn">${f.status}</${Badge}><code>${f.path}</code></li>`)}</ul>
      <p class="small muted"><strong>Repair</strong> writes Cairn’s version again; your copy goes to the backup. <strong>Keep</strong> yours by doing nothing: it stays listed here until the next install.</p>
    </section>` : null}
    ${m.skipped.length ? html`<section class="setup-drift" aria-label="Files the install skips">
      <h3 class="sub-head">The install skips ${plural(m.skipped.length, 'file')}</h3>
      <ul class="path-list">${m.skipped.map((s) => html`<li><code>${s.path}</code><span class="faint small">${s.reason}</span></li>`)}</ul>
    </section>` : null}
    ${m.notes.length ? html`<section class="setup-notes-box" aria-label="Also reported">
      <h3 class="sub-head">Also reported</h3>
      <ul>${m.notes.map((n) => html`<li class="small muted">${plainNote(n)}</li>`)}</ul>
    </section>` : null}
  </${Card}>`;
}

/* ---------- Always-loaded budget ---------- */

// Scale runs to 125% of the limit so the limit tick sits at 80% and overruns stay visible.
function Meter({ words, limit, label }) {
  const max = limit * 1.25;
  const w = Math.max(0, Math.min(100, (words / max) * 100));
  return html`<svg class=${`budget-meter ${words > limit ? 'is-over' : ''}`} viewBox="0 0 100 10" preserveAspectRatio="none" role="img" aria-label=${label}>
    <rect class="budget-meter-track" x="0" y="2" width="100" height="6" rx="0.5" ry="3" />
    <rect class="budget-meter-fill" x="0" y="2" width=${w} height="6" rx="0.5" ry="3" />
    <line class="budget-meter-tick" x1="80" x2="80" y1="0" y2="10" vector-effect="non-scaling-stroke" />
  </svg>`;
}

export function BudgetCard({ m, env }) {
  const b = m.budget;
  return html`<${Card} id="setup-budget" title="Always-loaded words" generatedAt=${env.generatedAt} staleAfter=${60} source="cairn budget --json">
    <p class="card-lede muted">Your tool sends these words with every message, before you type anything. Staying under <span class="num">${fmtInt(b.limit)}</span> keeps each turn cheaper and leaves room for your work.</p>
    ${!b.available ? html`<${EmptyState} compact icon="usage" title="Not measured" body="The budget could not be measured this time. Run cairn budget in a terminal for the reason." />`
      : html`<ul class="budget-rows">${b.rows.map((r) => html`<li class=${`budget-row status-${r.status}`}>
        <div class="budget-head">
          <span class="budget-tool">${r.tool}</span>
          <span class="budget-val"><span class="num">${fmtInt(r.words)}</span><span class="faint"> / <span class="num">${fmtInt(r.limit)}</span> words</span></span>
        </div>
        <${Meter} words=${r.words} limit=${r.limit} label=${`${r.tool}: ${fmtInt(r.words)} of ${fmtInt(r.limit)} always-loaded words`} />
        <p class="budget-parts faint small">${r.status === 'ok' ? null : html`<${Badge} tone="warn">Over the limit</${Badge}> `}${r.parts.map((p) => `${p.label} ${fmtInt(p.words)} of ${fmtInt(p.limit)}`).join(' · ')}</p>
      </li>`)}</ul>
      <p class="faint small">The tick marks the limit. VS Code loads the Copilot files, so it shares the first row.</p>`}
  </${Card}>`;
}

/* ---------- Updates ---------- */

export function UpdatesCard({ u, version, onCheck, busy, onUpdate }) {
  return html`<${Card} id="setup-updates" title="Updates" source="cairn update --check"
    actions=${html`<${Button} size="sm" variant="ghost" icon="refresh" busy=${busy} onClick=${onCheck}>Check for updates</${Button}>`}>
    <div class="update-now">
      <span class="faint small">Installed version</span>
      <span class="update-version num">${version || u.current || '–'}</span>
    </div>
    <div class=${`update-result tone-box-${u.tone}`} role="status" aria-live="polite">
      <p class="update-title">${u.tone === 'ok' ? html`<${Icon} name="check" size=${14} />` : u.tone === 'info' ? html`<${Icon} name="arrowUp" size=${14} />` : html`<${Icon} name="info" size=${14} />`}<span>${u.title}</span></p>
      ${u.body ? html`<p class="small muted">${u.body}</p>` : null}
      ${u.changelog.length ? html`<div class="update-log">${u.changelog.map((c) => html`<div>
        <p class="small"><span class="num">${c.version}</span>${c.date ? html` <span class="faint num">${c.date}</span>` : null}</p>
        <ul>${c.lines.map((l) => html`<li class="small muted">${l}</li>`)}</ul>
      </div>`)}</div>` : null}
      ${!u.changelog.length && u.incoming && u.incoming.length ? html`<ul class="update-commits">${u.incoming.slice(0, 8).map((c) => html`<li class="small muted"><code>${c.id}</code> ${c.subject}</li>`)}</ul>` : null}
      ${u.canApply && onUpdate ? html`<p><${Button} size="sm" variant="primary" icon="arrowUp" onClick=${onUpdate}>Update now…</${Button}></p>`
        : u.how ? html`<p class="small">In a terminal: <${CommandHint} cmd=${u.how} /></p>` : null}
    </div>
    <p class="faint small">Checking runs git fetch on the upstream of your Cairn clone; nothing changes until you update. Updating only fast-forwards (never merges), refuses a clone with local changes, and reinstalls with a backup: undo the install with <code>cairn rollback</code>.</p>
  </${Card}>`;
}
