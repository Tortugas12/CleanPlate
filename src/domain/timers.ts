export type StepTextSegment =
  | { type: 'text'; text: string }
  | { type: 'timer'; text: string; seconds: number; label: string };

// Matches compound durations like "1 hr 30 min", ranges like "20-25 mins", or single durations like "45 sec", "2 hours"
const DURATION_REGEX =
  /\b(?:(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\s*(?:and\s*)?(?:(\d+(?:\.\d+)?)\s*(?:minutes?|mins?|m))?|(\d+(?:\.\d+)?)(?:\s*(?:-|–|to)\s*(\d+(?:\.\d+)?))?\s*(hours?|hrs?|minutes?|mins?|seconds?|secs?))\b/gi;

function unitToSeconds(unit: string): number {
  const lower = unit.toLowerCase();
  if (lower.startsWith('h')) return 3600;
  if (lower.startsWith('m')) return 60;
  return 1;
}

/**
 * Splits a cooking step string into plain text and tappable timer duration spans.
 * For ranges like "20-25 minutes", uses the lower bound (20 min) so the cook checks before burning.
 */
export function parseStepTimers(stepText: string): StepTextSegment[] {
  const segments: StepTextSegment[] = [];
  let lastIndex = 0;

  for (const match of stepText.matchAll(DURATION_REGEX)) {
    const start = match.index ?? 0;
    const rawText = match[0];

    let totalSeconds = 0;
    if (match[1]) {
      // Compound hours (+ optional minutes)
      const hrs = Number(match[1]);
      const mins = match[2] ? Number(match[2]) : 0;
      totalSeconds = Math.round(hrs * 3600 + mins * 60);
    } else if (match[3] && match[5]) {
      const value = Number(match[3]);
      totalSeconds = Math.round(value * unitToSeconds(match[5]));
    }

    if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) {
      continue;
    }

    if (start > lastIndex) {
      segments.push({
        type: 'text',
        text: stepText.slice(lastIndex, start),
      });
    }

    segments.push({
      type: 'timer',
      text: rawText,
      seconds: totalSeconds,
      label: rawText.trim(),
    });

    lastIndex = start + rawText.length;
  }

  if (lastIndex < stepText.length) {
    segments.push({
      type: 'text',
      text: stepText.slice(lastIndex),
    });
  }

  return segments.length > 0 ? segments : [{ type: 'text', text: stepText }];
}

export function formatCountdown(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;

  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}
