// Team Model card: edit each agent's tier and each tool's tier->model mapping, then Apply (preview, then write).
// Edits accumulate locally (a patch); nothing changes until Apply is confirmed (components/overlay.mjs ConfirmDialog).
import { html, useMemo, useState } from '../vendor/preact-htm.mjs';
import { confirmAction } from '../lib/ui.mjs';
import { TIER_INFO, toolAppliesTo } from '../lib/model-team.mjs';
import { Card } from './card.mjs';
import { Button, IconButton } from './controls.mjs';
import { Icon } from './icons.mjs';

const TIER_OPTIONS = Object.keys(TIER_INFO);
const BUILTIN_PRESET_NAMES = new Set(['balanced', 'economy', 'max-quality']);

/** <TeamModelCard m={teamModel(...)} /> */
export function TeamModelCard({ m }) {
  const agents = useMemo(() => [m.lead, ...m.specialists].filter(Boolean), [m.lead, m.specialists]);
  const tools = m.models.tools || [];
  const [tierPatch, setTierPatch] = useState({});
  const [modelPatch, setModelPatch] = useState({});
  const [presetName, setPresetName] = useState('');

  const tierFor = (name) => (name in tierPatch ? tierPatch[name] : agents.find((a) => a.name === name)?.effectiveTier ?? null);
  const modelFor = (tool, tier) => {
    const key = `${tool}/${tier}`;
    if (key in modelPatch) return modelPatch[key];
    return m.models.modelMappings?.[tool]?.[tier] ?? '';
  };

  const setTier = (name, tier) => setTierPatch((p) => ({ ...p, [name]: tier }));
  const setModel = (tool, tier, value) => setModelPatch((p) => ({ ...p, [`${tool}/${tier}`]: value }));

  const dirty = Object.keys(tierPatch).length > 0 || Object.keys(modelPatch).length > 0;

  const buildTierOverrides = () => {
    const tierOverrides = {};
    for (const [name, tier] of Object.entries(tierPatch)) {
      const current = agents.find((a) => a.name === name)?.defaultTier;
      tierOverrides[name] = tier === current ? null : tier; // back to the pack default clears the override
    }
    return tierOverrides;
  };

  const buildPatch = () => {
    const tierOverrides = buildTierOverrides();
    const modelMappings = {};
    for (const [key, value] of Object.entries(modelPatch)) {
      const [tool, tier] = key.split('/');
      modelMappings[tool] = modelMappings[tool] || {};
      modelMappings[tool][tier] = value.trim() ? value.trim() : null;
    }
    const patch = {};
    if (Object.keys(tierOverrides).length) patch.tierOverrides = tierOverrides;
    if (Object.keys(modelMappings).length) patch.modelMappings = modelMappings;
    return patch;
  };

  const reset = () => { setTierPatch({}); setModelPatch({}); };

  const apply = () => confirmAction({
    action: 'team-model', params: buildPatch(),
    title: 'Apply model tiers and mappings', verb: 'Apply', tone: 'primary',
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

  return html`<${Card} id="tm-models" title="Model tiers" count=${agents.length}
    footer=${html`<span class="faint small">A model id is free text: it must match a model the tool itself offers (Kiro's /model command, Copilot's model picker). Leaving a cell empty lets the tool use its own default. Kiro only renders a separate agent file for the coordinator, so a Kiro model only takes effect there; specialists' Kiro cells are disabled.</span>`}>
    <div class="card-pad tm-models-pad">
      ${m.models.quotaSuggestion ? html`<p class="tm-models-suggestion"><${Icon} name="info" size=${14} /> ${m.models.quotaSuggestion}</p>` : null}
      <div class="tm-models-presets" role="group" aria-label="Economic presets">
        <span class="faint small">Economic presets:</span>
        ${Object.keys(m.models.presets).map((name) => html`<span class="tm-preset-chip" key=${name}>
          <${Button} size="sm" variant=${m.models.activePreset === name ? 'primary' : 'secondary'} aria-pressed=${m.models.activePreset === name ? 'true' : 'false'} onClick=${() => applyPreset(name)}>${name}</${Button}>
          ${!BUILTIN_PRESET_NAMES.has(name) ? html`<${IconButton} icon="close" size="sm" label=${`Delete the "${name}" preset`} onClick=${() => deletePreset(name)} />` : null}
        </span>`)}
      </div>
      <div class="tm-models-save">
        <label class="field tm-models-save-field">
          <span class="field-label">Save the current tiers as a preset</span>
          <input class="input" type="text" value=${presetName} placeholder="preset-name" onInput=${(e) => setPresetName(e.currentTarget.value)} />
        </label>
        <${Button} size="sm" icon="check" disabled=${!presetName.trim()} onClick=${savePreset}>Save as preset</${Button}>
      </div>
      <div class="tm-table-wrap">
        <table class="tm-table tm-models-table">
          <thead><tr>
            <th scope="col">Role</th>
            <th scope="col">Tier</th>
            ${tools.map((tool) => html`<th scope="col" key=${tool}>${tool}</th>`)}
          </tr></thead>
          <tbody>
            ${agents.map((a) => html`<tr key=${a.name}>
              <th scope="row">${a.label}</th>
              <td>
                <select class="input" value=${tierFor(a.name)} onChange=${(e) => setTier(a.name, e.currentTarget.value)}>
                  ${TIER_OPTIONS.map((tier) => html`<option key=${tier} value=${tier}>${TIER_INFO[tier].label}</option>`)}
                </select>
              </td>
              ${tools.map((tool) => {
                const applies = toolAppliesTo(tool, a.name);
                return html`<td key=${tool}>
                  <input class="input" type="text" disabled=${!applies}
                    placeholder=${applies ? 'tool default' : 'no model slot'}
                    title=${applies ? '' : `${tool} only renders a separate agent file for the coordinator; this role has no model slot in ${tool}`}
                    aria-disabled=${applies ? undefined : 'true'}
                    value=${applies ? modelFor(tool, tierFor(a.name)) : ''}
                    onInput=${(e) => setModel(tool, tierFor(a.name), e.currentTarget.value)} />
                </td>`;
              })}
            </tr>`)}
          </tbody>
        </table>
      </div>
      <div class="tm-models-foot">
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
