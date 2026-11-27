import { describe, expect, it } from 'vitest';
import { formatQuantity, scaleQuantity } from '@/domain/scaling';

describe('scaleQuantity', () => {
  it('scales quantities proportionally by target servings', () => {
    expect(scaleQuantity(2, 4, 8)).toBe(4);
    expect(scaleQuantity(1, 4, 2)).toBe(0.5);
    expect(scaleQuantity(3, 6, 4)).toBe(2);
    expect(scaleQuantity(null, 4, 8)).toBeNull();
  });
});

describe('formatQuantity', () => {
  it('formats common cooking fractions cleanly', () => {
    expect(formatQuantity(0.25)).toBe('1/4');
    expect(formatQuantity(0.3333)).toBe('1/3');
    expect(formatQuantity(0.5)).toBe('1/2');
    expect(formatQuantity(0.6667)).toBe('2/3');
    expect(formatQuantity(0.75)).toBe('3/4');
    expect(formatQuantity(1.5)).toBe('1 1/2');
    expect(formatQuantity(2)).toBe('2');
  });

  it('formats metric/large numbers cleanly as decimals or integers', () => {
    expect(formatQuantity(250, { preferDecimal: true })).toBe('250');
    expect(formatQuantity(12.5, { preferDecimal: true })).toBe('12.5');
    expect(formatQuantity(null)).toBe('');
  });
});
