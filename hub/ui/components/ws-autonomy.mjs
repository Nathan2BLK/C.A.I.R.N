// How much the agents may do alone, in the Workspace: the levels with the confirmation of Full trust, the line
// that says Full trust is on (with a one-click stop), the risk of a request in plain words, and the person's own
// rules. The server decides (core/workspace/autonomy.mjs); nothing here grants anything by itself.
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { workspaceRequest } from '../lib/api.mjs';
import { LEVELS, minutesLeft } from '../lib/model-workspace.mjs';
import { ACTIONS, ANSWERS, agentKey, normalizeRules } from '../lib/autonomy-rules.mjs';
import { friendlyAgentName } from '../lib/agent-face.mjs';
import { fmtTime } from '../lib/format.mjs';
import { useNow, useResource } from '../lib/hooks.mjs';
import { Button } from './controls.mjs';
import { Icon } from './icons.mjs';
import { Choices } from './ws-controls.mjs';

/** The levels inside the Approvals chip. Full trust asks once more; "Your rules" opens the rules in the same panel. */
export function LevelChoices({ value, onPick, note }) {
  const [view, setView] = useState('levels');
  if (view === 'rules') return html`<${RulesEditor} onBack=${() => setView('levels')} />`;
  if (view === 'full') {
    return html`<div class="ws-trust-ask">
      <p><strong>Full trust: the agents act without asking you.</strong></p>
      <ul>
        <li>They can delete files, install programs, send mail or publish, and some of it cannot be undone.</li>
        <li>A page or a mail they read can try to give them orders.</li>
        <li>It stops after 1 hour, or when you press Stop. Your “Ask me” and “Never” rules still hold.</li>
        <li>It is not a closed room: Cairn answers the requests, it does not fence the computer.</li>
      </ul>
      <div class="ws-trust-actions">
        <${Button} size="sm" variant="ghost" onClick=${() => setView('levels')}>Not now</${Button}>
        <${Button} size="sm" variant="danger" onClick=${() => onPick('full')}>Turn on for 1 hour</${Button}>
      </div>
    </div>`;
  }
  return html`<${Choices} value=${value} options=${LEVELS} onPick=${(v) => (v === 'full' && value !== 'full' ? setView('full') : onPick(v))} />
    <p class="ws-chip-note">${note}</p>
    <button type="button" class="link-btn ws-rules-open" onClick=${() => setView('rules')}><${Icon} name="shield" size=${12} /> Your rules, for every agent or one of them</button>`;
}

/** Full trust is on: said for as long as it lasts, with the way out beside it. */
export function TrustBanner({ until, onStop }) {
  const now = useNow();
  const left = minutesLeft(until, now);
  return html`<div class="ws-trust" role="status">
    <${Icon} name="shield" size=${16} />
    <p><strong>Full trust${until ? ` until ${fmtTime(until)}` : ''}.</strong> The agents act without asking you${left === null ? '' : `, for ${left} more minute${left === 1 ? '' : 's'}`}.</p>
    <${Button} size="sm" onClick=${onStop}>Ask me again</${Button}>
  </div>`;
}

const RISK_WORD = { low: 'Low risk', medium: 'Medium risk', high: 'High risk' };
/** The risk of a request: a word, then why, by Cairn's fixed rules. */
export function RiskLine({ item }) {
  if (!item.risk) return null;
  return html`<p class="ws-risk" data-risk=${item.risk.level}><span class="ws-risk-word">${RISK_WORD[item.risk.level] || 'Risk not known'}</span><span>${item.risk.reason}${item.why && item.why !== item.risk.reason ? ` ${item.why}` : ''}</span></p>`;
}

const ALL = '';
/** The person's rules: one answer per kind of action, for every agent or for one. Saved at each change. */
export function RulesEditor({ onBack = null }) {
  const [st, setSt] = useState({ rules: null, error: null, busy: false });
  const [who, setWho] = useState(ALL);
  const team = useResource('/api/agents');
  useEffect(() => {
    let alive = true;
    workspaceRequest('/api/workspace/rules').then((env) => alive && setSt({ rules: normalizeRules(env.data.rules), error: null, busy: false }), (error) => alive && setSt({ rules: null, error: error.message, busy: false }));
    return () => { alive = false; };
  }, []);
  const { rules } = st;
  const back = onBack ? html`<button type="button" class="link-btn" onClick=${onBack}><${Icon} name="arrowLeft" size=${12} /> Approvals</button>` : null;
  if (!rules) return html`<div class="ws-rules">${back}<p class="ws-chip-note">${st.error ? `Your rules could not be read: ${st.error}` : 'Reading your rules…'}</p></div>`;
  // One name per agent: what a tool calls `cairn:planner` or `cairn-planner` is the same agent for a rule.
  const names = [...new Set([...Object.keys(rules.agents), ...(team.data?.agents ?? team.data?.data?.agents ?? []).map((a) => agentKey(a.name ?? a.id))].filter(Boolean))].sort();
  const list = who === ALL ? rules.all : rules.agents[who] ?? {};
  const save = async (action, answer) => {
    const nextList = { ...list, [action]: answer };
    if (!answer) delete nextList[action];
    const next = who === ALL ? { ...rules, all: nextList } : { ...rules, agents: { ...rules.agents, [who]: nextList } };
    if (who !== ALL && !Object.keys(nextList).length) delete next.agents[who];
    setSt({ rules: next, error: null, busy: true });
    try {
      const env = await workspaceRequest('/api/workspace/rules', { rules: next });
      setSt({ rules: normalizeRules(env.data.rules), error: null, busy: false });
    } catch (error) { setSt({ rules, error: error.message, busy: false }); }
  };
  return html`<div class="ws-rules">
    ${back}
    <label class="ws-rules-who"><span>Rules for</span>
      <select class="input" value=${who} onChange=${(e) => setWho(e.currentTarget.value)}>
        <option value=${ALL}>Every agent</option>
        ${names.map((name) => html`<option key=${name} value=${name}>${friendlyAgentName(name)}${rules.agents[name] ? ' (has rules)' : ''}</option>`)}
      </select></label>
    <ul class="ws-rules-list">
      ${ACTIONS.map((action) => {
        const value = list[action.id] ?? '';
        const general = who !== ALL ? rules.all[action.id] : null;
        return html`<li key=${action.id}>
          <span class="ws-rules-name"><span id=${`ws-rule-${action.id}`}>${action.label}</span><span class="ws-choice-hint">${action.hint}${general ? ` Every agent: ${ANSWERS.find((a) => a.value === general).label.toLowerCase()}.` : ''}</span></span>
          <select class="input" data-answer=${value || 'cairn'} aria-labelledby=${`ws-rule-${action.id}`} value=${value} disabled=${st.busy} onChange=${(e) => save(action.id, e.currentTarget.value)}>
            ${ANSWERS.map((a) => html`<option key=${a.value} value=${a.value}>${a.label}</option>`)}
          </select>
        </li>`;
      })}
    </ul>
    ${st.error ? html`<p class="ws-chip-note is-error" role="alert">Not saved: ${st.error}</p>` : null}
    <p class="ws-chip-note">“Ask me” and “Never” hold at every level, and apply at once. “Alone” counts at the Assisted level; for “Run commands” it also covers commands Cairn does not recognise. When two rules fit, the stricter one wins. A rule for one agent needs the tool to say which agent asks: Kiro and Codex do not, so there an “Ask me” or a “Never” set for one agent holds for the whole session. What a tool's own settings already allow is not asked to Cairn.</p>
  </div>`;
}
