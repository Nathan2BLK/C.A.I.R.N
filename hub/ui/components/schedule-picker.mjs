// How often something runs: presets first, a real cron expression for the rest, always said in plain words
// with the next times. Shared by the form of a task and Cairn's own jobs (Scheduled).
import { html } from '../vendor/preact-htm.mjs';
import { cronOf, DAY_NAMES, describeCron, HOUR_STEPS, MINUTE_STEPS, nextRuns } from '../lib/cron.mjs';
import { cronError, repeatsFor, whenWords } from '../lib/model-scheduled.mjs';
import { Term } from './term.mjs';

const WEEK = [1, 2, 3, 4, 5, 6, 0];
const MONTH_DAYS = Array.from({ length: 31 }, (_, i) => i + 1);

function Select({ id, value, options, onChange, label }) {
  return html`<select id=${id} class="input field-select" aria-label=${label} value=${value} onChange=${(e) => onChange(e.currentTarget.value)}>
    ${options.map((o) => html`<option key=${o.value} value=${o.value} selected=${o.value === value}>${o.label}</option>`)}
  </select>`;
}

/**
 * <SchedulePicker choice onChange minGap id />: `choice` is lib/cron.mjs' picker choice; `minGap` the shortest
 * time between two runs, in minutes. The result line keeps its place while the person types.
 */
export function SchedulePicker({ choice, onChange, minGap = 60, id = 'sched' }) {
  const set = (patch) => onChange({ ...choice, ...patch });
  // Going to "Custom" starts from the schedule already chosen, so a preset can be fine-tuned.
  const pick = (repeat) => set(repeat === 'custom' ? { repeat, cron: cronOf(choice) || choice.cron } : { repeat });
  const cron = cronOf(choice);
  const error = cronError(cron, minGap);
  const next = error ? [] : nextRuns(cron, 3);
  const timed = ['daily', 'weekdays', 'weekly', 'monthly'].includes(choice.repeat);
  const toggleDay = (day) => set({ days: choice.days.includes(day) ? choice.days.filter((d) => d !== day) : [...choice.days, day] });
  return html`<div class="sp">
    <div class="sp-row">
      <${Select} id=${id} label="How often" value=${choice.repeat} options=${repeatsFor(minGap)} onChange=${pick} />
      ${choice.repeat === 'minutes' ? html`<${Select} label="Minutes between two runs" value=${choice.every} options=${MINUTE_STEPS.map((n) => ({ value: n, label: `${n} minutes` }))} onChange=${(v) => set({ every: Number(v) })} />` : null}
      ${choice.repeat === 'hours' ? html`<${Select} label="Hours between two runs" value=${choice.hours} options=${HOUR_STEPS.map((n) => ({ value: n, label: n === 1 ? 'Every hour' : `${n} hours` }))} onChange=${(v) => set({ hours: Number(v) })} />` : null}
      ${choice.repeat === 'monthly' ? html`<${Select} label="Day of the month" value=${choice.monthDay} options=${MONTH_DAYS.map((n) => ({ value: n, label: `Day ${n}` }))} onChange=${(v) => set({ monthDay: Number(v) })} />` : null}
      ${timed ? html`<span class="sp-at">at</span><input class="input sp-time" type="time" aria-label="Time" value=${choice.time} onInput=${(e) => set({ time: e.currentTarget.value })} />` : null}
      ${choice.repeat === 'custom' ? html`<input class="input code sp-cron" aria-label="Cron expression" aria-invalid=${error ? 'true' : undefined} aria-describedby=${`${id}-says`} spellcheck="false" autocomplete="off"
        value=${choice.cron} placeholder="30 8 * * 1-5" onInput=${(e) => set({ cron: e.currentTarget.value })} />` : null}
    </div>
    ${choice.repeat === 'weekly' ? html`<div class="sp-days" role="group" aria-label="Days of the week">
      ${WEEK.map((day) => html`<button key=${day} type="button" class=${`sp-day ${choice.days.includes(day) ? 'is-on' : ''}`} aria-pressed=${String(choice.days.includes(day))} aria-label=${DAY_NAMES[day]}
        onClick=${() => toggleDay(day)}>${DAY_NAMES[day].slice(0, 3)}</button>`)}
    </div>` : null}
    ${choice.repeat === 'custom' ? html`<p class="sp-help"><${Term} id="cron">Cron</${Term}>: minute, hour, day of month, month, day of week. <code>*</code> means every, <code>*/2</code> every second one, <code>1-5</code> Monday to Friday.</p>` : null}
    <div class=${`sp-says ${error ? 'is-error' : ''}`} id=${`${id}-says`} aria-live="polite">
      ${error ? error : html`<strong>${describeCron(cron)}</strong><span class="sp-next">${next.map((at, i) => { const words = whenWords(at.toISOString()); return i ? words.replace(/^T/, 't') : words; }).join(', then ')}</span>`}
    </div>
  </div>`;
}
