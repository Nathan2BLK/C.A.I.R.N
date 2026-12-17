// Setup sections: Your tools, Brain, Packs, Health, Always-loaded budget, Updates. Each takes the setupModel()
// slice it draws (lib/model-setup.mjs) and callbacks; none reads raw API fields.
import { html } from '../vendor/preact-htm.mjs';
import { fmtInt, plural, plainNote } from '../lib/format.mjs';
import { href } from '../lib/router.mjs';
import { openDrawer } from '../lib/ui.mjs';
import { Card } from './card.mjs';
import { Badge } from './badge.mjs';
import { Button, CommandHint, Switch } from './controls.mjs';
import { EmptyState } from './states.mjs';
import { Notice } from './page.mjs';
import { Icon, Waymark, Stones } from './icons.mjs';
import { BrainsFolder } from './brains-folder.mjs';
import { VaultConnect } from './vault-connect.mjs';

const CHECK = {
  ok: { tone: 'ok', word: 'OK' }, warn: { tone: 'warn', word: 'Check' }, error: { tone: 'error', word: 'Problem' }, info: { tone: 'info', word: 'Optional' },
};

/* ---------- Your tools ---------- */

const KIND_TITLE = { agents: 'Agents', skills: 'Skills', instructions: 'Instructions and steering', mcp: 'MCP server', hooks: 'Hooks' };

export function toolDrawer(t) {
  const byKind = Object.entries(t.files.reduce((acc, f) => { (acc[f.kind] = acc[f.kind] || []).push(f); return acc; }, {}));
  openDrawer({
    title: `Start with ${t.name}`,
    subtitle: t.shares ? `${t.also}, reads ~/.copilot` : `${t.also}, ${t.home}`,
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

// Cairn has no per-tool remove: the honest way out is rollback (the last install) or deleting the folder it wrote.
const VERIFY_WORD = { ok: 'OK', warn: 'Check', fail: 'Problem', info: 'Note' };
const VERIFY_TONE = { ok: 'ok', warn: 'warn', fail: 'error' };

/** Drawer with `cairn verify <tool>`: one row per check, the fix under each that is not OK. */
export function verifyDrawer(v, cmd) {
  openDrawer({
    title: v.title,
    subtitle: 'A static check: reads the installed files, calls nothing, costs nothing',
    render: () => html`<div class="stack verify-drawer">
      ${v.rows.length ? html`<ul class="check-rows verify-rows">${v.rows.map((r) => html`<li key=${r.id} class=${`check-row status-${r.status === 'fail' ? 'error' : r.status}`}>
        <span class="check-badge"><${Badge} tone=${VERIFY_TONE[r.status] || 'info'}>${VERIFY_WORD[r.status] || r.status}</${Badge}></span>
        <div class="check-text">
          <h3>${r.check}</h3>
          <p class="small muted">${r.message}</p>
          ${r.fix ? html`<p class="check-fix small"><${Icon} name="arrowRight" size=${12} /><span>${r.fix}</span></p>` : null}
        </div>
      </li>`)}</ul>` : html`<p class="muted small">Nothing was checked.</p>`}
      <${CommandHint} cmd=${cmd} />
    </div>`,
  });
}

const TOOL_GLYPH = { 'claude-code': 'terminal', copilot: 'terminalCmd', vscode: 'editor', kiro: 'editor' };
const ACT = {
  install: { label: 'Preview install…', title: 'Apply Cairn to your tools', verb: 'Install' },
  repair: { label: 'Repair…', title: 'Repair the installed files', verb: 'Repair' },
  update: { label: 'Update…', title: 'Bring your tools up to date', verb: 'Install' },
};

function ToolRow({ t, onInstall, onRemove, onVerify, onIgnore, verifying, primary }) {
  const act = t.act ? ACT[t.act] : null;
  const inventory = t.shares
    ? html`<span>Uses the Copilot app’s files</span>`
    : t.items.length ? html`<span class="tool-items">${t.items.map((x) => html`<span class="tool-item"><span class="num">${fmtInt(x.count)}</span> ${x.label}</span>`)}</span>` : html`<span class="faint">Nothing to install for this tool</span>`;
  return html`<li class=${`tool-row state-${t.state} lift-in`}>
    <div class="tool-head">
      <span class="tool-glyph" aria-hidden="true"><${Icon} name=${TOOL_GLYPH[t.id] || 'terminal'} size=${18} /></span>
      <div class="tool-id">
        <h3>${t.name}</h3>
        <p class="faint small">${t.also}</p>
      </div>
      <span class=${`tool-state tone-${t.tone}`}><${Waymark} kind=${t.kind} size=${14} /><span>${t.word}</span></span>
      ${onIgnore ? html`<${Switch} className="tool-use" checked=${true} word=${['Used by Cairn', 'Not used']} label=${`Use ${t.name} with Cairn`} onChange=${() => onIgnore(t, true)} />` : null}
    </div>
    <dl class="tool-facts">
      <div><dt>${t.configured ? 'Installed' : 'Install adds'}</dt><dd>${inventory}</dd></div>
      ${!t.shares && t.files.length ? html`<div><dt>Files</dt><dd><span class="num">${fmtInt(t.files.length)}</span> ${t.files.length === 1 ? 'file' : 'files'} ${t.configured ? 'written by Cairn' : 'to write'}${t.pending.length && t.configured ? html`<span class="faint">, ${plural(t.pending.length, 'change')} waiting</span>` : null}</dd></div>` : null}
      <div><dt>Folder</dt><dd><code>${t.shares ? '~/.copilot (shared)' : t.home}</code></dd></div>
      <div><dt>Start with</dt><dd>New session, agent <code class="tool-agent">${t.agent}</code></dd></div>
      ${t.renderError ? html`<div><dt>Problem</dt><dd class="tone-warn">Could not prepare its files: ${t.renderError}</dd></div>` : null}
      ${t.drifted.length ? html`<div><dt>Changed</dt><dd>${plural(t.drifted.length, 'file')} edited or missing since the install</dd></div>` : null}
    </dl>
    <div class="tool-actions">
      ${act ? html`<${Button} size="sm" variant=${primary ? 'primary' : 'secondary'} icon=${t.act === 'repair' ? 'undo' : 'pack'} onClick=${() => onInstall(act.title, act.verb)}>${act.label}</${Button}>` : null}
      <${Button} size="sm" variant="ghost" onClick=${() => toolDrawer(t)} aria-label=${`How to start with ${t.name}`}>How to start</${Button}>
      ${t.configured && onVerify ? html`<${Button} size="sm" variant="ghost" icon="check" busy=${verifying === t.id} onClick=${() => onVerify(t)} aria-label=${`Verify that ${t.name} sees what Cairn installed`}>Verify</${Button}>` : null}
      ${t.configured && onRemove ? html`<${Button} size="sm" variant="ghost" icon="minus" onClick=${() => onRemove(t)} aria-label=${`Remove Cairn from ${t.name}`}>Remove…</${Button}>` : null}
    </div>
  </li>`;
}

export function ToolsCard({ m, env, onInstall, onRemove, onVerify, onIgnore, verifying, onDoctor, doctorBusy, quiet = false }) {
  const ignored = m.ignoredTools || [];
  // Only the tools really found on this laptop get a row, side by side in a neutral order; the others
  // fold into one line, so nobody is told to start a tool they do not have.
  const shown = m.shownTools || m.tools;
  const absent = m.absentTools || [];
  const known = !!(m.toolFacts && m.toolFacts.known);
  const ready = shown.filter((t) => t.state === 'ready').length;
  const none = known && shown.length === 0;
  const leftover = absent.filter((t) => t.leftover);
  // `quiet`: the page around the card owns the primary action (the guided setup's Continue).
  const firstAct = quiet ? null : (shown.find((t) => t.act) || {}).id;
  return html`<${Card} id="setup-tools" title="Your tools" count=${none ? 'none found' : known ? `${shown.length} found, ${ready} set up` : null} generatedAt=${env.generatedAt} staleAfter=${60} source="cairn doctor --json"
    actions=${onDoctor ? html`<${Button} size="sm" variant="ghost" icon="refresh" busy=${doctorBusy} onClick=${onDoctor}>Check again</${Button}>` : null}>
    ${none ? html`<div class="tools-none">
      <${Stones} placed=${0} size=${64} />
      <div>
        <h3>No AI tool found on this laptop</h3>
        <p class="muted small">Cairn works inside an AI tool you already use. Install one of these, open it once, then choose Check again.</p>
        <ul class="tools-none-list">${absent.map((t) => html`<li key=${t.id}><span class="tool-glyph is-sm" aria-hidden="true"><${Icon} name=${TOOL_GLYPH[t.id] || 'terminal'} size=${14} /></span><strong>${t.name}</strong><span class="faint small">${t.also}</span></li>`)}</ul>
      </div>
    </div>` : null}
    ${shown.length && onIgnore ? html`<p class="faint small tools-choose">Choose the tools Cairn sets up, found on this laptop or not: switch one off and Cairn removes its files there (you see them first) and leaves that tool alone.</p>` : null}
    ${shown.length ? html`<ul class="tool-list">${shown.map((t) => html`<${ToolRow} key=${t.id} t=${t} onInstall=${onInstall} onRemove=${onRemove} onVerify=${onVerify} onIgnore=${onIgnore} verifying=${verifying} primary=${t.id === firstAct} />`)}</ul>` : null}
    ${absent.length && !none ? html`<details class="tools-absent">
      <summary><${Waymark} kind="pending" size=${14} /><span>${m.absentText}</span><span class="faint small tools-absent-how">How to add one</span></summary>
      <p class="faint small">Cairn looks for each tool’s own program (on PATH, in its install folder, the Start menu or the installed programs), not for the files Cairn writes. Install the tool, open it once, then choose Check again: it gets its own row here.</p>
      ${leftover.length ? html`<p class="faint small">Cairn’s files for ${leftover.map((t) => t.name).join(' and ')} are still in your profile from an earlier install. They do nothing without the tool; <code>cairn rollback</code> removes them.</p>` : null}
    </details>` : null}
    ${absent.length && !none && onIgnore ? html`<ul class="tools-ignored-list tools-absent-list" aria-label="Tools not on this laptop">${absent.map((t) => html`<li key=${t.id}>
      <span class="tool-glyph is-sm" aria-hidden="true"><${Icon} name=${TOOL_GLYPH[t.id] || 'terminal'} size=${14} /></span><strong>${t.name}</strong><span class="faint small">not on this laptop</span>
      <${Switch} className="tool-use" checked=${true} word=${['Used by Cairn', 'Not used']} label=${`Use ${t.name} with Cairn`} onChange=${() => onIgnore(t, true)} />
    </li>`)}</ul>` : null}
    ${ignored.length ? html`<div class="tools-ignored">
      <p class="small"><${Waymark} kind="pending" size=${14} /><span>Not used with Cairn, as you asked: ${ignored.map((t, i) => html`${i ? ', ' : ''}<strong>${t.name}</strong>${t.found ? html` <span class="faint">(on this laptop)</span>` : null}`)}. Cairn installs nothing there and leaves it out of Home and Usage.</span></p>
      ${onIgnore ? html`<ul class="tools-ignored-list">${ignored.map((t) => html`<li key=${t.id}>
        <span class="tool-glyph is-sm" aria-hidden="true"><${Icon} name=${TOOL_GLYPH[t.id] || 'terminal'} size=${14} /></span><strong>${t.name}</strong>
        <${Switch} className="tool-use" checked=${false} word=${['Used by Cairn', 'Not used']} label=${`Use ${t.name} with Cairn`} onChange=${() => onIgnore(t, false)} />
      </li>`)}</ul>` : null}
    </div>` : null}
  </${Card}>`;
}

/* ---------- Brain ---------- */

export function BrainCard({ m, env }) {
  const vault = m.checks.find((c) => c.id === 'vault') || null;
  const backup = m.checks.find((c) => c.id === 'backup') || null;
  return html`<div class="setup-grid">
    <div class="span-main setup-col">
      <${Card} id="setup-brain" title=${m.vaultFound ? 'Your brain' : vault && vault.missing ? 'Reconnect your brain' : 'Connect your brain'} generatedAt=${env.generatedAt} staleAfter=${60} source="cairn config get vault">
        ${m.vaultFound && vault ? html`<div class=${`brain-now status-${vault.status}`}>
          <${Waymark} kind=${vault.status === 'ok' ? 'ok' : 'check'} size=${16} />
          <div><h3>Connected</h3><p class="muted small">${vault.detail}</p>${vault.fix ? html`<p class="check-fix small"><${Icon} name="arrowRight" size=${12} /><span>${vault.fix}</span></p>` : null}</div>
          <a class="btn btn-sm btn-secondary" href=${href('brain')}>Open Brain</a>
        </div>
        <details class="brain-other"><summary class="small"><${Icon} name="chevronRight" size=${14} /><span>Use a different main brain</span></summary>
          <${VaultConnect} id="setup-vault" />
        </details>`
        : vault && vault.missing ? html`<${Notice} tone="warn">Your brain at <code>${vault.path}</code> is not reachable: it may have moved, or sit on a drive that is not plugged in. Plug the drive back in, or give the brain's new place below.</${Notice}>
          <${VaultConnect} id="setup-vault" primary />`
        : html`<p class="card-lede muted">Your notes, where the team searches and keeps what it learns. Give its GitHub repository and Cairn clones it, or point at a folder already on this laptop. Optional: the agents work without one.</p>
          <${VaultConnect} id="setup-vault" primary />`}
      </${Card}>
      <${Card} id="setup-brains-folder" title="All your brains in one folder?" source="cairn brain brains folder">
        <${BrainsFolder} id="setup-brains-folder-field" />
      </${Card}>
    </div>
    <aside class="span-side setup-aside">
      <h2 class="sub-head">What connecting does</h2>
      <ul class="brain-facts small">
        <li><${Waymark} kind="info" size=${14} /><span>Cairn reads the notes; it never edits a note you wrote.</span></li>
        <li><${Waymark} kind="info" size=${14} /><span>From GitHub: cloned into <code>~/Cairn/brains</code>, pulled fast-forward only, pushed only when you ask.</span></li>
        <li><${Waymark} kind="info" size=${14} /><span>Private repositories work through git’s own sign-in. Cairn keeps no password or token.</span></li>
        <li><${Waymark} kind="info" size=${14} /><span>You see the change before it is saved; no restart needed.</span></li>
      </ul>
      ${backup ? html`<h2 class="sub-head">Backup</h2><p class="small muted">${backup.detail}</p>${backup.link ? html`<a class="card-link" href=${backup.link.href}>${backup.link.label}</a>` : null}` : null}
      <p class="small muted">More brains (team, personal) are added on the <a href=${href('brain')}>Brain</a> screen.</p>
    </aside>
  </div>`;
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
            ${p.kind === 'personal' ? html`<a class="card-link" href=${href('improvements')}>Improvements</a>` : p.kind === 'external' ? html`<span class="faint">Update or remove it</span>` : html`<span class="faint">Always on</span>`}</span>`}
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

export function HealthCard({ m, env, onAction, onDoctor, doctorBusy, onFix = null, vaultSlot = null, installButtons = true }) {
  const toFix = m.counts.warn + m.counts.error;
  // One install button in the card at most (the first row that needs it); none while the checklist owns the install.
  const firstInstall = installButtons ? (m.checks.find((c) => c.action === 'install') || {}).id : null;
  return html`<${Card} id="setup-health" title="Health" count=${toFix ? `${toFix} to look at` : null} generatedAt=${env.generatedAt} staleAfter=${60} source="cairn doctor --json"
    actions=${html`${onFix && (toFix || m.drift.count) ? html`<${Button} size="sm" variant="secondary" icon="spark" onClick=${onFix}>Fix what can be fixed…</${Button}>` : null}<${Button} size="sm" variant="ghost" icon="refresh" busy=${doctorBusy} onClick=${onDoctor}>Check again</${Button}>`}>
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
        <p class="budget-parts faint small">${r.status === 'ok' ? null : html`<${Badge} tone="warn">Over the limit</${Badge}> `}${r.parts.map((p) => html`<span class=${`budget-part ${p.limit && p.words > p.limit ? 'is-over' : ''}`}>${p.label} ${fmtInt(p.words)} of ${fmtInt(p.limit)}</span>`)}</p>
        ${r.status === 'ok' && r.parts.some((p) => p.limit && p.words > p.limit) ? html`<p class="budget-part-note small"><${Waymark} kind="needs" size=${12} /><span>${r.parts.filter((p) => p.limit && p.words > p.limit).map((p) => p.label).join(' and ')} ${r.parts.filter((p) => p.limit && p.words > p.limit).length === 1 ? 'is' : 'are'} over its own limit, though the total fits. <code>cairn budget</code> names what to trim.</span></p>` : null}
      </li>`)}</ul>
      ${!b.rows.length ? html`<p class="faint small">Nothing measured yet: the words are counted once Cairn is installed in a tool.</p>` : null}
      <p class="faint small">The tick marks the limit.${b.rows.some((r) => r.harness === 'copilot') ? ' VS Code loads the Copilot files, so it shares their row.' : ''}</p>`}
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
    <p class="faint small">In the Cairn app, checking asks the app, which shows any new version with its notes and installs it only when you choose. In a Cairn clone, checking runs git fetch on its upstream; nothing changes until you update. Updating only fast-forwards (never merges), refuses a clone with local changes, and reinstalls with a backup: undo the install with <code>cairn rollback</code>.</p>
  </${Card}>`;
}
