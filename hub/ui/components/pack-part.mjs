// One part of a pack, opened in the side panel: an agent's contract, a skill's text, a mode's route and steps, an MCP
// server's launch, a brand's colours, a model catalogue. Reads GET /api/packs/item; nothing here changes anything.
import { html, useEffect, useRef } from '../vendor/preact-htm.mjs';
import { useResource } from '../lib/hooks.mjs';
import { openDrawer } from '../lib/ui.mjs';
import { harnessLabel } from '../lib/model-team.mjs';
import { plural } from '../lib/format.mjs';
import { Markdown } from './brain-markdown.mjs';
import { Badge } from './badge.mjs';
import { ErrorState, Skeleton } from './states.mjs';

const KIND_WORD = { agent: 'Agent', skill: 'Skill', mode: 'Coordinator mode', mcp: 'MCP server', rules: 'Rules', preset: 'Preset', branding: 'Brand', templates: 'Templates', models: 'Models', recipe: 'Recipe' };

const Part = ({ title, children }) => html`<section class="pp-part"><h3 class="sub-head">${title}</h3>${children}</section>`;
const Chips = ({ items }) => html`<ul class="pp-chips">${items.map((x) => html`<li key=${x}><code>${x}</code></li>`)}</ul>`;
const Text = ({ d, title }) => (d.text ? html`<${Part} title=${title}><${Markdown} text=${d.text} topLevel=${4} className="pp-text" />
  ${d.cut ? html`<p class="faint small">Long text: only the start is shown.</p>` : null}</${Part}>` : null);

// The colour comes from the pack, so it is checked, then set as a variable (the page allows no inline style).
function Swatch({ value }) {
  const ref = useRef(null);
  const ok = /^#[0-9a-f]{3,8}$/i.test(value);
  useEffect(() => { if (ref.current && ok) ref.current.style.setProperty('--swatch', value); }, [value, ok]);
  return html`<span ref=${ref} class="pp-swatch" aria-hidden="true"></span>`;
}

const VIEWS = {
  agent: ({ d }) => html`
    ${d.description ? html`<p class="pp-lede">${d.description}</p>` : null}
    ${d.tools.length ? html`<${Part} title="May use"><${Chips} items=${d.tools} /></${Part}>` : null}
    <${Text} d=${d} title="Its instructions" />`,
  skill: ({ d }) => html`<${Text} d=${d} title="What the agent reads" />
    ${d.files.length ? html`<${Part} title=${plural(d.files.length, 'file') + ' beside it'}><${Chips} items=${d.files} /></${Part}>` : null}`,
  mode: ({ d }) => html`<p class="pp-lede">${d.route}</p>
    ${d.steps.length ? html`<${Part} title="Steps"><ol class="pp-steps">${d.steps.map((s, i) => html`<li key=${i}><code>${s.role}</code><span class="muted small">${s.prompt.split('\n')[0]}</span></li>`)}</ol></${Part}>` : null}
    ${d.rules.length ? html`<${Part} title="Rules"><ul class="pp-list">${d.rules.map((r) => html`<li key=${r}>${r}</li>`)}</ul></${Part}>` : null}`,
  mcp: ({ d }) => html`${d.purpose ? html`<p class="pp-lede">${d.purpose}</p>` : null}
    <p><${Badge} tone="neutral">${d.managed ? 'Set up by Cairn' : 'You connect it'}</${Badge}></p>
    <${Part} title=${d.url ? 'Address' : 'Starts with'}><pre class="pp-code"><code>${d.url || d.command.join(' ')}</code></pre></${Part}>
    ${d.harnesses.length ? html`<${Part} title="For"><p>${d.harnesses.map(harnessLabel).join(', ')}</p></${Part}>` : null}
    ${d.readOnlyTools.length ? html`<${Part} title="Tools that only read"><${Chips} items=${d.readOnlyTools} /></${Part}>` : null}
    ${d.configure ? html`<${Part} title="To set it up"><${Markdown} text=${d.configure} className="pp-text" /></${Part}>` : null}`,
  recipe: ({ d }) => html`<p class="pp-lede">${d.description}</p>
    ${d.inputs.length ? html`<${Part} title="You give"><ul class="pp-list">${d.inputs.map((x) => html`<li key=${x.name}><strong>${x.name}</strong> <span class="muted">${x.description}${x.optional ? ' (optional)' : ''}</span></li>`)}</ul></${Part}>` : null}
    <${Part} title="Cairn then"><ol class="pp-steps">${d.steps.map((s, i) => html`<li key=${i}>${s}</li>`)}</ol></${Part}>
    <p class="faint small">${d.examples ? `No model takes part. ${plural(d.examples, 'example')} checked each time the pack is added or updated.` : 'No model takes part. No example proves what it answers.'}</p>`,
  rules: ({ d }) => html`<p class="pp-lede">Every tool loads this text with each message.</p><${Text} d=${d} title="The rules" />`,
  preset: ({ d }) => html`${d.description ? html`<p class="pp-lede">${d.description}</p>` : null}
    ${d.packs.length ? html`<${Part} title="Turns on"><${Chips} items=${d.packs} /></${Part}>` : null}
    ${d.highlight.length ? html`<${Part} title="Agents it puts forward"><${Chips} items=${d.highlight} /></${Part}>` : null}`,
  branding: ({ d }) => html`
    ${d.colors.length ? html`<${Part} title="Colours"><ul class="pp-colors">${d.colors.map((c) => html`<li key=${c.name}><${Swatch} value=${c.value} /><span>${c.name}</span><code>${c.value}</code></li>`)}</ul></${Part}>` : null}
    ${[['Fonts', d.fonts], ['Tone', d.voice], ['Logos', d.logos]].map(([title, rows]) => (rows.length ? html`<${Part} key=${title} title=${title}><ul class="pp-list">${rows.map((r) => html`<li key=${r.name + r.value}>${r.name && r.name !== 'Voice' ? html`<strong>${r.name}</strong> ` : null}<span class="muted">${r.value}</span></li>`)}</ul></${Part}>` : null))}`,
  templates: ({ d }) => html`<${Part} title=${plural(d.items.length, 'template')}><${Chips} items=${d.items} /></${Part}>`,
  models: ({ d }) => html`
    ${d.catalogs.map((c) => html`<${Part} key=${c.tool} title=${`Models for ${harnessLabel(c.tool)}`}><${Chips} items=${c.models} /></${Part}>`)}
    ${d.tierSets.map((s) => html`<${Part} key=${s.id} title=${`Tier set: ${s.title || s.id}`}>${s.tools.map((t) => html`<p key=${t.tool} class="pp-tiers"><strong>${harnessLabel(t.tool)}</strong> ${t.tiers.map((x) => html`<span key=${x.tier}>${x.tier} <code>${x.models.join(', then ')}</code></span>`)}</p>`)}</${Part}>`)}
    ${d.presets.map((s) => html`<${Part} key=${s.id} title=${`Tier preset: ${s.title || s.id}`}><p class="pp-tiers">${s.tiers.map((x) => html`<span key=${x.agent}><code>${x.agent}</code> ${x.tier}</span>`)}</p></${Part}>`)}`,
};

function PackPart({ pack, kind, name }) {
  const res = useResource(`/api/packs/item?pack=${encodeURIComponent(pack)}&kind=${encodeURIComponent(kind)}&name=${encodeURIComponent(name || '')}`);
  if (res.status === 'loading' || res.status === 'idle') return html`<${Skeleton} lines=${8} label="Opening" />`;
  if (res.status === 'error') return html`<${ErrorState} compact error=${res.error} onRetry=${res.reload} what="what is inside" />`;
  const View = VIEWS[kind];
  return html`<div class="pp"><${View} d=${res.data} /></div>`;
}

/** Opens one part of a pack in the side panel. `item` is a row of packContentsView: { name, open: { kind, name } }. */
export function openPackPart(p, item) {
  openDrawer({ title: item.name, subtitle: `${KIND_WORD[item.open.kind]} of ${p.title}`,
    render: () => html`<${PackPart} pack=${p.name} kind=${item.open.kind} name=${item.open.name} />` });
}
