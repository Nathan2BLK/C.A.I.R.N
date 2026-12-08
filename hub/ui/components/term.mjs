// <Term id="aiu">AIU</Term>: a Cairn word with its one-line definition on hover and on keyboard focus.
// The definition is real text (role="tooltip", aria-describedby), so screen readers read it too.
import { html, useRef } from '../vendor/preact-htm.mjs';
import { glossary } from '../lib/glossary.mjs';

let seq = 0;

export function Term({ id, children }) {
  const ref = useRef(null);
  if (ref.current === null) { seq += 1; ref.current = `term-${id}-${seq}`; }
  const g = glossary(id);
  if (!g) return children;
  const tip = ref.current;
  return html`<span class="term" tabindex="0" aria-describedby=${tip}>${children || g.term}<span class="term-tip" role="tooltip" id=${tip}>
    <strong>${g.term}.</strong> ${g.text}
  </span></span>`;
}
