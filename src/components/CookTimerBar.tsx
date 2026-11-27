'use client';

import React, { useEffect, useRef } from 'react';
import { BellRing, Pause, Play, Plus, RotateCcw, X } from 'lucide-react';
import { formatCountdown } from '@/domain/timers';

export interface ActiveTimer {
  id: string;
  label: string;
  initialSeconds: number;
  remainingSeconds: number;
  running: boolean;
  finished: boolean;
}

interface CookTimerBarProps {
  timers: ActiveTimer[];
  onToggle: (id: string) => void;
  onAddMinute: (id: string) => void;
  onReset: (id: string) => void;
  onDismiss: (id: string) => void;
}

function playGentleChime() {
  if (typeof window === 'undefined') return;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) return;

  try {
    const ctx = new AudioCtx();
    const notes = [523.25, 659.25, 783.99]; // C5 -> E5 -> G5
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;

      const start = ctx.currentTime + i * 0.18;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.22, start + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.45);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.5);
    });
  } catch {
    // Web Audio may be blocked until user interaction
  }
}

export function CookTimerBar({
  timers,
  onToggle,
  onAddMinute,
  onReset,
  onDismiss,
}: CookTimerBarProps) {
  const chimedIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    for (const t of timers) {
      if (t.finished && !chimedIdsRef.current.has(t.id)) {
        chimedIdsRef.current.add(t.id);
        playGentleChime();
      } else if (!t.finished && chimedIdsRef.current.has(t.id)) {
        chimedIdsRef.current.delete(t.id);
      }
    }
  }, [timers]);

  if (timers.length === 0) return null;

  return (
    <div
      aria-label="Active cooking timers"
      className="fixed bottom-0 inset-x-0 z-40 cp-surface border-t-2 cp-border shadow-2xl px-3 sm:px-6 py-3 pb-safe"
    >
      <div className="max-w-6xl mx-auto flex gap-3 overflow-x-auto">
        {timers.map((timer) => (
          <div
            key={timer.id}
            className={`shrink-0 flex items-center gap-3 px-4 py-2.5 rounded-2xl border ${
              timer.finished
                ? 'bg-[#D95D39] text-white border-transparent animate-pulse'
                : 'cp-surface-muted cp-border cp-ink'
            }`}
          >
            <div className="min-w-[88px]">
              <p
                className={`text-xs font-semibold truncate max-w-[130px] ${
                  timer.finished ? 'text-white/90' : 'cp-ink-muted'
                }`}
              >
                {timer.finished ? (
                  <span className="inline-flex items-center gap-1">
                    <BellRing className="w-3.5 h-3.5" />
                    Done!
                  </span>
                ) : (
                  timer.label
                )}
              </p>
              <p className="text-xl font-mono font-extrabold tabular-nums">
                {formatCountdown(timer.remainingSeconds)}
              </p>
            </div>

            <div className="flex items-center gap-1.5">
              {!timer.finished ? (
                <button
                  type="button"
                  onClick={() => onToggle(timer.id)}
                  aria-label={timer.running ? 'Pause timer' : 'Resume timer'}
                  className="w-10 h-10 rounded-xl cp-surface border cp-border cp-ink flex items-center justify-center cursor-pointer"
                >
                  {timer.running ? (
                    <Pause className="w-4 h-4" />
                  ) : (
                    <Play className="w-4 h-4" />
                  )}
                </button>
              ) : null}

              <button
                type="button"
                onClick={() => onAddMinute(timer.id)}
                aria-label="Add 1 minute"
                className={`h-10 px-2.5 rounded-xl text-xs font-bold flex items-center gap-0.5 cursor-pointer ${
                  timer.finished
                    ? 'bg-white/20 text-white'
                    : 'cp-surface border cp-border cp-ink'
                }`}
              >
                <Plus className="w-3.5 h-3.5" />
                1m
              </button>

              <button
                type="button"
                onClick={() => onReset(timer.id)}
                aria-label="Reset timer"
                className={`w-10 h-10 rounded-xl flex items-center justify-center cursor-pointer ${
                  timer.finished
                    ? 'bg-white/20 text-white'
                    : 'cp-surface border cp-border cp-ink'
                }`}
              >
                <RotateCcw className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => onDismiss(timer.id)}
                aria-label="Dismiss timer"
                className={`w-10 h-10 rounded-xl flex items-center justify-center cursor-pointer ${
                  timer.finished
                    ? 'bg-white/20 text-white'
                    : 'hover:bg-black/10 cp-ink-muted'
                }`}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
