'use client';

import { useEffect, useRef, useState } from 'react';

export function useWakeLock(enabled: boolean) {
  const [supported] = useState<boolean>(() => {
    if (typeof navigator === 'undefined') return true;
    return 'wakeLock' in navigator;
  });
  const [active, setActive] = useState(false);
  const sentinelRef = useRef<WakeLockSentinel | null>(null);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) {
      return;
    }

    let cancelled = false;

    async function acquire() {
      if (!enabled || cancelled || !navigator.wakeLock) return;
      try {
        const sentinel = await navigator.wakeLock.request('screen');
        if (cancelled) {
          await sentinel.release();
          return;
        }
        sentinelRef.current = sentinel;
        setActive(true);

        const onRelease = () => {
          setActive(false);
        };
        sentinel.addEventListener('release', onRelease);
      } catch {
        setActive(false);
      }
    }

    async function release() {
      if (sentinelRef.current) {
        try {
          await sentinelRef.current.release();
        } catch {
          // ignore
        }
        sentinelRef.current = null;
      }
      setActive(false);
    }

    if (enabled) {
      void acquire();
    } else {
      void release();
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && enabled) {
        void acquire();
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      void release();
    };
  }, [enabled]);

  return { supported, active };
}
