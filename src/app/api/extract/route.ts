import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth } from '@/server/auth';
import {
  runExtractionPipeline,
  type ExtractProgressEvent,
} from '@/server/extract/pipeline';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const HEARTBEAT_INTERVAL_MS = 10_000;

const extractRequestSchema = z
  .object({
    url: z.string().trim().max(2000).optional(),
    rawText: z.string().trim().max(30000).optional(),
  })
  .refine(
    (d) => (d.url && d.url.length > 0) || (d.rawText && d.rawText.length > 0),
    { message: 'Provide a recipe link or paste recipe text' },
  );

function classifyExtractError(err: unknown): { message: string; status: number } {
  const message =
    err instanceof Error ? err.message : 'Failed to extract recipe';
  const isClientError =
    message.includes('valid http') ||
    message.includes('not allowed') ||
    message.includes('private network') ||
    message.includes('Not enough recipe text');
  return { message, status: isClientError ? 400 : 502 };
}

function formatSseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'Invalid JSON request body' },
      { status: 400 },
    );
  }

  const parsed = extractRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid extraction request' },
      { status: 400 },
    );
  }

  const wantsSse =
    request.headers.get('accept')?.toLowerCase().includes('text/event-stream') ??
    false;

  if (!wantsSse) {
    try {
      const result = await runExtractionPipeline(parsed.data, {
        signal: request.signal,
      });
      return NextResponse.json(result);
    } catch (err) {
      const { message, status } = classifyExtractError(err);
      return NextResponse.json({ error: message }, { status });
    }
  }

  const encoder = new TextEncoder();
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  const clearHeartbeat = () => {
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const safeEnqueue = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
        }
      };

      const safeClose = () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          // already closed
        }
      };

      const onAbort = () => {
        clearHeartbeat();
        safeClose();
      };

      heartbeat = setInterval(() => {
        safeEnqueue(': ping\n\n');
      }, HEARTBEAT_INTERVAL_MS);

      request.signal.addEventListener('abort', onAbort, { once: true });

      void (async () => {
        try {
          const result = await runExtractionPipeline(parsed.data, {
            signal: request.signal,
            onProgress: (event: ExtractProgressEvent) => {
              safeEnqueue(formatSseEvent('progress', event));
            },
          });
          if (!request.signal.aborted) {
            safeEnqueue(formatSseEvent('result', result));
          }
        } catch (err) {
          if (
            !request.signal.aborted &&
            !(err instanceof Error && err.name === 'AbortError')
          ) {
            const { message, status } = classifyExtractError(err);
            safeEnqueue(formatSseEvent('error', { error: message, status }));
          }
        } finally {
          clearHeartbeat();
          request.signal.removeEventListener('abort', onAbort);
          safeClose();
        }
      })();
    },
    cancel() {
      clearHeartbeat();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
