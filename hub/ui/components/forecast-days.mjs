// Settings › Usage forecast: days left out of the quota forecast (usage.calendar). Weekdays as toggle
// chips (Monday first), periods off (holidays) as a short list with an add form. Saved through the
// Settings screen's own debounced save (the `save` prop), which then refreshes the Usage data.
// Logic in lib/forecast-days.mjs; styles in styles/screens/settings.css (.fcd-*).
import { html, useState } from '../vendor/preact-htm.mjs';
import { Button, IconButton } from './controls.mjs';
import { WEEKDAYS, addRange, calendarSummary, localDay, normalizeCalendar, pastRanges, rangeText, removeRange, toggleWeekday } from '../lib/forecast-days.mjs';

const today = () => localDay();

/** <ForecastDays value=${s.forecastDays} onChange=${(calendar) => save({ forecastDays: calendar }, ['/api/usage'])} /> */
export function ForecastDays({ value, onChange }) {
  const calendar = normalizeCalendar(value);
  const [error, setError] = useState(null);
  const [draft, setDraft] = useState({ from: '', to: '', label: '' });
  const apply = (fn) => {
    try { onChange(fn()); setError(null); } catch (err) { setError(err.message); }
  };
  const add = (event) => {
    event.preventDefault();
    apply(() => addRange(calendar, draft));
    if (draft.from) setDraft({ from: '', to: '', label: '' });
  };
  const weekend = calendar.skipWeekdays.length === 2 && calendar.skipWeekdays.includes(0) && calendar.skipWeekdays.includes(6);
  const past = pastRanges(calendar, today());
  return html`<div class="fcd">
    <div class="fcd-week" role="group" aria-label="Days of the week you do not work">
      ${WEEKDAYS.map((w) => {
        const off = calendar.skipWeekdays.includes(w.day);
        return html`<button key=${w.day} type="button" class=${`fcd-day ${off ? 'is-off' : ''}`} aria-pressed=${String(off)} title=${`${w.long}: ${off ? 'left out' : 'counted'}`}
          onClick=${() => apply(() => toggleWeekday(calendar, w.day))}>${w.short}</button>`;
      })}
      ${!weekend ? html`<${Button} size="sm" variant="ghost" onClick=${() => apply(() => ({ ...calendar, skipWeekdays: [0, 6] }))}>Weekends off</${Button}>` : null}
    </div>
    <p class="faint small">${calendarSummary(calendar) ? `${calendarSummary(calendar)}.` : 'Every day counts.'} Click a day to leave it out; crossed-out days are left out.</p>
    ${calendar.skipDates.length ? html`<ul class="fcd-list" aria-label="Periods off">
      ${calendar.skipDates.map((range, index) => html`<li key=${`${range.from}-${range.to}-${index}`} class=${range.to < today() ? 'is-past' : ''}>
        <span class="num">${rangeText(range)}</span>${range.label ? html`<span class="muted">${range.label}</span>` : null}
        <${IconButton} icon="close" size="sm" label=${`Remove ${rangeText(range)}`} onClick=${() => apply(() => removeRange(calendar, index))} />
      </li>`)}
    </ul>` : null}
    ${past ? html`<${Button} size="sm" variant="ghost" onClick=${() => apply(() => ({ ...calendar, skipDates: calendar.skipDates.filter((r) => r.to >= today()) }))}>Clear ${past === 1 ? 'the past period' : `${past} past periods`}</${Button}>` : null}
    <form class="fcd-add" onSubmit=${add} novalidate>
      <label class="field"><span class="field-label">First day off</span>
        <input class="input num" type="date" lang="en-GB" value=${draft.from} onInput=${(e) => setDraft({ ...draft, from: e.currentTarget.value })} /></label>
      <label class="field"><span class="field-label">Last day off <span class="faint">(optional)</span></span>
        <input class="input num" type="date" lang="en-GB" min=${draft.from || undefined} value=${draft.to} onInput=${(e) => setDraft({ ...draft, to: e.currentTarget.value })} /></label>
      <label class="field"><span class="field-label">Name <span class="faint">(optional)</span></span>
        <input class="input" maxlength="60" placeholder="Holidays" value=${draft.label} onInput=${(e) => setDraft({ ...draft, label: e.currentTarget.value })} /></label>
      <${Button} type="submit" size="sm" icon="plus">Add period</${Button}>
    </form>
    ${error ? html`<p class="small tone-error" role="alert">${error}</p>` : null}
  </div>`;
}
