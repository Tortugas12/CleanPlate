'use client';

import { useEffect, useRef } from 'react';
import type { SyncTopic } from '@/server/events';

/**
 * Subscribes to /api/events SSE stream and invokes `onSync` whenever the household
 * mutates any of the specified topics on another phone or laptop.
 */
export function useHouseholdSync(
  topics: SyncTopic[],
  onSync: () => void,
): void {
  const onSyncRef = useRef(onSync);
  const topicsKey = topics.join(',');

  useEffect(() => {
    onSyncRef.current = onSync;
  }, [onSync]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
      return;
    }

    const topicSet = new Set(topicsKey.split(','));
    const es = new EventSource('/api/events');

    const handleSync = (event: MessageEvent<string>) => {
      try {
        const parsed = JSON.parse(event.data) as { topic?: string };
        if (parsed.topic && topicSet.has(parsed.topic)) {
          onSyncRef.current();
        }
      } catch {
        // ignore malformed event
      }
    };

    es.addEventListener('sync', handleSync as EventListener);

    return () => {
      es.removeEventListener('sync', handleSync as EventListener);
      es.close();
    };
  }, [topicsKey]);
}
