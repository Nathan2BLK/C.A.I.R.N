// The shelf at the foot of the window: cards kept aside from any screen, and the table that compares them.
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { useStore } from '../lib/hooks.mjs';
import { shelf, letGo, clearShelf } from '../lib/shelf.mjs';
import { comparable, compareRows } from '../lib/shelf-model.mjs';
import { thing, thingKind } from '../lib/things.mjs';
import { plural } from '../lib/format.mjs';
import { Button, IconButton, Switch } from './controls.mjs';
import { Dialog } from './overlay.mjs';
import { Icon } from './icons.mjs';

const WORD = { pack: 'pack', agent: 'agent', brain: 'brain', proposal: 'improvement', session: 'session', 'pack-agent': 'agent', 'pack-skill': 'skill', 'pack-mode': 'mode', run: 'hand-off', ask: 'request', trace: 'session' };

function Cell({ cell }) {
  if (cell.list) return cell.list.length ? html`<ul class="cmp-list">${cell.list.map((x) => html`<li key=${x.name} class=${x.shared ? 'is-shared' : 'is-only'}>${x.name}</li>`)}</ul>` : html`<span class="faint">None</span>`;
  return cell.text === null ? html`<span class="faint">Not known</span>` : cell.text;
}

function Compare({ kind, items }) {
  const [only, setOnly] = useState(false);
  const rows = compareRows(items);
  const differ = rows.filter((r) => !r.same);
  const shown = only ? differ : rows;
  return html`<div class="cmp">
    <div class="cmp-tools"><span class="muted small">${differ.length ? `${plural(differ.length, 'line')} of ${rows.length} differ. A filled mark is only on that side.` : 'Nothing differs in what the cards show.'}</span>
      ${differ.length && differ.length < rows.length ? html`<span class="cmp-only"><${Switch} size="sm" checked=${only} onChange=${setOnly} label="Show only what differs" word=${false} /><span class="small" aria-hidden="true">Only what differs</span></span>` : null}</div>
    <div class="table-scroll"><table class="cmp-table">
      <caption class="sr-only">${`${items.length} ${WORD[kind] || kind}s side by side`}</caption>
      <thead><tr><td></td>${items.map((i) => html`<th scope="col" key=${i.key}>
        <span class="cmp-head">${i.art || html`<span class="thing-card-icon" aria-hidden="true"><${Icon} name=${i.icon} size=${18} /></span>`}<span><span class="thing-card-kind">${i.kindLabel}</span><strong>${i.title}</strong></span></span></th>`)}</tr></thead>
      <tbody>${shown.map((r) => html`<tr key=${r.label} class=${r.same ? 'is-same' : ''}><th scope="row">${r.label}</th>${r.cells.map((c, i) => html`<td key=${items[i].key}><${Cell} cell=${c} /></td>`)}</tr>`)}</tbody>
    </table></div>
  </div>`;
}

export function Shelf() {
  const { items, comparing, catching } = useStore(shelf);
  const groups = comparable(items);
  const open = groups.find((g) => g.kind === comparing) || null;
  const visible = items.length > 0 || catching;
  useEffect(() => { document.documentElement.classList.toggle('has-shelf', visible); return () => document.documentElement.classList.remove('has-shelf'); }, [visible]);
  return html`
    ${visible ? html`<section class=${`shelf ${catching ? 'is-catching' : ''}`} aria-label="Cards kept aside">
      ${items.length ? html`<ul class="shelf-items">${items.map((i) => html`<li key=${i.key} class="shelf-item" ...${thing('kept', i.key, i)}>
        ${i.actions[0] && i.actions[0].href ? html`<a href=${i.actions[0].href} class="shelf-name"><${Icon} name=${i.icon} size=${15} /><span class="truncate">${i.title}</span></a>`
          : html`<button type="button" class="shelf-name" onClick=${() => i.actions[0] && i.actions[0].run && i.actions[0].run()}><${Icon} name=${i.icon} size=${15} /><span class="truncate">${i.title}</span></button>`}
        <${IconButton} icon="close" size="sm" label=${`Let go of ${i.title}`} onClick=${() => letGo(i.key)} />
      </li>`)}</ul>` : null}
      ${catching ? html`<p class="shelf-hint small">Let go to keep it here</p>`
        : groups.length ? groups.map((g) => html`<${Button} key=${g.kind} size="sm" variant="primary" onClick=${() => shelf.set({ comparing: g.kind })}>${`Compare ${plural(g.items.length, WORD[g.kind] || g.kind)}`}</${Button}>`)
          : html`<p class="shelf-hint small">Keep another ${WORD[thingKind(items[0].key)] || 'one'} to compare them</p>`}
      ${items.length > 1 && !catching ? html`<${Button} size="sm" variant="ghost" onClick=${clearShelf}>Clear</${Button}>` : null}
    </section>` : null}
    <${Dialog} open=${!!open} size="lg" className="cmp-dialog" title="Side by side" onClose=${() => shelf.set({ comparing: null })}>${open ? html`<${Compare} kind=${open.kind} items=${open.items} />` : null}</${Dialog}>`;
}
