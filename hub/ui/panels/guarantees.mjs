// Control › Guarantees: what Cairn promises, checked on this computer (GET /api/guarantees, the same
// answer as `cairn guarantees --json`). The look only reads: nothing changes, nothing goes online and
// no model is called. The panel contract (title, lede, Tile, Page, useSignal) is components/control-panel.mjs.
import { html } from '../vendor/preact-htm.mjs';
import { useResource } from '../lib/hooks.mjs';
import { guaranteesModel } from '../lib/model-guarantees.mjs';
import { Badge } from '../components/badge.mjs';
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
  return html`<div class="cp-guarantees-tile">
    <p class="cp-guarantees-tile-line"><${Badge} tone=${model.tone}>${model.headline}</${Badge}></p>
    <p class="cp-guarantees-tile-detail">${model.detail}</p>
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
