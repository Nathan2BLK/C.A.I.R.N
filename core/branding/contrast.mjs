// WCAG 2.x contrast (relative luminance and contrast ratio), used by the `contrast` must-check of a
// brand. Pure. Channels are sRGB values between 0 and 1.

const linear = (channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);

/** Relative luminance of an sRGB colour given as [r, g, b] in 0..1. */
export function relativeLuminance([red, green, blue]) {
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}

/** Contrast ratio between two sRGB colours, from 1 (same) to 21 (black on white). Order does not matter. */
export function wcagContrast(first, second) {
  const a = relativeLuminance(first);
  const b = relativeLuminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

// The thresholds WCAG names, so a brand can say "AA" instead of remembering 4.5.
export const WCAG_LEVELS = Object.freeze({ 'AA-large': 3, AA: 4.5, 'AAA-large': 4.5, AAA: 7 });
