import { describe, expect, it } from 'vitest';
import { formatCountdown, parseStepTimers } from '@/domain/timers';

describe('parseStepTimers', () => {
  it('extracts simple minutes, seconds, and hours into timer segments', () => {
    const segs = parseStepTimers(
      'Simmer for 15 minutes, then sear for 45 sec and rest 1 hour.',
    );
    const timers = segs.filter((s) => s.type === 'timer');
    expect(timers).toHaveLength(3);
    expect(timers[0]).toMatchObject({ seconds: 900, text: '15 minutes' });
    expect(timers[1]).toMatchObject({ seconds: 45, text: '45 sec' });
    expect(timers[2]).toMatchObject({ seconds: 3600, text: '1 hour' });
  });

  it('extracts compound hours + minutes and ranges cleanly', () => {
    const compound = parseStepTimers('Braise for 1 hr 30 min until tender.');
    const compoundTimers = compound.filter((s) => s.type === 'timer');
    expect(compoundTimers).toHaveLength(1);
    expect(compoundTimers[0]).toMatchObject({
      seconds: 5400,
      text: '1 hr 30 min',
    });

    const range = parseStepTimers('Bake for 20-25 mins until golden.');
    const rangeTimers = range.filter((s) => s.type === 'timer');
    expect(rangeTimers).toHaveLength(1);
    expect(rangeTimers[0]).toMatchObject({
      seconds: 1200,
      text: '20-25 mins',
    });
  });

  it('returns plain text segment when no durations exist', () => {
    const segs = parseStepTimers('Season generously with salt and pepper.');
    expect(segs).toEqual([
      { type: 'text', text: 'Season generously with salt and pepper.' },
    ]);
  });
});

describe('formatCountdown', () => {
  it('formats MM:SS and H:MM:SS cleanly', () => {
    expect(formatCountdown(0)).toBe('00:00');
    expect(formatCountdown(65)).toBe('01:05');
    expect(formatCountdown(3661)).toBe('1:01:01');
  });
});
