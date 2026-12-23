// Control panel slot "guarantees": the promises of Cairn, checked on this laptop.
// Fill it with the object panels/index.mjs describes (id: 'guarantees', title, lede, Tile, Page?, useSignal?).
export default null;
// Control › Guarantees: what Cairn promises, checked on this computer (GET /api/guarantees, the same
// answer as `cairn guarantees --json`). The look only reads: nothing changes, nothing goes online and
// no model is called. The panel contract (title, lede, Tile, Page, useSignal) is panels/index.mjs.
import { html } from '../vendor/preact-htm.mjs';
import { useResource } from '../lib/hooks.mjs';
import { guaranteesModel } from '../lib/model-guarantees.mjs';
import { Readout, ReadoutRow } from '../components/control-panel.mjs';
import { Notice } from '../components/page.mjs';
import { ErrorState, Skeleton } from '../components/states.mjs';
import { GuaranteesList } from '../components/guarantees-list.mjs';

const RESOURCE = '/api/guarantees';

function useGuarantees() {
  const { status, env, error, reload, refreshing } = useResource(RESOURCE);
  return { status, error, reload, refreshing, model: env ? guaranteesModel(env.data) : null };
}

function Tile() {
  const { status, model } = useGuarantees();
  if (!model) return html`<p class="cp-guarantees-tile">${status === 'error' ? 'The promises could not be checked just now.' : 'Checking…'}</p>`;
  const { totals } = model;
  const look = totals.attention + totals.broken;
  return html`<div class="cp-guarantees-tile">
    <${ReadoutRow} label="Promises checked on this computer">
      <${Readout} label="Held" value=${totals.held} hint=${`of ${totals.total} promises`} tone=${look ? undefined : 'ok'} />
      <${Readout} label=${totals.broken ? 'Broken' : 'To look at'} value=${look} tone=${totals.broken ? 'error' : look ? 'attention' : undefined} />
      <${Readout} label="Words only" value=${totals.declared} hint="said, not enforced" />
    </${ReadoutRow}>
    ${totals.unchecked ? html`<p class="cp-guarantees-tile-detail">${totals.unchecked} with nothing to check yet on this computer.</p>` : null}
  </div>`;
}

function Page() {
  const { status, error, reload, refreshing, model } = useGuarantees();
  if (!model) return status === 'error' ? html`<${ErrorState} error=${error} onRetry=${reload} what="the guarantees" />` : html`<${Skeleton} lines=${8} />`;
  return html`<div class="cp-guarantees">
    <${Notice} tone=${model.tone === 'error' ? 'error' : model.tone === 'attention' ? 'warn' : 'ok'}
      action=${{ label: 'Check again', busy: refreshing, onClick: () => reload() }}>
      <strong>${model.headline}.</strong> ${model.detail} Looking changed nothing, went nowhere online and called no model.
    </${Notice}>
    <${GuaranteesList} model=${model} />
    <p class="cp-guarantees-foot">The same list in a terminal: <code>cairn guarantees</code>. Every time Cairn itself went online: <code>cairn guarantees journal</code>.</p>
  </div>`;
}

function useSignal() {
  const { model } = useGuarantees();
  return model ? model.signal : null;
}

export default {
  id: 'guarantees',
  title: 'Guarantees',
  lede: 'What Cairn promises, checked on this computer.',
  icon: 'shield',
  Tile,
  Page,
  useSignal,
};
