// Team Model card, in the order the settings apply:
//   1. per tool, what each tier means: an ordered list (first choice, then fallbacks);
//   2. per tool, the models it offers right now (optional, with a short cost note), so a model the
//      tool dropped is skipped for the next one in the tier's list;
//   3. presets, which set many agents' tiers at once;
//   4. per agent, its tier, and (lowest level, the exception) its own model for one tool.
// Edits accumulate locally (a patch); nothing changes until Apply is confirmed (components/overlay.mjs ConfirmDialog).
import { html, useMemo, useState } from '../vendor/preact-htm.mjs';
import { confirmAction } from '../lib/ui.mjs';
import {
  TIER_INFO, availableList, formatAvailable, formatModelList, harnessLabel, layeredModels, parseAvailable, parseModelList, resolveModel,
} from '../lib/model-team.mjs';
import { Card } from './card.mjs';
import { Button, IconButton } from './controls.mjs';
import { Icon } from './icons.mjs';

const TIER_OPTIONS = Object.keys(TIER_INFO);
const BUILTIN_PRESET_NAMES = new Set(['balanced', 'economy', 'max-quality']);

/** <TeamModelCard m={teamModel(...)} /> */
export function TeamModelCard({ m }) {
  const agents = useMemo(() => [m.lead, ...m.specialists, ...(m.packAgents || [])].filter(Boolean), [m.lead, m.specialists, m.packAgents]);
  const tools = m.models.tools || [];
  const [tierPatch, setTierPatch] = useState({});
  const [mappingPatch, setMappingPatch] = useState({}); // "tool/tier" -> text
  const [availablePatch, setAvailablePatch] = useState({}); // tool -> text
  const [ownPatch, setOwnPatch] = useState({}); // "agent/tool" -> text
  const [presetName, setPresetName] = useState('');
  const [tierSetPatch, setTierSetPatch] = useState(undefined); // undefined: unchanged; '' : none
  const packTierSets = m.models.packTierSets || [];
  const tierSet = tierSetPatch === undefined ? (m.models.tierSet || '') : tierSetPatch;
  const packSet = packTierSets.find((item) => item.id === tierSet) || null;
  // What the chosen pack tier set (or the packs' catalogue) says, shown where the user's own cell is empty.
  const packMapping = (tool, tier) => formatModelList(packSet && packSet.mappings && packSet.mappings[tool] && packSet.mappings[tool][tier]);
  const packCatalog = (tool) => formatAvailable(availableList(tool, { available: m.models.packCatalogs || {} }));

  const tierFor = (name) => (name in tierPatch ? tierPatch[name] : agents.find((a) => a.name === name)?.effectiveTier ?? null);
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

  const setTier = (name, tier) => setTierPatch((p) => ({ ...p, [name]: tier }));
  const dirty = [tierPatch, mappingPatch, availablePatch, ownPatch].some((p) => Object.keys(p).length > 0) || tierSetPatch !== undefined;

  const buildTierOverrides = () => {
    const tierOverrides = {};
    for (const [name, tier] of Object.entries(tierPatch)) {
      const current = agents.find((a) => a.name === name)?.defaultTier;
      tierOverrides[name] = tier === current ? null : tier; // back to the pack default clears the override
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
    title: 'Apply model tiers and models', verb: 'Apply', tone: 'primary',
    invalidates: ['/api/agents', '/api/install'],
    done: reset,
  });

  const applyPreset = (name) => confirmAction({
    action: 'team-model', params: { preset: name },
    title: `Apply the ${name} preset`, verb: 'Apply', tone: 'primary',
    invalidates: ['/api/agents', '/api/install'],
    done: reset,
  });

  const savePreset = () => {
    const name = presetName.trim();
    if (!name) return;
    confirmAction({
      action: 'team-model', params: { savePreset: { name, overrides: { ...effectiveTierOverrides(agents), ...buildTierOverrides() } } },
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

  // "uses X" under a tier cell: the model the tool will get, or why it gets none.
  const tierOutcome = (tool, tier) => {
    const r = resolveModel(tool, null, tier, draft);
    if (r.model) return html`<span class="faint small">uses <code>${r.model}</code>${r.skipped.length ? html` (${r.skipped.join(', ')} not offered)` : null}</span>`;
    if (r.candidates.length) return html`<span class="tm-warn small"><${Icon} name="alert" size=${12} /> none of these is offered: tool default</span>`;
    return html`<span class="faint small">tool default</span>`;
  };
  const datalistId = (tool) => `tm-avail-${tool}`;

  return html`<${Card} id="tm-models" title="Model tiers" count=${agents.length}
    footer=${html`<span class="faint small">A model id is free text: it must match a model the tool itself offers (Kiro's /model command, Copilot's model picker). Each tier takes models in order of preference: when you list the models a tool offers, Cairn renders the first one of the tier that is offered (Kiro and Copilot agent files take one model and do not fall back on their own). An empty tier lets the tool use its own default.</span>`}>
    <div class="card-pad tm-models-pad">
      ${m.models.quotaSuggestion ? html`<p class="tm-models-suggestion"><${Icon} name="info" size=${14} /> ${m.models.quotaSuggestion}</p>` : null}

      <section class="tm-models-section" aria-labelledby="tm-tiers-title">
        <h3 class="tm-models-h" id="tm-tiers-title">1. What each tier means, per tool</h3>
        <p class="faint small">First choice, then fallbacks, separated by commas.${packTierSets.length ? ' A cell you leave empty takes the tier set\'s models.' : ''}</p>
        ${packTierSets.length ? html`<label class="field tm-models-tierset">
          <span class="field-label">Start from a tier set shipped by a pack</span>
          <select class="input" value=${tierSet} onChange=${(e) => setTierSetPatch(e.currentTarget.value)}>
            <option value="">None: only my own tiers</option>
            ${packTierSets.map((item) => html`<option key=${item.id} value=${item.id}>${item.title} (${item.id})</option>`)}
          </select>
        </label>` : null}
        ${m.models.tierSetMissing ? html`<p class="tm-warn small"><${Icon} name="alert" size=${12} /> The tier set ${m.models.tierSet} comes from a pack that is not enabled: it is ignored.</p>` : null}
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
                  <input class="input" type="text" list=${datalistId(tool)} placeholder=${packMapping(tool, tier) || 'tool default'}
                    aria-label=${`${harnessLabel(tool)} ${TIER_INFO[tier].label} models`}
                    value=${mappingText(tool, tier)}
                    onInput=${(e) => { const value = e.currentTarget.value; setMappingPatch((p) => ({ ...p, [`${tool}/${tier}`]: value })); }} />
                  <div class="tm-models-outcome">${tierOutcome(tool, tier)}</div>
                </td>`)}
              </tr>`)}
            </tbody>
          </table>
        </div>
      </section>

      <details class="tm-models-section tm-models-available">
        <summary class="tm-models-h">2. Models each tool offers (optional)</summary>
        <p class="faint small">One model per line, as the tool names it, with an optional cost note after a space (for example <code>claude-sonnet-5.5 1.3x</code>). An empty list uses the catalogue your enabled packs ship, if any; with neither, Cairn does not filter and the first model of each tier is used as is.</p>
        <div class="tm-models-available-grid">
          ${tools.map((tool) => html`<label class="field" key=${tool}>
            <span class="field-label">${harnessLabel(tool)}</span>
            <textarea class="input" rows="6" spellcheck="false" value=${availableText(tool)} placeholder=${packCatalog(tool) ? `From the enabled packs:\n${packCatalog(tool)}` : ''}
              onInput=${(e) => { const value = e.currentTarget.value; setAvailablePatch((p) => ({ ...p, [tool]: value })); }}></textarea>
          </label>`)}
        </div>
        ${tools.map((tool) => html`<datalist id=${datalistId(tool)} key=${tool}>
          ${(draft.available[tool] || []).map((item) => html`<option key=${item.id} value=${item.id}>${item.cost || ''}</option>`)}
        </datalist>`)}
      </details>

      <section class="tm-models-section" aria-labelledby="tm-presets-title">
        <h3 class="tm-models-h" id="tm-presets-title">3. Presets</h3>
        <div class="tm-models-presets" role="group" aria-label="Presets">
          ${Object.keys(m.models.presets).map((name) => html`<span class="tm-preset-chip" key=${name}>
            <${Button} size="sm" variant=${m.models.activePreset === name ? 'primary' : 'secondary'} aria-pressed=${m.models.activePreset === name ? 'true' : 'false'} onClick=${() => applyPreset(name)}>${name}</${Button}>
            ${!BUILTIN_PRESET_NAMES.has(name) && !name.includes(':') ? html`<${IconButton} icon="close" size="sm" label=${`Delete the "${name}" preset`} onClick=${() => deletePreset(name)} />` : null}
          </span>`)}
        </div>
        <div class="tm-models-save">
          <label class="field tm-models-save-field">
            <span class="field-label">Save the current tiers as a preset</span>
            <input class="input" type="text" value=${presetName} placeholder="preset-name" onInput=${(e) => setPresetName(e.currentTarget.value)} />
          </label>
          <${Button} size="sm" icon="check" disabled=${!presetName.trim()} onClick=${savePreset}>Save as preset</${Button}>
        </div>
      </section>

      <section class="tm-models-section" aria-labelledby="tm-agents-title">
        <h3 class="tm-models-h" id="tm-agents-title">4. Tier of each agent</h3>
        <p class="faint small">Each cell shows the model the agent gets from its tier. Type a model only to give one agent its own model in one tool (an exception to the tier).</p>
        <div class="tm-table-wrap">
          <table class="tm-table tm-models-table">
            <thead><tr>
              <th scope="col">Role</th>
              <th scope="col">Tier</th>
              ${tools.map((tool) => html`<th scope="col" key=${tool}>${harnessLabel(tool)}</th>`)}
            </tr></thead>
            <tbody>
              ${agents.map((a) => html`<tr key=${a.name}>
                <th scope="row">${a.label}</th>
                <td>
                  <select class="input" value=${tierFor(a.name)} aria-label=${`${a.label} tier`} onChange=${(e) => setTier(a.name, e.currentTarget.value)}>
                    ${TIER_OPTIONS.map((tier) => html`<option key=${tier} value=${tier}>${TIER_INFO[tier].label}</option>`)}
                  </select>
                </td>
                ${tools.map((tool) => {
                  const fromTier = resolveModel(tool, null, tierFor(a.name), draft).model;
                  const own = ownText(a.name, tool);
                  return html`<td key=${tool}>
                    <input class=${`input${own.trim() ? ' tm-own-model' : ''}`} type="text" list=${datalistId(tool)}
                      placeholder=${fromTier ? `${fromTier} (tier)` : 'tool default (tier)'}
                      aria-label=${`${a.label} own ${harnessLabel(tool)} model`}
                      title=${own.trim() ? 'Own model: this agent ignores its tier in this tool' : 'Follows its tier; type a model to override'}
                      value=${own}
                      onInput=${(e) => { const value = e.currentTarget.value; setOwnPatch((p) => ({ ...p, [`${a.name}/${tool}`]: value })); }} />
                  </td>`;
                })}
              </tr>`)}
            </tbody>
          </table>
        </div>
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
