import { describe, expect, it } from 'vitest';
import { convertUnit } from '@/domain/units';

describe('convertUnit', () => {
  it('converts US volume units to Metric accurately', () => {
    const cup = convertUnit(1, 'cup', 'metric');
    expect(cup.unit).toBe('ml');
    expect(cup.quantity).toBe(237);

    const tbsp = convertUnit(2, 'tbsp', 'metric');
    expect(tbsp.unit).toBe('ml');
    expect(tbsp.quantity).toBe(30);

    const qt = convertUnit(2, 'qt', 'metric');
    expect(qt.unit).toBe('L');
    expect(qt.quantity).toBeCloseTo(1.89, 2);
  });

  it('converts US weight units to Metric accurately', () => {
    const lb = convertUnit(1, 'lb', 'metric');
    expect(lb.unit).toBe('g');
    expect(lb.quantity).toBe(454);

    const bigLb = convertUnit(3, 'lb', 'metric');
    expect(bigLb.unit).toBe('kg');
    expect(bigLb.quantity).toBeCloseTo(1.36, 2);
  });

  it('converts Metric units back to US', () => {
    const ml = convertUnit(240, 'ml', 'us');
    expect(ml.unit).toBe('cup');
    expect(ml.quantity).toBeCloseTo(1.01, 1);

    const g = convertUnit(500, 'g', 'us');
    expect(g.unit).toBe('lb');
    expect(g.quantity).toBeCloseTo(1.1, 1);
  });

  it('leaves unitless and non-convertible units untouched', () => {
    expect(convertUnit(3, null, 'metric')).toEqual({
      quantity: 3,
      unit: null,
      preferDecimal: false,
    });
    expect(convertUnit(4, 'clove', 'metric')).toEqual({
      quantity: 4,
      unit: 'clove',
      preferDecimal: false,
    });
  });
});
