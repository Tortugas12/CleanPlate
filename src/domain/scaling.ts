const COOKING_FRACTIONS: Array<{ value: number; label: string }> = [
  { value: 0, label: '' },
  { value: 1 / 8, label: '1/8' },
  { value: 1 / 4, label: '1/4' },
  { value: 1 / 3, label: '1/3' },
  { value: 3 / 8, label: '3/8' },
  { value: 1 / 2, label: '1/2' },
  { value: 5 / 8, label: '5/8' },
  { value: 2 / 3, label: '2/3' },
  { value: 3 / 4, label: '3/4' },
  { value: 7 / 8, label: '7/8' },
  { value: 1, label: '1' },
];

export function scaleQuantity(
  quantity: number | null,
  baseServings: number,
  targetServings: number,
): number | null {
  if (quantity === null || !Number.isFinite(quantity) || quantity <= 0) {
    return null;
  }
  const safeBase = baseServings > 0 ? baseServings : 1;
  const safeTarget = targetServings > 0 ? targetServings : safeBase;
  return (quantity * safeTarget) / safeBase;
}

/**
 * Formats a numeric quantity into a clean, readable cooking string.
 * Uses culinary fractions for small/US quantities and clean decimals for larger metric values.
 */
export function formatQuantity(
  quantity: number | null,
  options?: { preferDecimal?: boolean },
): string {
  if (quantity === null || !Number.isFinite(quantity) || quantity <= 0) {
    return '';
  }

  if (options?.preferDecimal || quantity >= 20) {
    if (quantity >= 100) return String(Math.round(quantity));
    const rounded = Math.round(quantity * 10) / 10;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  }

  const whole = Math.floor(quantity);
  const remainder = quantity - whole;

  let best = COOKING_FRACTIONS[0]!;
  let minDiff = Math.abs(remainder - best.value);

  for (const frac of COOKING_FRACTIONS) {
    const diff = Math.abs(remainder - frac.value);
    if (diff < minDiff) {
      minDiff = diff;
      best = frac;
    }
  }

  // If closest fraction is far off (> 0.055), fall back to concise decimal
  if (minDiff > 0.055) {
    const rounded = Math.round(quantity * 100) / 100;
    return String(rounded);
  }

  if (best.value === 1) {
    return String(whole + 1);
  }
  if (best.value === 0) {
    return whole > 0 ? String(whole) : '1/8';
  }
  return whole > 0 ? `${whole} ${best.label}` : best.label;
}
