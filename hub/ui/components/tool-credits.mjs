// Several AI tools side by side, never in one total: each tool keeps its own unit (AIU, Kiro credits...).
// <ToolMix credits> draws who did the work this week as one bar split by sessions (the one measure all
// tools share); <ToolCreditLines credits> lists each tool's own number under it. Both take
// lib/model-tools.mjs creditSources() entries. A tool comes first only when it did most sessions.
import { html } from '../vendor/preact-htm.mjs';
import { fmtUnit, fmtInt, plural } from '../lib/format.mjs';
import { unitLabel } from '../lib/model.mjs';

export const TOOL_TONE = { 'claude-code': 'tool-claude', copilot: 'tool-copilot', vscode: 'tool-copilot', kiro: 'tool-kiro' };
const SWATCH = { 'tool-claude': 'var(--p-sunrise-500, #ff8a4c)', 'tool-copilot': 'var(--p-sky-500, #3a8bff)', 'tool-kiro': 'var(--p-twilight-500, #8b78ff)' };
const swatch = (source) => SWATCH[TOOL_TONE[source]] || 'var(--accent)';

/** One bar split by each tool's share of this week's sessions (null when one tool or no session). */
export function ToolMix({ credits = [] }) {
  const total = credits.reduce((s, c) => s + (c.sessions || 0), 0);
  if (credits.length < 2 || !total) return null;
  let x = 0;
  return html`<svg class="tool-mix" viewBox="0 0 100 6" preserveAspectRatio="none" role="img" width="72" height="6"
    aria-label=${credits.map((c) => `${c.name} ${plural(c.sessions, 'session')}`).join(', ')}>
    ${credits.filter((c) => c.sessions > 0).map((c) => {
      const w = (c.sessions / total) * 100;
      const rect = html`<rect x=${x} y="0" width=${Math.max(w - 1, 1)} height="6" rx="1.5" fill=${swatch(c.source)}><title>${c.name}: ${plural(c.sessions, 'session')}</title></rect>`;
      x += w;
      return rect;
    })}
  </svg>`;
}

/** "Claude Code · not read yet  Copilot · 12.3 AIU · 4 sessions" as compact lines. */
export function ToolCreditLines({ credits = [], skipFirst = false }) {
  const list = skipFirst ? credits.slice(1) : credits;
  if (!list.length) return null;
  return html`<span class="tool-credit-lines">
    ${list.map((c) => html`<span class="tool-credit-line" key=${c.source} style="display:block">
      <span class="tool-swatch" aria-hidden="true" style=${`display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:4px;background:${swatch(c.source)}`}></span>
      <span>${c.name}</span>
      ${!c.measured ? html` <span class="faint">· not read yet</span>`
        : c.empty ? html` <span class="faint">· no session</span>`
          : html` · <span class="num">${fmtUnit(c.unit, c.total)}</span> ${unitLabel(c.unit)}${c.exact ? '' : ' (est.)'} <span class="faint">· ${fmtInt(c.sessions)}</span>`}
    </span>`)}
  </span>`;
}

/** The credits tile of Home's number strip, for one or several tools. */
export function creditsKpi(m, { fallback }) {
  const credits = m.credits || [];
  if (!credits.length) return fallback;
  const several = credits.length > 1;
  // Several tools and no usage that puts one forward: no tool is first, they sit side by side.
  if (several && !credits.some((c) => c.lead)) {
    return {
      id: 'credits', label: 'Credits by tool, last 7 days', href: fallback.href,
      value: fmtInt(credits.length), unit: 'tools, each in its own unit',
      visual: html`<${ToolMix} credits=${credits} />`,
      hint: html`<${ToolCreditLines} credits=${credits} />`,
    };
  }
  const lead = credits[0];
  const base = { id: 'credits', label: several ? 'Credits by tool, last 7 days' : 'Credits, last 7 days', href: fallback.href };
  const value = !lead.measured ? '–' : lead.empty ? '0' : fmtUnit(lead.unit, lead.total);
  const unit = lead.measured && lead.unit ? `${lead.name} · ${unitLabel(lead.unit)}` : lead.name;
  const own = !lead.measured ? `Cairn does not read ${lead.name} usage yet.` : lead.empty ? `No ${lead.name} session this week.` : null;
  return {
    ...base, value, unit, precision: lead.measured && !lead.empty ? lead.exact : undefined,
    visual: html`<${ToolMix} credits=${credits} />`,
    hint: several ? html`${own ? html`<span>${own} </span>` : null}<${ToolCreditLines} credits=${credits} skipFirst />` : (own || `${lead.name} counts its own credits; Cairn reads them exactly.`),
  };
}
