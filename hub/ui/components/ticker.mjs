// <Ticker value="1,240" /> a number that counts to its new value instead of jumping (key numbers, Stat).
// Screen readers get the final value at once; the counting text is hidden from them. Nothing counts when
// Settings › Appearance › Motion is Still or the system asks for less motion (data-motion="still").
import { html, useEffect, useRef, useState } from '../vendor/preact-htm.mjs';
import { tickerParts, tickerText, easeOut } from '../lib/ticker.mjs';

const DURATION = 650;
const still = () => typeof document === 'undefined' || document.documentElement.dataset.motion === 'still';

export function Ticker({ value }) {
  const parts = tickerParts(value);
  const [shown, setShown] = useState(() => (parts && !still() ? tickerText(parts, 0) : value));
  const from = useRef(parts ? 0 : null);
  useEffect(() => {
    const p = tickerParts(value);
    if (!p || still() || from.current === null || from.current === p.value) { setShown(value); from.current = p ? p.value : null; return undefined; }
    const start = from.current;
    const t0 = performance.now();
    let frame = 0;
    const step = (now) => {
      const k = easeOut((now - t0) / DURATION);
      setShown(k >= 1 ? value : tickerText(p, start + (p.value - start) * k));
      if (k < 1) frame = requestAnimationFrame(step); else from.current = p.value;
    };
    frame = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(frame); from.current = p.value; };
  }, [String(value)]);
  if (!parts) return value;
  return html`<span class="ticker"><span aria-hidden="true">${shown}</span><span class="sr-only">${value}</span></span>`;
}
