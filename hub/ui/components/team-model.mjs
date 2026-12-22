// Team Models card: two questions, each answered with one picker first and details only on demand.
//   1. Which model does each tier use, per tool? Pick a lineup (a tier set a pack ships) or keep your
//      own; the table shows what each tier resolves to. "Customize" opens the cells (first choice,
//      then fallbacks) and the list of models each tool offers.
//   2. Which tier does each agent use? Pick a preset (built-in, from a pack, or saved by you); then
//      change single agents, Cairn's and every enabled pack's alike. An agent's own model for one
//      tool is the rare exception, behind its row's "Own model" toggle.
// Edits accumulate locally (a patch); nothing changes until Apply is confirmed (components/overlay.mjs ConfirmDialog).
// A preset applies on its own (it replaces every agent's tier), also through a confirmation.
import { html, useMemo, useState } from '../vendor/preact-htm.mjs';
import { confirmAction } from '../lib/ui.mjs';
import {
  TIER_INFO, availableList, formatAvailable, formatModelList, harnessLabel, layeredModels, packSourceNotes, parseAvailable,
  parseModelList, presetGroups, resolveModel,
} from '../lib/model-team.mjs';
import { Card } from './card.mjs';
import { Button, IconButton, Segmented } from './controls.mjs';
import { Icon } from './icons.mjs';

const TIER_OPTIONS = Object.keys(TIER_INFO);
const TIER_SEGMENTS = TIER_OPTIONS.map((tier) => ({ value: tier, label: TIER_INFO[tier].label, title: TIER_INFO[tier].hint }));
const OWN = '__own__';

/** <TeamModelCard m={teamModel(...)} /> */
export function TeamModelCard({ m }) {
  const agents = useMemo(() => [m.lead, ...m.specialists, ...(m.packAgents || [])].filter(Boolean), [m.lead, m.specialists, m.packAgents]);
  const tools = m.models.tools || [];
  const [tierPatch, setTierPatch] = useState({});
  const [mappingPatch, setMappingPatch] = useState({}); // "tool/tier" -> text
  const [availablePatch, setAvailablePatch] = useState({}); // tool -> text
  const [ownPatch, setOwnPatch] = useState({}); // "agent/tool" -> text
  const [ownOpen, setOwnOpen] = useState({}); // agent -> true while its own-model inputs are shown
  const [customize, setCustomize] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [tierSetPatch, setTierSetPatch] = useState(undefined); // undefined: unchanged; '' : none
  const packTierSets = m.models.packTierSets || [];
  const tierSet = tierSetPatch === undefined ? (m.models.tierSet || '') : tierSetPatch;
  const packSet = packTierSets.find((item) => item.id === tierSet) || null;
  const sourceNotes = packSourceNotes(m.models);
  const groups = presetGroups(m.models);
  const packMapping = (tool, tier) => formatModelList(packSet && packSet.mappings && packSet.mappings[tool] && packSet.mappings[tool][tier]);
  const packCatalog = (tool) => formatAvailable(availableList(tool, { available: m.models.packCatalogs || {} }));

  const agentByName = (name) => agents.find((a) => a.name === name);
  const tierFor = (name) => (name in tierPatch ? tierPatch[name] : agentByName(name)?.effectiveTier ?? null);
  const mappingText = (tool, tier) => {
    const key = `${tool}/${tier}`;
    return key in mappingPatch ? mappingPatch[key] : formatModelList(m.models.modelMappings?.[tool]?.[tier]);
  };
  const availableText = (tool) => (tool in availablePatch ? availablePatch[tool] : formatAvailable(availableList(tool, m.models)));
  const ownText = (agent, tool) => {
    const key = `${agent}/${tool}`;
    return key in ownPatch ? ownPatch[key] : (m.models.agentModels?.[agent]?.[tool] ?? '');
  };

  // The models block as it would be after the local edits, so every cell shows what Apply would render.
  const draft = useMemo(() => {
    const modelMappings = {};
    for (const tool of tools) {
      modelMappings[tool] = {};
      for (const tier of TIER_OPTIONS) {
        const list = parseModelList(mappingText(tool, tier));
        if (list.length) modelMappings[tool][tier] = list;
      }
    }
    const available = {};
    for (const tool of tools) {
      const text = availableText(tool);
      if (text.trim()) available[tool] = parseAvailable(text);
    }
    const agentModels = {};
    for (const a of agents) {
      for (const tool of tools) {
        const own = ownText(a.name, tool).trim();
        if (own) agentModels[a.name] = { ...(agentModels[a.name] || {}), [tool]: own };
      }
    }
    return layeredModels({ ...m.models, tierSet: tierSet || null, modelMappings, available, agentModels });
  }, [m.models, tools, agents, mappingPatch, availablePatch, ownPatch, tierSet]);

  const exceptions = Object.values(draft.agentModels || {}).reduce((n, byTool) => n + Object.keys(byTool).length, 0);
  const dirty = [tierPatch, mappingPatch, availablePatch, ownPatch].some((p) => Object.keys(p).length > 0) || tierSetPatch !== undefined;

  const buildTierOverrides = () => {
    const tierOverrides = {};
    for (const [name, tier] of Object.entries(tierPatch)) {
      const base = agentByName(name)?.baseTier ?? null;
      tierOverrides[name] = tier === base ? null : tier; // back to what the preset or pack gives clears the agent's own override
    }
    return tierOverrides;
  };

  const buildPatch = () => {
    const patch = {};
    const tierOverrides = buildTierOverrides();
    if (Object.keys(tierOverrides).length) patch.tierOverrides = tierOverrides;
    const modelMappings = {};
    for (const [key, text] of Object.entries(mappingPatch)) {
      const [tool, tier] = key.split('/');
      const list = parseModelList(text);
      modelMappings[tool] = { ...(modelMappings[tool] || {}), [tier]: list.length === 0 ? null : list.length === 1 ? list[0] : list };
    }
    if (Object.keys(modelMappings).length) patch.modelMappings = modelMappings;
    const available = {};
    for (const [tool, text] of Object.entries(availablePatch)) available[tool] = text.trim() ? parseAvailable(text) : null;
    if (Object.keys(available).length) patch.available = available;
    const agentModels = {};
    for (const [key, text] of Object.entries(ownPatch)) {
      const [agent, tool] = key.split('/');
      agentModels[agent] = { ...(agentModels[agent] || {}), [tool]: text.trim() || null };
    }
    if (Object.keys(agentModels).length) patch.agentModels = agentModels;
    if (tierSetPatch !== undefined) patch.tierSet = tierSetPatch || null;
    return patch;
  };

  const reset = () => { setTierPatch({}); setMappingPatch({}); setAvailablePatch({}); setOwnPatch({}); setTierSetPatch(undefined); };

  const apply = () => confirmAction({
    action: 'team-model', params: buildPatch(),
    title: 'Apply model settings', verb: 'Apply', tone: 'primary',
    invalidates: ['/api/agents', '/api/install'],
    done: reset,
  });

  const applyPreset = (name) => {
    if (!name || name === OWN) return undefined;
    return confirmAction({
      action: 'team-model', params: { preset: name },
      title: `Use the ${name} preset for every agent`, verb: 'Apply', tone: 'primary',
      invalidates: ['/api/agents', '/api/install'],
      done: reset,
    });
  };

  // Every agent's tier as shown, plus the `*` entry in effect so agents of packs enabled later follow it too.
  const savedOverrides = () => {
    const all = (m.models.tierOverrides || {})['*'];
    const out = { ...(all ? { '*': all } : {}), ...effectiveTierOverrides(agents) };
    for (const [name, tier] of Object.entries(tierPatch)) out[name] = tier;
    return out;
  };

  const savePreset = () => {
    const name = presetName.trim();
    if (!name) return undefined;
    return confirmAction({
      action: 'team-model', params: { savePreset: { name, overrides: savedOverrides() } },
      title: `Save the "${name}" preset`, verb: 'Save', tone: 'primary',
      invalidates: ['/api/agents'],
      done: () => { reset(); setPresetName(''); },
    });
  };

  const deletePreset = (name) => confirmAction({
    action: 'team-model', params: { deletePreset: name },
    title: `Delete the "${name}" preset`, verb: 'Delete', tone: 'danger',
    invalidates: ['/api/agents'],
  });

  const datalistId = (tool) => `tm-avail-${tool}`;
  const activePreset = m.models.activePreset;
  const activeTitle = groups.flatMap((g) => g.options).find((o) => o.id === activePreset)?.title;
  const lineupTitle = packSet ? packSet.title : null;

  // One tier of one tool: the model it resolves to, its fallbacks, and where it comes from.
  const tierCell = (tool, tier) => {
    const r = resolveModel(tool, null, tier, draft);
    const mine = parseModelList(mappingText(tool, tier)).length > 0;
    const from = mine ? 'yours' : packMapping(tool, tier) ? 'lineup' : null;
    if (!r.model && !r.candidates.length) return html`<span class="faint small">tool default</span>`;
    if (!r.model) return html`<span class="tm-warn small"><${Icon} name="alert" size=${12} /> none offered: tool default</span>`;
    const rest = r.candidates.filter((c) => c !== r.model && !r.skipped.includes(c));
    return html`<div class="tm-ladder">
      <code class="tm-ladder-model">${r.model}</code>
      ${from ? html`<span class=${`tm-src tm-src-${from}`}>${from}</span>` : null}
      ${rest.length ? html`<span class="faint small">then ${rest.join(', ')}</span>` : null}
      ${r.skipped.length ? html`<span class="faint small">${r.skipped.join(', ')} not offered</span>` : null}
    </div>`;
  };

  const groupsOfAgents = useMemo(() => {
    const out = [];
    for (const a of agents) {
      const key = a.core ? 'Cairn team' : `${a.pack} pack`;
      let group = out.find((g) => g.key === key);
      if (!group) { group = { key, agents: [] }; out.push(group); }
      group.agents.push(a);
    }
    return out;
  }, [agents]);

  return html`<${Card} id="tm-models" title="Models" count=${agents.length}
    footer=${html`<span class="faint small">Cairn writes one model per agent file (tools do not fall back on their own): of a tier's list, the first model the tool offers wins. A model id must match the tool's own name for it, as its model picker shows it.</span>`}>
    <div class="card-pad tm-models-pad">
      <p class="tm-models-summary">
        <span>Lineup <strong>${lineupTitle ? tierSet : 'your own models'}</strong></span>
        <span aria-hidden="true">·</span>
        <span>Preset <strong>${activePreset || 'custom'}</strong></span>
        <span aria-hidden="true">·</span>
        <span>${exceptions === 0 ? 'no own model' : exceptions === 1 ? '1 own model' : `${exceptions} own models`}</span>
      </p>
      ${m.models.quotaSuggestion ? html`<p class="tm-models-suggestion"><${Icon} name="info" size=${14} /> ${m.models.quotaSuggestion}</p>` : null}

      <section class="tm-models-section" aria-labelledby="tm-tiers-title">
        <h3 class="tm-models-h" id="tm-tiers-title">1. Which model each tier uses</h3>
        <div class="tm-models-pick">
          <label class="field tm-models-tierset">
            <span class="field-label">Lineup</span>
            <select class="input" value=${tierSet} onChange=${(e) => setTierSetPatch(e.currentTarget.value)}>
              <option value="">My own models only</option>
              ${packTierSets.map((item) => html`<option key=${item.id} value=${item.id}>${item.title} (${item.id})</option>`)}
            </select>
          </label>
          <${Button} size="sm" variant="secondary" icon=${customize ? 'close' : 'edit'} aria-expanded=${customize ? 'true' : 'false'} onClick=${() => setCustomize(!customize)}>${customize ? 'Done customizing' : 'Customize'}</${Button}>
        </div>
        ${packTierSets.length === 0 ? html`<p class="faint small">No enabled pack ships a lineup: the tiers use your own models${sourceNotes.length ? '' : ' (type them under Customize)'}.</p>` : null}
        ${sourceNotes.map((note) => html`<p class="tm-warn small" key=${note.pack}><${Icon} name="info" size=${12} /> ${note.text}</p>`)}
        ${m.models.tierSetMissing ? html`<p class="tm-warn small"><${Icon} name="alert" size=${12} /> The lineup ${m.models.tierSet} comes from a pack that is not enabled: it is ignored.</p>` : null}
        <div class="tm-table-wrap">
          <table class="tm-table tm-models-table">
            <thead><tr>
              <th scope="col">Tool</th>
              ${TIER_OPTIONS.map((tier) => html`<th scope="col" key=${tier} title=${TIER_INFO[tier].hint}>${TIER_INFO[tier].label}</th>`)}
            </tr></thead>
            <tbody>
              ${tools.map((tool) => html`<tr key=${tool}>
                <th scope="row">${harnessLabel(tool)}</th>
                ${TIER_OPTIONS.map((tier) => html`<td key=${tier}>
                  ${customize ? html`<input class="input" type="text" list=${datalistId(tool)} placeholder=${packMapping(tool, tier) || 'tool default'}
                    aria-label=${`${harnessLabel(tool)} ${TIER_INFO[tier].label} models, first choice then fallbacks`}
                    value=${mappingText(tool, tier)}
                    onInput=${(e) => { const value = e.currentTarget.value; setMappingPatch((p) => ({ ...p, [`${tool}/${tier}`]: value })); }} />` : null}
                  <div class="tm-models-outcome">${tierCell(tool, tier)}</div>
                </td>`)}
              </tr>`)}
            </tbody>
          </table>
        </div>
        ${customize ? html`<p class="faint small">Type models in order of preference, separated by commas. An empty cell takes the lineup's models (or the tool's default).</p>
        <details class="tm-models-available">
          <summary class="tm-models-h">Models each tool offers (optional)</summary>
          <p class="faint small">One model per line, as the tool names it, with an optional cost note after a space (for example <code>claude-sonnet-5.5 1.3x</code>). Empty: the catalogue your enabled packs ship, if any; with neither, Cairn does not filter.</p>
          <div class="tm-models-available-grid">
            ${tools.map((tool) => html`<label class="field" key=${tool}>
              <span class="field-label">${harnessLabel(tool)}</span>
              <textarea class="input" rows="6" spellcheck="false" value=${availableText(tool)} placeholder=${packCatalog(tool) ? `From the enabled packs:\n${packCatalog(tool)}` : ''}
                onInput=${(e) => { const value = e.currentTarget.value; setAvailablePatch((p) => ({ ...p, [tool]: value })); }}></textarea>
            </label>`)}
          </div>
        </details>` : null}
        ${tools.map((tool) => html`<datalist id=${datalistId(tool)} key=${tool}>
          ${(draft.available[tool] || []).map((item) => html`<option key=${item.id} value=${item.id}>${item.cost || ''}</option>`)}
        </datalist>`)}
      </section>

      <section class="tm-models-section" aria-labelledby="tm-agents-title">
        <h3 class="tm-models-h" id="tm-agents-title">2. Which tier each agent uses</h3>
        <div class="tm-models-pick">
          <label class="field tm-models-tierset">
            <span class="field-label">Preset</span>
            <select class="input" value=${activePreset || OWN} onChange=${(e) => applyPreset(e.currentTarget.value)}>
              ${!activePreset ? html`<option value=${OWN}>Custom (tiers set by hand)</option>` : null}
              ${groups.map((g) => html`<optgroup key=${g.label} label=${g.label}>
                ${g.options.map((o) => html`<option key=${o.id} value=${o.id}>${o.title === o.id ? o.id : `${o.title} (${o.id})`}</option>`)}
              </optgroup>`)}
            </select>
          </label>
          ${activePreset && groups.some((g) => g.options.some((o) => o.id === activePreset && o.deletable))
            ? html`<${IconButton} icon="close" size="sm" label=${`Delete the "${activePreset}" preset`} onClick=${() => deletePreset(activePreset)} />` : null}
        </div>
        ${activeTitle && activeTitle !== activePreset ? html`<p class="faint small">${activeTitle}. Changing one agent below turns it into a custom set.</p>` : null}
        <div class="tm-table-wrap">
          <table class="tm-table tm-models-table tm-agents-table">
            <thead><tr>
              <th scope="col">Agent</th>
              <th scope="col">Tier</th>
              ${tools.map((tool) => html`<th scope="col" key=${tool}>${harnessLabel(tool)}</th>`)}
              <th scope="col"><span class="sr-only">Own model</span></th>
            </tr></thead>
            ${groupsOfAgents.map((group) => html`<tbody key=${group.key}>
              <tr class="tm-group"><th scope="rowgroup" colspan=${3 + tools.length}>${group.key}</th></tr>
              ${group.agents.map((a) => {
                const tier = tierFor(a.name);
                const changed = tier !== a.baseTier;
                const hasOwn = tools.some((tool) => ownText(a.name, tool).trim());
                const open = ownOpen[a.name] || false;
                return html`<tr key=${a.name}>
                  <th scope="row">${a.label}</th>
                  <td>
                    <div class="tm-tier-pick">
                      <${Segmented} size="sm" label=${`${a.label} tier`} value=${tier} options=${TIER_SEGMENTS}
                        onChange=${(value) => setTierPatch((p) => ({ ...p, [a.name]: value }))} />
                      ${changed && a.baseTier ? html`<button type="button" class="tm-link small" title="Back to the tier the preset or the pack gives"
                        onClick=${() => setTierPatch((p) => ({ ...p, [a.name]: a.baseTier }))}>reset to ${TIER_INFO[a.baseTier]?.label || a.baseTier}</button>` : null}
                      ${!tier ? html`<span class="faint small">not set: tool default</span>` : null}
                    </div>
                  </td>
                  ${tools.map((tool) => {
                    const r = resolveModel(tool, a.name, tier, draft);
                    const own = ownText(a.name, tool);
                    return html`<td key=${tool}>
                      ${open ? html`<input class=${`input${own.trim() ? ' tm-own-model' : ''}`} type="text" list=${datalistId(tool)}
                        placeholder=${resolveModel(tool, null, tier, draft).model || 'tool default'}
                        aria-label=${`${a.label} own ${harnessLabel(tool)} model`}
                        value=${own}
                        onInput=${(e) => { const value = e.currentTarget.value; setOwnPatch((p) => ({ ...p, [`${a.name}/${tool}`]: value })); }} />`
                        : html`<code class=${`tm-agent-model${r.source === 'agent' ? ' is-own' : ''}`} title=${r.source === 'agent' ? 'Own model: ignores the tier in this tool' : 'From the tier'}>${r.model || 'tool default'}</code>${r.source === 'agent' ? html` <span class="tag is-dashed">yours</span>` : null}`}
                    </td>`;
                  })}
                  <td>
                    <button type="button" class=${`tm-link small${hasOwn ? ' is-on' : ''}`} aria-expanded=${open ? 'true' : 'false'}
                      title="Give this agent its own model in one tool (an exception to its tier)"
                      onClick=${() => setOwnOpen((o) => ({ ...o, [a.name]: !open }))}>${open ? 'Done' : hasOwn ? 'Change own model…' : 'Own model…'}</button>
                  </td>
                </tr>`;
              })}
            </tbody>`)}
          </table>
        </div>
        <details class="tm-models-save-box">
          <summary class="faint small">Save these tiers as a preset</summary>
          <div class="tm-models-save">
            <label class="field tm-models-save-field">
              <span class="field-label">Preset name</span>
              <input class="input" type="text" value=${presetName} placeholder="preset-name" onInput=${(e) => setPresetName(e.currentTarget.value)} />
            </label>
            <${Button} size="sm" icon="check" disabled=${!presetName.trim()} onClick=${savePreset}>Save as preset</${Button}>
          </div>
        </details>
      </section>

      <div class="tm-models-foot">
        ${dirty ? html`<${Button} size="sm" variant="secondary" onClick=${reset}>Discard</${Button}>` : null}
        <${Button} variant="primary" icon="check" disabled=${!dirty} onClick=${apply}>Apply</${Button}>
      </div>
    </div>
  </${Card}>`;
}

// The tiers already in effect (not yet edited locally), keyed by agent name; used so "Save as preset"
// captures the whole table, not only the cells this session touched.
function effectiveTierOverrides(agents) {
  const out = {};
  for (const a of agents) if (a.effectiveTier) out[a.name] = a.effectiveTier;
  return out;
}
