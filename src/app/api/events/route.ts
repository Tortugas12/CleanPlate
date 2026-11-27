import { requireAuth } from '@/server/auth';
import {
  subscribeHouseholdEvents,
  type HouseholdSyncEvent,
} from '@/server/events';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const householdId = auth.user.householdId;
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (chunk: string) => {
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          // stream already closed
        }
      };

      send(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);

      const unsubscribe = subscribeHouseholdEvents(
        householdId,
        (event: HouseholdSyncEvent) => {
          send(`event: sync\ndata: ${JSON.stringify(event)}\n\n`);
        },
      );

      const heartbeat = setInterval(() => {
        send(': heartbeat\n\n');
      }, 25_000);

      request.signal.addEventListener('abort', () => {
        clearInterval(heartbeat);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // ignore
        }
      });
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
