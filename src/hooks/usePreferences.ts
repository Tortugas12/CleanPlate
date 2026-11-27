'use client';

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { TextScale, ThemePreference, UnitSystem } from '@/domain/types';

const STORAGE_KEY = 'cleanplate_preferences_v1';

export interface UserPreferences {
  textScale: TextScale;
  unitSystem: UnitSystem;
  theme: ThemePreference;
}

const DEFAULT_PREFERENCES: UserPreferences = {
  textScale: 'M',
  unitSystem: 'us',
  theme: 'system',
};

export const TEXT_SCALE_PX: Record<TextScale, number> = {
  S: 16,
  M: 19,
  L: 23,
  XL: 27,
};

const TEXT_SCALE_ORDER: TextScale[] = ['S', 'M', 'L', 'XL'];

const listeners = new Set<() => void>();
let cachedRaw: string | null = null;
let cachedSnapshot: UserPreferences = DEFAULT_PREFERENCES;

function emitChange() {
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(callback: () => void): () => void {
  listeners.add(callback);
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) callback();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage);
  }
  return () => {
    listeners.delete(callback);
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage);
    }
  };
}

function getSnapshot(): UserPreferences {
  if (typeof window === 'undefined') return DEFAULT_PREFERENCES;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === cachedRaw) return cachedSnapshot;
    cachedRaw = raw;
    if (!raw) {
      cachedSnapshot = DEFAULT_PREFERENCES;
      return cachedSnapshot;
    }
    const parsed = JSON.parse(raw) as Partial<UserPreferences>;
    cachedSnapshot = {
      textScale:
        parsed.textScale && parsed.textScale in TEXT_SCALE_PX
          ? parsed.textScale
          : DEFAULT_PREFERENCES.textScale,
      unitSystem:
        parsed.unitSystem === 'us' || parsed.unitSystem === 'metric'
          ? parsed.unitSystem
          : DEFAULT_PREFERENCES.unitSystem,
      theme:
        parsed.theme === 'light' ||
        parsed.theme === 'dark' ||
        parsed.theme === 'system'
          ? parsed.theme
          : DEFAULT_PREFERENCES.theme,
    };
    return cachedSnapshot;
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

function getServerSnapshot(): UserPreferences {
  return DEFAULT_PREFERENCES;
}

export function applyThemeToDocument(theme: ThemePreference): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (theme === 'dark') {
    root.classList.add('dark');
  } else if (theme === 'light') {
    root.classList.remove('dark');
  } else {
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    root.classList.toggle('dark', prefersDark);
  }
}

function persistPreferences(next: UserPreferences): void {
  try {
    const serialized = JSON.stringify(next);
    window.localStorage.setItem(STORAGE_KEY, serialized);
    cachedRaw = serialized;
    cachedSnapshot = next;
    emitChange();
  } catch {
    // ignore storage quota errors
  }
}

export function usePreferences() {
  const prefs = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  useEffect(() => {
    applyThemeToDocument(prefs.theme);
    if (prefs.theme === 'system') {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const handler = () => applyThemeToDocument('system');
      mq.addEventListener('change', handler);
      return () => mq.removeEventListener('change', handler);
    }
  }, [prefs.theme]);

  const updatePreferences = useCallback((patch: Partial<UserPreferences>) => {
    const current = getSnapshot();
    const next = { ...current, ...patch };
    persistPreferences(next);
  }, []);

  const stepTextScale = useCallback((delta: -1 | 1) => {
    const current = getSnapshot();
    const idx = TEXT_SCALE_ORDER.indexOf(current.textScale);
    const nextIdx = Math.max(
      0,
      Math.min(TEXT_SCALE_ORDER.length - 1, idx + delta),
    );
    const nextScale = TEXT_SCALE_ORDER[nextIdx] ?? 'M';
    persistPreferences({ ...current, textScale: nextScale });
  }, []);

  return {
    prefs,
    updatePreferences,
    stepTextScale,
    textPx: TEXT_SCALE_PX[prefs.textScale],
  };
}
