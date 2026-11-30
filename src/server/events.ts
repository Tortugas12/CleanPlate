import { EventEmitter } from 'node:events';

export type SyncTopic =
  | 'recipes'
  | 'folders'
  | 'pantry'
  | 'meal-plan'
  | 'groceries'
  | 'extract_job_updated';

export interface HouseholdSyncEvent {
  householdId: string;
  topic: SyncTopic;
  timestamp: number;
}

const globalForEvents = globalThis as unknown as {
  cleanplateEvents?: EventEmitter;
};

function getEmitter(): EventEmitter {
  if (!globalForEvents.cleanplateEvents) {
    const emitter = new EventEmitter();
    emitter.setMaxListeners(200);
    globalForEvents.cleanplateEvents = emitter;
  }
  return globalForEvents.cleanplateEvents;
}

export function broadcastHouseholdEvent(
  householdId: string,
  topic: SyncTopic,
): void {
  const payload: HouseholdSyncEvent = {
    householdId,
    topic,
    timestamp: Date.now(),
  };
  getEmitter().emit(`hh:${householdId}`, payload);
}

export function subscribeHouseholdEvents(
  householdId: string,
  listener: (event: HouseholdSyncEvent) => void,
): () => void {
  const emitter = getEmitter();
  const channel = `hh:${householdId}`;
  emitter.on(channel, listener);
  return () => {
    emitter.off(channel, listener);
  };
}
