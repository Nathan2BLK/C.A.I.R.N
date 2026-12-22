// Formatting and plain-language helpers. Every number, date and time shown in the hub goes through here,
// in one locale (en-GB).
import { SCENARIO_CATALOG, checkTitle } from './scenarios.mjs';
import { TOOLS, toolName } from './model-tools.mjs';

export const LOCALE = 'en-GB';
const nf0 = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export const fmtInt = (n) => (n === null || n === undefined || Number.isNaN(n) ? '–' : nf0.format(n));
export const fmt1 = (n) => (n === null || n === undefined || Number.isNaN(n) ? '–' : nf1.format(n));

// nano_aiu -> AIU credits (1 AIU = 1e9 nano AIU, as in core/transcripts/baseline.mjs)
export const aiu = (nano) => (nano === null || nano === undefined ? null : nano / 1e9);
export function fmtCredits(nano) {
  const v = aiu(nano);
  if (v === null) return '–';
  return v >= 100 ? nf0.format(v) : nf1.format(v);
}

// Claude Code tokens, compact: 842, 12.4k, 500k, 3.1M.
const nfUpTo1 = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });
export function fmtTokens(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return '–';
  const a = Math.abs(n);
  if (a >= 1e9) return `${nfUpTo1.format(n / 1e9)}B`;
  if (a >= 1e6) return `${nfUpTo1.format(n / 1e6)}M`;
  if (a >= 1e4) return `${nfUpTo1.format(n / 1e3)}k`;
  return nf0.format(n);
}

// Any native unit: nano_aiu shown as AIU, Claude Code tokens compact, others as they are (one decimal).
export const fmtUnit = (unit, v) => (unit === 'nano_aiu' ? fmtCredits(v) : unit === 'token' ? fmtTokens(v) : fmt1(v));

export const fmtPct = (ratio, digits = 0) => (ratio === null || ratio === undefined ? '–' : `${(ratio * 100).toFixed(digits)}%`);
export const fmtSignedPct = (pct, digits = 0) => (pct === null || pct === undefined ? '–' : `${pct > 0 ? '+' : pct < 0 ? '−' : ''}${Math.abs(pct).toFixed(digits)}%`);

const DAY = 86400000;
export function relTime(iso, now = new Date()) {
  if (!iso) return 'never';
  const t = new Date(iso).getTime();
  const diff = now.getTime() - t;
  const abs = Math.abs(diff);
  const future = diff < 0;
  let s;
  if (abs < 45000 || (future && abs < 300000)) return 'just now'; // small clock skew reads as now
  // X11: number and unit never split across lines ("14 h" stays whole).
  if (abs < 3600000) s = `${Math.round(abs / 60000)}\u00a0min`;
  else if (abs < DAY) s = `${Math.round(abs / 3600000)}\u00a0h`;
  else if (abs < 30 * DAY) s = `${Math.round(abs / DAY)}\u00a0d`;
  else return new Date(iso).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short', year: 'numeric' });
  return future ? `in ${s}` : `${s} ago`;
}

// Freshness: stale when older than staleAfterMin. Returns {label, stale, age}.
export function freshness(iso, staleAfterMin = 60 * 24, now = new Date()) {
  if (!iso) return { label: 'no data yet', stale: true, age: Infinity };
  const age = (now.getTime() - new Date(iso).getTime()) / 60000;
  return { label: relTime(iso, now), stale: age > staleAfterMin, age };
}

// For date-only values (YYYY-MM-DD): today, yesterday, 3 days ago.
export function relDay(ymd, now = new Date()) {
  if (!ymd) return 'never';
  const d = new Date(`${ymd}T00:00:00`); const t = new Date(now); t.setHours(0, 0, 0, 0);
  const n = Math.round((t - d) / 86400000);
  if (n <= 0) return 'today';
  if (n === 1) return 'yesterday';
  if (n < 30) return `${n} days ago`;
  return d.toLocaleDateString(LOCALE, { day: 'numeric', month: 'short', year: 'numeric' });
}

export const clock = (d, tz) => d.toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit', ...(tz ? { timeZone: tz } : {}) });
export const longDate = (d) => d.toLocaleDateString(LOCALE, { weekday: 'long', day: 'numeric', month: 'long' });
export const shortDay = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString(LOCALE, { weekday: 'short' });
export const shortDate = (iso) => new Date(iso).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' });

export function greeting(d) {
  const h = d.getHours();
  if (h < 5) return 'Working late';
  if (h < 12) return 'Good morning';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}

export const plural = (n, one, many = `${one}s`) => `${fmtInt(n)} ${n === 1 ? one : many}`;

// Date and time in the one locale (screens never call toLocale…String themselves).
export const fmtDateTime = (iso) => (iso ? new Date(iso).toLocaleString(LOCALE) : 'never');
export const fmtTime = (iso) => new Date(iso).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
export const fmtDayTime = (iso) => new Date(iso).toLocaleString(LOCALE, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const fmtDate = (iso, opts = { day: 'numeric', month: 'short', year: 'numeric' }) => new Date(iso).toLocaleDateString(LOCALE, opts);
// A YYYY-MM-DD value in words ("Sunday 29 November 2026"), shown beside native date inputs, which follow the browser locale.
export const dateWords = (ymd) => (/^\d{4}-\d{2}-\d{2}$/.test(ymd || '') ? new Date(`${ymd}T12:00:00`).toLocaleDateString(LOCALE, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : '');
export const weekdayDate = (d) => d.toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short' });

// A duration in whole seconds or minutes ("2.3s", "4m 05s"); null when unknown. Never guessed:
// callers pass null when the underlying event pair (for example a tool call without its
// completion) is missing, rather than estimating from neighbouring events.
export function fmtDurationMs(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '–';
  if (ms < 60000) return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)}s`;
  const minutes = Math.floor(ms / 60000);
  const seconds = Math.round((ms % 60000) / 1000);
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

/**
 * Server notes and messages still say "3 file(s)" or "dispatch(es)"; the hub never shows that.
 * "1 file(s)" -> "1 file", "3 session(s)" -> "3 sessions"; a "(s)" with no number before it reads as plural.
 */
export function plainNote(text) {
  return String(text ?? '')
    .replace(/(\d[\d,]*)\s+((?:[\w-]+\s){0,5}?)([\w-]+)\((s|es)\)/g, (_, n, mid, word, suffix) => (
      `${n} ${mid}${Number(String(n).replace(/,/g, '')) === 1 ? word : `${word}${suffix}`}`))
    .replace(/([\w-]+)\((s|es)\)/g, (_, word, suffix) => `${word}${suffix}`);
}

// Gate verdicts in plain words
export const VERDICT = {
  met: { word: 'Met', tone: 'ok', icon: 'check' },
  'not met': { word: 'Not met', tone: 'warn', icon: 'alert' },
  'insufficient data': { word: 'Not enough data', tone: 'neutral', icon: 'info' },
  unclear: { word: 'No clear change', tone: 'neutral', icon: 'info' },
};

export const KIND_LABEL = {
  'instruction-add': 'Add a rule',
  'skill-add': 'Add a skill',
  note: 'Keep a note',
};

export const STATUS_LABEL = {
  proposed: 'Waiting for you',
  accepted: 'Accepted',
  rejected: 'Rejected',
  reverted: 'Reverted',
};

/* ---------- Units, tools and behaviour checks in plain words (shared by every screen) ---------- */

const UNIT_META = {
  // Labels come from the tool registry (lib/model-tools.mjs): one word per unit on every screen.
  nano_aiu: { label: TOOLS.copilot.unitWord, name: 'GitHub Copilot AIU', tool: TOOLS.copilot.name, exact: true },
  credit: { label: TOOLS.kiro.unitWord, name: 'Kiro credits', tool: TOOLS.kiro.name, exact: true },
  token: { label: TOOLS['claude-code'].unitWord, name: 'Claude Code tokens', tool: TOOLS['claude-code'].name, exact: true },
};

export const harnessLabel = (h) => (h ? toolName(h) : 'Unknown tool');
/** Unit facts: short label for numbers, plain name, tool name, exact flag (only nano_aiu is exact). */
export function unitMeta(unit, exactHint) {
  const m = UNIT_META[unit];
  if (m) return { unit, ...m };
  return { unit, label: String(unit), name: String(unit), tool: null, exact: exactHint === true };
}

// A unit's tool name ("Copilot", "Kiro") only names a tool that is actually set up on this laptop:
// the same detection the Setup screen's "Your AI tools" check uses (doctor.tools[].configured, see
// lib/hooks.mjs useConfiguredTools). Otherwise the label stays unit-only. Units are never summed.
// Each unit word belongs to one tool (AIU, Kiro credits, tokens), so the label never needs the tool glued on.
export function toolUnitLabel(unit, configuredTools, exactHint) {
  return unitMeta(unit, exactHint).label;
}

// The behaviour checks in plain words live in lib/scenarios.mjs (shared with the hub server).
export { SCENARIO_CATALOG };

/** Scenario id -> its one display name: the catalog, then the title the API gives, else the id itself. */
export const scenarioTitle = checkTitle;

const sharePct = (s) => (typeof s === 'number' ? (s > 1 ? Math.round(s) : Math.round(s * 100)) : null);

/**
 * plainFinding(finding) -> { title, text, subject? } | null
 * Plain sentences for the rule names core/audit/checks writes (cost-hot-spot, ledger-stale, agent-unused,
 * skill-unused, scenario-failing, …). Returns null for a rule it does not know; explainFinding falls back.
 */
export function plainFinding(f) {
  if (!f) return null;
  const e = f.evidence || {};
  const rule = `${f.check}:${f.rule}`;
  if (rule === 'cost:cost-hot-spot' || rule === 'cost:top-session') {
    const unit = e.unit || (e.nano_aiu !== undefined ? 'nano_aiu' : null);
    const meta = unit ? unitMeta(unit) : null;
    const value = unit === 'nano_aiu' ? (e.cost ?? e.nano_aiu) : e.cost;
    const share = sharePct(e.share);
    const tool = e.tool ? ` ${harnessLabel(e.tool)}` : '';
    return {
      title: `${share !== null ? `One${tool} session used ${share}% of the` : 'One session used a large share of the'} ${meta ? meta.label : 'credits'}${e.rank ? ` (#${e.rank})` : ''}`,
      text: `${meta && value !== undefined && value !== null ? `${fmtUnit(unit, value)} ${meta.label}, ${meta.exact ? 'exact' : 'estimated'}` : 'Credits'}${e.turns !== undefined && e.turns !== null ? `, ${plural(e.turns, 'turn')}` : ''}${e.dispatches !== undefined && e.dispatches !== null ? `, ${plural(e.dispatches, 'hand-off')}` : ''}. A long session is not wrong; it is where savings show first.`,
      subject: e.session ? `${e.tool ? `${e.tool} ` : ''}${e.session}` : f.subject,
    };
  }
  if (rule === 'cost:ledger-stale') {
    return {
      title: `${e.withoutLedger ?? '?'} of ${e.sessions ?? '?'} sessions with a transcript have no usage rows`,
      text: `Last ${e.days || 30} days${Array.isArray(e.zeroUsage) && e.zeroUsage.length ? `; ${plural(e.zeroUsage.length, 'session')} without any credits left out` : ''}. Collect usage on the Usage screen; if they stay missing, those sessions did not record usage.`,
      subject: f.subject,
    };
  }
  if (rule === 'unused:skill-unused' || rule === 'unused:agent-unused') {
    const kind = e.kind || (f.rule === 'agent-unused' ? 'agent' : 'skill');
    const name = e.name || String(f.subject || '').replace(/^\w+:/, '').replace(/@.*$/, '').split('/').pop();
    const read = typeof e.sessionsScanned === 'number' ? ` (${fmtInt(e.sessionsScanned)} session${e.sessionsScanned === 1 ? '' : 's'} read)` : '';
    return {
      title: `${kind === 'agent' ? 'Agent' : 'Skill'} “${name}” not used in ${e.days || 30} days`,
      text: `It is installed${e.pack ? ` by the ${e.pack} pack` : ''}, but no ${harnessLabel(e.harness || 'copilot')} session ${kind === 'agent' ? 'started or dispatched it' : 'loaded it'}${read}. If nobody needs it, turning it off keeps every session lighter.`,
      subject: f.subject,
    };
  }
  if (rule === 'replay:scenario-failing') {
    const total = (e.pass || 0) + (e.fail || 0);
    return {
      title: `Behaviour check “${e.title || scenarioTitle(f.subject || e.scenario)}” failed`,
      text: `In your recent sessions, the team followed this rule ${fmtInt(e.pass || 0)} of ${fmtInt(total)} times (${fmtPct(e.passRate)}). The check reads recorded sessions only; it cost no credits.`,
    };
  }
  if (rule === 'replay:scenario-invalid') {
    return { title: `Behaviour check “${e.title || scenarioTitle(f.subject || e.scenario)}” could not run`, text: 'Its scenario file has errors, so it was skipped. Run cairn eval replay in a terminal to see them.' };
  }
  if (rule === 'replay:replay-not-run') return { title: 'The behaviour checks have not run yet', text: 'Run them on the Quality screen. They read your recorded sessions and cost no credits.' };
  if (rule === 'replay:replay-unreadable') return { title: 'The last behaviour check result cannot be read', text: 'Run the checks again on the Quality screen to write a fresh result.' };
  if (rule === 'duplicates:repeated-paragraphs' || rule === 'duplicates:similar-description' || rule === 'duplicates:duplicate-name') {
    const pair = e.a && e.b ? `${e.a} and ${e.b}` : f.subject;
    if (f.rule === 'duplicate-name') return { title: `Two parts are called “${f.subject}”`, text: 'Only one of them can load. Rename or remove one.' };
    if (f.rule === 'similar-description') return { title: 'Two descriptions say almost the same thing', text: `${pair}: the descriptions overlap ${fmtPct(e.jaccard)}. Agents may pick the wrong one; make each say what only it does.` };
    return { title: 'The same paragraph appears in two places', text: `${pair}: ${e.count ? plural(e.count, 'paragraph') : 'text'} repeated. One copy can go; it is paid for each time it loads.` };
  }
  if (/^drift:drift-/.test(rule)) {
    return { title: `${String(f.subject || '').split(/[\\/]/).pop()} was ${f.rule === 'drift-missing' ? 'removed' : 'changed'} since the install`, text: 'Repair on the Setup screen puts the installed copy back (with a backup), or keep your edit on purpose.' };
  }
  return null;
}

// What a size budget measures, in words, and when its text is paid for. Only the first group loads on every
// turn; an agent's or a skill's own text loads when it runs.
export function budgetPart(target) {
  const t = String(target || '');
  const every = 'Your tool reads it on every turn.';
  if (t === 'always-loaded') return { key: t, name: 'Everything loaded on every turn', when: every };
  if (t === 'instructions') return { key: t, name: 'The team instructions', when: every };
  if (t === 'coordinator' || /^agents\/(cairn-)?coordinator\./.test(t)) return { key: 'coordinator', name: 'The coordinator', when: every };
  if (/^agents\/\*/.test(t)) return { key: 'agent-list', name: 'The list of agents (names and descriptions)', when: every };
  if (/^skills\/\*/.test(t)) return { key: 'skill-list', name: 'The list of skills (names and descriptions)', when: every };
  if (t.startsWith('pack:')) return { key: t, name: `What the ${t.slice(5)} pack adds to every turn`, when: every };
  const agent = /^(?:agents|steering)\/(?:cairn-)?(.+?)(?:\.agent)?\.(?:md|json)$/.exec(t);
  if (agent) return { key: `agent:${agent[1]}`, name: `Agent “${agent[1]}”`, when: 'Paid for each time this agent works.' };
  const skill = /^skills\/(.+)\/SKILL\.md$/.exec(t);
  if (skill) return { key: `skill:${skill[1].replace(/^cairn-/, '')}`, name: `Skill “${skill[1].replace(/^cairn-/, '')}”`, when: 'Paid for each time this skill loads.' };
  return { key: t, name: t.split('/').pop() || 'A part', when: '' };
}

// Turn an audit finding (check, rule, subject, evidence) into one plain sentence and a short title.
// Real rule names go through plainFinding; the older sample names below stay readable.
export function explainFinding(f) {
  if (!f) return { title: 'Unknown finding', text: '' };
  const plain = plainFinding(f);
  if (plain) return plain;
  const e = f.evidence || {};
  switch (`${f.check}:${f.rule}`) {
    case 'budgets:near-budget':
    case 'budgets:over-budget': {
      const part = budgetPart(e.target || String(f.subject || '').replace(/^[^:]*:/, ''));
      return {
        title: `${part.name} is ${f.rule === 'over-budget' ? 'over' : 'close to'} its size limit`,
        text: `${fmtInt(e.words)} words for a limit of ${fmtInt(e.limit)} (${e.percent}%).${part.when ? ` ${part.when}` : ''}`,
      };
    }
    case 'unused:agent-never-dispatched':
    case 'unused:skill-never-loaded':
      return {
        title: `${f.subject} was not used in ${e.days || 30} days`,
        text: `It is installed but no ${e.harness || 'Copilot'} session used it in the window. Unused parts still take room in every session.`,
      };
    case 'duplicates:repeated-paragraph':
      return { title: 'The same paragraph appears twice', text: `${f.subject}: the text overlaps ${fmtPct(e.jaccard)} with another definition. One copy can go.` };
    default:
      return { title: f.message || f.subject, text: f.message || '' };
  }
}

// Short human label for a kind + subject
export function proposalTitle(p) {
  if (p.title) return p.title;
  const ex = explainFinding(p.evidence);
  return `${KIND_LABEL[p.kind] || p.kind}: ${ex.title}`;
}
