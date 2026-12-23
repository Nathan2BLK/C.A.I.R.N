// "Customize": how the Workspace looks and behaves for this person. Every choice applies at once and is kept
// in the hub settings (lib/workspace-prefs.mjs). Layout presets are small drawings of the screen.
import { html } from '../vendor/preact-htm.mjs';
import { CHIPS, DETAILS, LAYOUTS, SIDE_TABS, WORKSPACE_PREFS_DEFAULT, withLayout } from '../lib/workspace-prefs.mjs';
import { FACE_STYLES } from '../lib/agent-face.mjs';
import { AgentFace } from './agent-face.mjs';
import { SIDE_TAB_LABELS } from './ws-side.mjs';
import { Button, Checkbox, Segmented, Switch } from './controls.mjs';
import { Chip } from './ws-controls.mjs';
import { RulesEditor } from './ws-autonomy.mjs';

/** A drawing of a layout: the sessions list, the conversation, the side panel. */
function LayoutArt({ list, side }) {
  return html`<svg class="ws-art" viewBox="0 0 72 44" aria-hidden="true">
    <rect class="ws-art-frame" x="0.5" y="0.5" width="71" height="43" rx="3" />
    ${list ? html`<rect class="ws-art-pane" x="4" y="4" width="14" height="36" rx="1.5" />` : null}
    <rect class="ws-art-main" x=${list ? 21 : 4} y="4" width=${72 - (list ? 21 : 4) - (side ? 22 : 4)} height="36" rx="1.5" />
    ${side ? html`<rect class="ws-art-pane" x="53" y="4" width="15" height="36" rx="1.5" />` : null}
  </svg>`;
}

function Row({ label, hint, children }) {
  return html`<div class="ws-custom-row">
    <div class="ws-custom-label"><span>${label}</span>${hint ? html`<span class="ws-custom-hint">${hint}</span>` : null}</div>
    <div class="ws-custom-control">${children}</div>
  </div>`;
}

/** <Customize prefs onChange />: a chip-like button that opens the panel. `onChange(patch | fn)`. */
export function Customize({ prefs, onChange }) {
  const detail = DETAILS.find((d) => d.value === prefs.detail) || DETAILS[1];
  return html`<${Chip} label="Customize" value="Customize" icon="settings" quiet end wide hint="Layout, agents, level of detail, look and message box">
    ${() => html`<div class="ws-custom">
      <section>
        <h3>Layout</h3>
        <div class="ws-layouts" role="radiogroup" aria-label="Layout">
          ${LAYOUTS.map((l) => html`<button key=${l.value} type="button" role="radio" aria-checked=${String(prefs.layout === l.value)} class=${`ws-layout ${prefs.layout === l.value ? 'is-on' : ''}`}
            title=${l.hint} onClick=${() => onChange((p) => withLayout(p, l.value))}>
            <${LayoutArt} list=${l.list} side=${l.side} /><span>${l.label}</span>
          </button>`)}
        </div>
        <p class="ws-custom-hint">${prefs.layout === 'custom' ? 'Your own mix of panels. ' : ''}Drag the edge of a panel to resize it; the buttons beside the title show or hide each one.</p>
      </section>
      <section>
        <h3>How much of the agents' work you see</h3>
        <${Segmented} size="sm" label="Level of detail" value=${prefs.detail} options=${DETAILS.map((d) => ({ value: d.value, label: d.label, title: d.hint }))} onChange=${(v) => onChange({ detail: v })} />
        <p class="ws-custom-hint">${detail.hint} Ctrl O switches level.</p>
        <${Row} label="Thinking" hint="The agents' reasoning, when the tool sends it.">
          <${Switch} checked=${prefs.thinking} onChange=${(v) => onChange({ thinking: v })} label="Show the agents' thinking" word=${['Shown', 'Hidden']} size="sm" />
        </${Row}>
      </section>
      <section>
        <h3>The agents</h3>
        <div class="ws-faces" role="radiogroup" aria-label="How agents are pictured">
          ${FACE_STYLES.map((f) => html`<button key=${f.value} type="button" role="radio" aria-checked=${String(prefs.faces === f.value)} class=${`ws-layout ${prefs.faces === f.value ? 'is-on' : ''}`}
            title=${f.hint} onClick=${() => onChange({ faces: f.value })}>
            <span class="ws-faces-art">${f.value === 'none' ? html`<span class="ws-faces-name">Aa</span>` : html`<${AgentFace} name="coordinator" status="working" look=${f.value} size=${26} /><${AgentFace} name="planner" status="done" look=${f.value} size=${26} />`}</span>
            <span>${f.label}</span>
          </button>`)}
        </div>
        <p class="ws-custom-hint">${(FACE_STYLES.find((f) => f.value === prefs.faces) || FACE_STYLES[0]).hint} The same agent always gets the same stone.</p>
        <${Row} label="Plan as a cairn" hint="In a session's title bar: a stone set down per finished part.">
          <${Switch} checked=${prefs.progress} onChange=${(v) => onChange({ progress: v })} label="Show the plan as a cairn" word=${['Shown', 'Hidden']} size="sm" />
        </${Row}>
      </section>
      <section>
        <h3>What the agents may do alone</h3>
        <${RulesEditor} />
      </section>
      <section>
        <h3>Side panel</h3>
        <fieldset class="ws-custom-chips">
          <legend>Tabs shown beside a session</legend>
          ${SIDE_TABS.map((tab) => html`<${Checkbox} key=${tab} checked=${prefs.sideTabs.includes(tab)} label=${SIDE_TAB_LABELS[tab]} disabled=${prefs.sideTabs.length === 1 && prefs.sideTabs.includes(tab)}
            onChange=${(on) => onChange((p) => { const next = SIDE_TABS.filter((t) => (t === tab ? on : p.sideTabs.includes(t))); return next.length ? { ...p, sideTabs: next, sideTab: next.includes(p.sideTab) ? p.sideTab : next[0] } : p; })} />`)}
        </fieldset>
      </section>
      <section>
        <h3>Look</h3>
        <${Row} label="Messages"><${Segmented} size="sm" label="Messages" value=${prefs.look}
          options=${[{ value: 'chat', label: 'Chat', title: 'Your messages as bubbles, answers as text' }, { value: 'trail', label: 'Trail', title: 'Everything along one line, a stone per step' }]} onChange=${(v) => onChange({ look: v })} /></${Row}>
        <${Row} label="Width"><${Segmented} size="sm" label="Width" value=${prefs.width}
          options=${[{ value: 'centred', label: 'Centred' }, { value: 'wide', label: 'Full width' }]} onChange=${(v) => onChange({ width: v })} /></${Row}>
        <${Row} label="Spacing"><${Segmented} size="sm" label="Spacing" value=${prefs.density}
          options=${[{ value: 'comfortable', label: 'Comfortable' }, { value: 'compact', label: 'Compact' }]} onChange=${(v) => onChange({ density: v })} /></${Row}>
        <${Row} label="Sessions grouped by"><${Segmented} size="sm" label="Sessions grouped by" value=${prefs.groupBy}
          options=${[{ value: 'state', label: 'State' }, { value: 'folder', label: 'Project' }, { value: 'tool', label: 'Tool' }]} onChange=${(v) => onChange({ groupBy: v })} /></${Row}>
      </section>
      <section>
        <h3>Message box</h3>
        <${Row} label="Send with"><${Segmented} size="sm" label="Send with" value=${prefs.sendKey}
          options=${[{ value: 'enter', label: 'Enter', title: 'Shift Enter makes a new line' }, { value: 'mod-enter', label: 'Ctrl Enter', title: 'Enter makes a new line' }]} onChange=${(v) => onChange({ sendKey: v })} /></${Row}>
        <fieldset class="ws-custom-chips">
          <legend>Settings shown under the text</legend>
          ${CHIPS.map((chip) => html`<${Checkbox} key=${chip.value} checked=${prefs.chips.includes(chip.value)} label=${chip.label}
            onChange=${(on) => onChange((p) => ({ ...p, chips: CHIPS.map((c) => c.value).filter((c) => (c === chip.value ? on : p.chips.includes(c))) }))} />`)}
        </fieldset>
        <p class="ws-custom-hint">A hidden setting keeps its value: the last one you chose, or the tool's default.</p>
      </section>
      <div class="ws-custom-foot">
        <${Button} size="sm" variant="ghost" icon="undo" onClick=${() => onChange((p) => ({ ...WORKSPACE_PREFS_DEFAULT, pinned: p.pinned, last: p.last }))}>Back to Cairn's defaults</${Button}>
      </div>
    </div>`}
  </${Chip}>`;
}
