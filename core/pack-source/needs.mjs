// What a pack needs, as a report a person can act on: each dependency, where it comes from, whether it is
// there, and, for a tool Cairn knows how to install, the proposal. Nothing here installs or runs anything:
// an offer is data (core/engines/offers.mjs) that the person confirms step by step. Engines are the only
// dependencies Cairn can detect; programs, services, apps and accounts are listed with their reason and
// marked `unchecked` rather than guessed.
import { checkEngines } from '../engines/check.mjs';
import { installOffers } from '../engines/offers.mjs';

/**
 * @param {object} card a pack card (core/pack-source/card.mjs)
 * @param {{check?: boolean, platform?: string, detect?: Function}} options `check` runs the short version probes of
 *   the engines the pack needs; without it every status is `unchecked`.
 * @returns {{needs: Array<object>, offers: Array<object>, unavailable: Array<object>, checked: boolean}}
 */
export function needsReport(card, { check = false, platform = process.platform, detect } = {}) {
  const needs = (card?.measured?.needs ?? []).map((need) => ({ ...need, status: 'unchecked' }));
  let offers = [];
  let unavailable = [];
  if (check) {
    const engines = needs.filter(({ kind }) => kind === 'engine');
    if (engines.length) {
      try {
        const result = checkEngines({
          requirements: engines.map(({ id, range, optional }) => ({ pack: card.pack?.id ?? '', id, range: range ?? '*', optional: Boolean(optional) })),
          platform, ...(detect ? { detect } : {}),
        });
        for (const item of result.engines) {
          const need = needs.find(({ kind, id }) => kind === 'engine' && id === item.id);
          if (need) need.status = item.status;
        }
        const missing = needs.filter(({ kind, status }) => kind === 'engine' && ['missing', 'too-old'].includes(status)).map(({ id }) => id);
        ({ offers, unavailable } = installOffers(missing, { platform }));
      } catch (error) {
        // A probe that fails leaves the needs unchecked: the report is still produced.
        for (const need of needs.filter(({ kind }) => kind === 'engine')) need.status = 'unchecked';
        unavailable = [{ engine: '*', reason: `the check could not run: ${String(error.message).slice(0, 120)}` }];
      }
    }
  }
  return { needs, offers, unavailable, checked: check };
}

const STATUS_TEXT = Object.freeze({
  ok: 'found', missing: 'not found', 'too-old': 'found, but too old', 'version-unknown': 'found, version unreadable',
  'optional-missing': 'not found (optional)', unchecked: 'not checked',
});

/** The report as lines for a terminal. Proposals are shown, never run. */
export function formatNeeds(report, { id = 'this pack' } = {}) {
  if (report.needs.length === 0) return [`${id} lists no dependency Cairn can see.`];
  const lines = [`What ${id} needs:`];
  for (const need of report.needs) {
    const range = need.range && need.range !== '*' ? ` ${need.range}` : '';
    lines.push(`  - ${need.name}${range}${need.optional ? ' (optional)' : ''} [${need.kind}] ${STATUS_TEXT[need.status] ?? need.status}`);
    lines.push(`      from: ${need.from.join(', ')}${need.why ? `; why: ${need.why}` : ''}${need.url ? `; ${need.url}` : ''}`);
  }
  for (const offer of report.offers) {
    lines.push(`  Proposal for ${offer.title} on ${offer.platform} (Cairn runs nothing; you confirm each step):`);
    for (const step of offer.steps) lines.push(`      ${step.index}. ${step.summary}`);
  }
  for (const item of report.unavailable) lines.push(`  ${item.engine}: ${item.reason}`);
  if (!report.checked && report.needs.some(({ kind }) => kind === 'engine')) lines.push('  Run `cairn pack card <pack> --check` to look for the tools it needs.');
  return lines;
}
