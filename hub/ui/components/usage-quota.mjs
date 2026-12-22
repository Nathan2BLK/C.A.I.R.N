// Quota cards for the Usage screen: one card per tool found on this laptop, never one total.
// Wired in screens/usage.mjs after the numbers strip (and in the empty states); styles in styles/screens/usage-quota.css.
// Each card: used / limit bar with the 80% and 100% marks and the projected end of cycle, reset date,
// pace per day, money only when you entered a rate, and freshness. The Copilot card offers both ways
// to know the quota: read it from GitHub (opt-in, previewed consent) or enter it yourself.
// Data: GET /api/usage `quota` (docs/hub/API.md). Writes: PUT /api/settings `usage` and the actions
// usage-quota-access (grant or revoke) and usage-quota-refresh, each previewed before it runs.
import { html, useState } from '../vendor/preact-htm.mjs';
import { action, apiMode, putSettings } from '../lib/api.mjs';
import { invalidate } from '../lib/hooks.mjs';
import { Card } from './card.mjs';
import { Badge, Precision } from './badge.mjs';
import { Button } from './controls.mjs';
import { Icon } from './icons.mjs';
import { Notice } from './page.mjs';
import { toast } from './toast.mjs';
import { plainNote, plural, dateWords } from '../lib/format.mjs';
import { manualPatch, quotaCards } from './usage-quota-model.mjs';

const refresh = async (onChanged) => { await invalidate('/api/usage'); if (onChanged) onChanged(); };
const mockMode = () => apiMode().mode === 'mock';

async function saveUsage(patch, onChanged, what) {
  if (mockMode()) {
    toast({ tone: 'info', title: 'Sample data: not saved', body: `On your own data, this saves ${what} in ~/.cairn/hub/settings.json.` });
    return;
  }
  await putSettings({ usage: patch });
  toast({ tone: 'ok', title: `${what[0].toUpperCase()}${what.slice(1)} saved`, body: 'The quota card is recomputed with it.' });
  await refresh(onChanged);
}

function Meter({ card }) {
  return html`<div class="uqq-meter">
    <p class="uqq-headline">
      <span class="num uqq-used">${card.usedText}</span>
      <span class="uqq-of">${card.limitText ? html`of <span class="num">${card.limitText}</span> ${card.unitWord}` : `${card.unitWord} this cycle`}</span>
      <${Precision} exact compact />
      <${Badge} tone=${card.level.tone} icon=${card.level.icon}>${card.level.word}</${Badge}>
    </p>
    ${card.bar ? html`<svg class="uqq-bar" viewBox="0 0 100 10" preserveAspectRatio="none" role="img" aria-label=${card.summary}>
      <rect class="uqq-bar-bg" x="0" y="2" width="100" height="6" rx="3" />
      ${card.bar.projection > card.bar.used ? html`<rect class=${`uqq-bar-projection tone-${card.level.tone}`} x=${card.bar.used} y="2" width=${card.bar.projection - card.bar.used} height="6" />` : null}
      <rect class=${`uqq-bar-used series-${card.series}`} x="0" y="2" width=${Math.max(card.bar.used, 0.8)} height="6" rx="3" />
      <line class="uqq-bar-mark" x1=${card.bar.orange} x2=${card.bar.orange} y1="0" y2="10" vector-effect="non-scaling-stroke" />
      <line class="uqq-bar-limit" x1=${card.bar.limit} x2=${card.bar.limit} y1="0" y2="10" vector-effect="non-scaling-stroke" />
    </svg>
    <p class="uqq-legend faint small"><span><span class=${`uqq-key is-used swatch series-${card.series}`} aria-hidden="true"></span>used ${card.pctText}</span><span><span class="uqq-key is-projection" aria-hidden="true"></span>projected at reset</span><span>marks at 80% and 100%</span></p>`
    : html`<p class="sr-only">${card.summary}</p>`}
  </div>`;
}

function Facts({ card }) {
  return html`<dl class="facts uqq-facts">
    <div><dt>Resets</dt><dd><span class="num">${card.resetText}</span>${card.resetSource ? html`<span class="faint small">${card.resetSource}</span>` : null}</dd></div>
    ${card.limitText ? html`<div><dt>Quota</dt><dd><span class="num">${card.limitText} ${card.unitWord}</span>${card.limitSource ? html`<span class="faint small">${card.limitSource}</span>` : null}</dd></div>` : null}
    <div><dt>At this pace</dt><dd><span class="num">${card.projectionText}</span></dd></div>
    <div><dt>Pace</dt><dd><span class="num">${card.paceText}</span><span class="faint small">since the cycle started</span></dd></div>
    ${card.daysOffText ? html`<div><dt>Days off</dt><dd><span>${card.daysOffText}</span><a class="faint small" href="#/settings/forecast">Change in Settings</a></dd></div>` : null}
    ${card.moneyText ? html`<div><dt>Money</dt><dd><span class="num">${card.moneyText}</span></dd></div>` : null}
    ${card.reportedText ? html`<div><dt>Reported</dt><dd><span class="num">${card.reportedText}</span>${card.recentText ? html`<span class="faint small">${card.recentText}</span>` : null}</dd></div>` : null}
  </dl>
  ${card.overageText ? html`<p class="small uqq-overage">${card.overageText}</p>` : null}`;
}

function Consent({ plan, grant, busy, onConfirm, onCancel }) {
  const items = grant
    ? [plan.calls ? `Calls ${plan.calls}.` : null, plan.undocumented, plan.token, plan.frequency, plan.proxy, plan.stores, plan.fallback, plan.revoke].filter(Boolean)
    : [plan.revoke].filter(Boolean);
  return html`<div class="uqq-consent" role="group" aria-label=${grant ? 'Allow GitHub access: what it does' : 'Revoke GitHub access'}>
    <p class="uqq-consent-title">${grant ? 'Before you allow it' : 'Revoke GitHub access'}</p>
    <ul class="uqq-consent-list">${items.map((item) => html`<li>${item}</li>`)}</ul>
    ${plan.writes && plan.writes.length ? html`<p class="faint small">Writes: <span class="num">${plan.writes.join(' · ')}</span></p>` : null}
    <div class="uqq-actions">
      <${Button} variant=${grant ? 'primary' : 'danger'} size="sm" icon=${grant ? 'shield' : 'close'} busy=${busy} onClick=${onConfirm}>${grant ? 'Allow access' : 'Revoke access'}</${Button}>
      <${Button} variant="ghost" size="sm" onClick=${onCancel} disabled=${busy}>Cancel</${Button}>
    </div>
  </div>`;
}

function GithubOption({ card, onChanged }) {
  const g = card.github;
  const [consent, setConsent] = useState(null);
  const [busy, setBusy] = useState(false);
  const fail = (title, err) => toast({ tone: 'error', title, body: err.message, timeout: 9000 });

  const preview = async (grant) => {
    setBusy(true);
    try {
      const env = await action('usage-quota-access', { grant, preview: true });
      setConsent({ grant, plan: env.data.plan || {} });
    } catch (err) { fail('Could not prepare the change', err); } finally { setBusy(false); }
  };
  const apply = async () => {
    setBusy(true);
    try {
      const env = await action('usage-quota-access', { grant: consent.grant });
      const notes = env.notes || [];
      toast({ tone: notes.length ? 'warn' : 'ok', title: consent.grant ? 'GitHub access allowed' : 'GitHub access revoked', body: notes[0] || (consent.grant ? 'The Copilot quota now comes from GitHub.' : 'The Copilot quota now comes from the values you enter.') });
      setConsent(null);
      await refresh(onChanged);
    } catch (err) { fail('The change did not apply', err); } finally { setBusy(false); }
  };
  const refetch = async () => {
    setBusy(true);
    try {
      await action('usage-quota-refresh', { preview: true });
      const env = await action('usage-quota-refresh', {});
      const notes = env.notes || [];
      toast({ tone: notes.length ? 'warn' : 'ok', title: notes.length ? 'Copilot quota not refreshed' : 'Copilot quota refreshed', body: notes[0] || 'Read from GitHub just now.' });
      await refresh(onChanged);
    } catch (err) { fail('Refresh failed', err); } finally { setBusy(false); }
  };

  return html`<div class=${`uqq-option ${g.inUse ? 'is-on' : ''}`}>
    <h3 class="uqq-option-title"><${Icon} name="shield" size=${16} /> From GitHub, with your permission</h3>
    <p class="small muted">Cairn asks GitHub for your quota and reset date with the GitHub CLI you are already signed in with. Off until you allow it. GitHub does not document this API, so it may stop working; your entered values are used then.</p>
    ${g.enabled ? html`<p class="small uqq-status"><${Badge} tone=${g.lastError ? 'warn' : 'ok'}>${g.lastError ? 'Check' : 'On'}</${Badge}>
        <span>${g.grantedText} · ${g.lastFetchText} · undocumented API</span></p>
      ${g.lastError ? html`<${Notice} tone="warn" className="uqq-notice">Last refresh failed: ${g.lastError}. Using ${g.inUse ? 'the last quota GitHub gave' : 'the values you entered'}.</${Notice}>` : null}` : null}
    ${consent ? html`<${Consent} plan=${consent.plan} grant=${consent.grant} busy=${busy} onConfirm=${apply} onCancel=${() => setConsent(null)} />`
      : html`<div class="uqq-actions">
        ${g.enabled
          ? html`<${Button} size="sm" icon="refresh" busy=${busy} onClick=${refetch}>Refresh now</${Button}>
            <${Button} size="sm" variant="ghost" disabled=${busy} onClick=${() => preview(false)}>Revoke…</${Button}>`
          : html`<${Button} size="sm" icon="shield" busy=${busy} onClick=${() => preview(true)}>Allow GitHub access…</${Button}>`}
      </div>`}
  </div>`;
}

function ManualOption({ card, onChanged }) {
  const form = card.form || {};
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [resetDate, setResetDate] = useState(null);
  const submit = async (event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    let patch;
    try {
      patch = manualPatch({ entitlement: data.get('entitlement'), resetDate: data.get('resetDate'), rateAmount: data.get('rateAmount'), rateCurrency: data.get('rateCurrency') });
    } catch (err) { setError(err.message); return; }
    setError(null);
    setBusy(true);
    try { await saveUsage({ copilot: patch }, onChanged, 'your GitHub Copilot quota'); } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  const id = (name) => `uqq-copilot-${name}`;
  return html`<form class=${`uqq-option ${!card.github.inUse ? 'is-on' : ''}`} onSubmit=${submit} novalidate>
    <h3 class="uqq-option-title"><${Icon} name="edit" size=${16} /> Enter it yourself</h3>
    <p class="small muted">Your monthly quota and next reset date, as your plan shows them. Nothing leaves this laptop.</p>
    <div class="uqq-fields">
      <label class="field" for=${id('entitlement')}><span class="field-label">Monthly quota (AIU)</span>
        <input class="input num" id=${id('entitlement')} name="entitlement" type="number" min="1" step="any" inputmode="decimal" value=${form.entitlement ?? ''} placeholder="Your plan's limit" /></label>
      <label class="field" for=${id('reset')}><span class="field-label">Next reset date</span>
        <input class="input num" id=${id('reset')} name="resetDate" type="date" lang="en-GB" value=${form.resetDate || ''} aria-describedby=${id('reset-words')} onInput=${(e) => setResetDate(e.currentTarget.value)} />
        <span class="field-hint date-words" id=${id('reset-words')}>${dateWords(resetDate ?? form.resetDate) || 'Pick the day your plan resets.'}</span></label>
    </div>
    <details class="uqq-rate" open=${!!card.rate}>
      <summary class="small">Show money (optional rate per credit)</summary>
      <div class="uqq-fields">
        <label class="field" for=${id('rate')}><span class="field-label">Amount per credit</span>
          <input class="input num" id=${id('rate')} name="rateAmount" type="number" min="0" step="any" inputmode="decimal" value=${card.rate ? card.rate.amount : ''} placeholder="0.01" /></label>
        <label class="field" for=${id('currency')}><span class="field-label">Currency</span>
          <input class="input num uqq-currency" id=${id('currency')} name="rateCurrency" maxlength="3" autocomplete="off" value=${card.rate ? card.rate.currency : ''} placeholder="EUR" /></label>
      </div>
    </details>
    ${error ? html`<p class="small tone-error" role="alert">${error}</p>` : null}
    <div class="uqq-actions"><${Button} type="submit" size="sm" busy=${busy}>Save quota</${Button}></div>
  </form>`;
}

function KiroRate({ card, onChanged }) {
  const [error, setError] = useState(null);
  const submit = async (event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    let rate;
    try { rate = manualPatch({ entitlement: '1', rateAmount: data.get('rateAmount'), rateCurrency: data.get('rateCurrency') }).rate; } catch (err) { setError(err.message); return; }
    setError(null);
    try { await saveUsage({ kiro: { rate } }, onChanged, 'your Kiro rate'); } catch (err) { setError(err.message); }
  };
  return html`<details class="uqq-rate" open=${!!card.rate}>
    <summary class="small">Show money for Kiro (optional rate per credit)</summary>
    <form onSubmit=${submit} novalidate>
      <div class="uqq-fields">
        <label class="field" for="uqq-kiro-rate"><span class="field-label">Amount per credit</span>
          <input class="input num" id="uqq-kiro-rate" name="rateAmount" type="number" min="0" step="any" inputmode="decimal" value=${card.rate ? card.rate.amount : ''} /></label>
        <label class="field" for="uqq-kiro-currency"><span class="field-label">Currency</span>
          <input class="input num uqq-currency" id="uqq-kiro-currency" name="rateCurrency" maxlength="3" autocomplete="off" value=${card.rate ? card.rate.currency : ''} placeholder="USD" /></label>
      </div>
      ${error ? html`<p class="small tone-error" role="alert">${error}</p>` : null}
      <div class="uqq-actions"><${Button} type="submit" size="sm">Save rate</${Button}></div>
    </form>
  </details>`;
}

function QuotaCard({ card, onChanged }) {
  return html`<${Card} id=${`quota-${card.tool}`} className=${card.available ? '' : 'uqq-unavailable'} title=${card.title} generatedAt=${card.available ? card.freshnessAt : undefined} staleAfter=${card.tool === 'copilot' ? 60 : 1440}>
    ${!card.available ? html`<div class="uqq-ghost" aria-hidden="true">
        <svg class="meter-bar uqq-ghost-bar" viewBox="0 0 100 8" preserveAspectRatio="none"><rect class="uqq-ghost-track" x="0.5" y="0.5" width="99" height="7" rx="1" /></svg>
        <span class="faint small">No limit known: no percentage, only what was used.</span>
      </div>
      <p class="muted small uqq-reason">${card.reason}</p>` : html`
      <${Meter} card=${card} />
      ${card.needsQuota ? html`<${Notice} tone="info" className="uqq-notice">No quota known, so no percentage yet: ${card.tool === 'copilot' ? 'enter your monthly quota below, or let Cairn read it from GitHub.' : 'open Kiro once so it records its limit.'}</${Notice}>` : null}
      <${Facts} card=${card} />
      ${card.tool === 'copilot' ? html`<div class="uqq-choice" role="group" aria-label="Where the Copilot quota comes from">
          <${GithubOption} card=${card} onChanged=${onChanged} />
          <${ManualOption} card=${card} onChanged=${onChanged} />
        </div>` : html`<${KiroRate} card=${card} onChanged=${onChanged} />`}
      ${card.notes.length ? html`<details class="server-notes"><summary>How this is computed: ${plural(card.notes.length, 'note')}</summary><ul>${card.notes.map((n) => html`<li>${plainNote(n)}</li>`)}</ul></details>` : null}`}
  </${Card}>`;
}

/** <UsageQuota quota=${res.data.quota} onChanged=${res.reload} /> */
export function UsageQuota({ quota, onChanged, sources = null, names = {} }) {
  if (!quota) {
    return html`<${Notice} tone="info" className="uqq-notice">Quotas need a newer Cairn that reports them: update Cairn and restart it.</${Notice}>`;
  }
  const cards = quotaCards(quota, new Date(), { sources, names });
  return html`<section class="uqq" aria-label="Quota per tool">
    <div class="uqq-grid">${cards.map((card) => html`<${QuotaCard} key=${card.tool} card=${card} onChanged=${onChanged} />`)}</div>
  </section>`;
}
