// Number ticker, pure part: split a shown value ("1,240", "63 %", "−4.5k", "$12.30") into what is around the
// number and the number itself, and write a number back in the same shape (decimals, thousands commas).
// Values that are not a plain number (dates, "3 of 7", ranges) are left alone: parts() returns null.

const NUMBER = /^([^\d\-−]*?)([-−]?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?([^\d]*)$/;

/** "1,240.5 AIU" -> { prefix: '', sign: 1, value: 1240.5, decimals: 1, commas: true, suffix: ' AIU', minus: '-' } or null. */
export function tickerParts(text) {
  if (typeof text === 'number' && Number.isFinite(text)) text = String(text);
  if (typeof text !== 'string') return null;
  const m = NUMBER.exec(text.trim());
  if (!m) return null;
  const [, prefix, minus, whole, frac = '', suffix] = m;
  const value = Number(whole.replaceAll(',', '') + frac) * (minus ? -1 : 1);
  if (!Number.isFinite(value)) return null;
  return { prefix, value, decimals: frac ? frac.length - 1 : 0, commas: whole.includes(','), suffix, minus: minus || '-' };
}

/** The shown text for `value` in the shape of `parts`. */
export function tickerText(parts, value) {
  const abs = Math.abs(value);
  let body = abs.toFixed(parts.decimals);
  if (parts.commas) {
    const [w, f] = body.split('.');
    body = w.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (f ? `.${f}` : '');
  }
  const negative = value < 0 && Number(body.replaceAll(',', '')) !== 0;
  return `${parts.prefix}${negative ? parts.minus : ''}${body}${parts.suffix}`;
}

/** Ease-out cubic, 0..1 -> 0..1. */
export const easeOut = (t) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 3;
