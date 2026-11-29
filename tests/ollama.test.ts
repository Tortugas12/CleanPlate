import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  callOllamaChatDetailed,
  computeDynamicNumCtx,
  DEFAULT_OLLAMA_KEEP_ALIVE,
  DEFAULT_OLLAMA_MAX_INPUT_CHARS,
  DEFAULT_OLLAMA_MODEL,
  DEFAULT_OLLAMA_NUM_PREDICT,
  DEFAULT_OLLAMA_STALL_TIMEOUT_MS,
  DEFAULT_OLLAMA_TIMEOUT_MS,
  getOllamaKeepAlive,
  getOllamaMaxInputChars,
  getOllamaModel,
  getOllamaNumPredict,
  getOllamaStallTimeoutMs,
  getOllamaTimeoutMs,
  type OllamaProgressInfo,
} from '@/server/extract/ollama';

const ORIGINAL_ENV = { ...process.env };

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  vi.restoreAllMocks();
});

function createNdjsonResponse(lines: unknown[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const obj of lines) {
        controller.enqueue(encoder.encode(`${JSON.stringify(obj)}\n`));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'application/x-ndjson' },
  });
}

describe('ollama configuration helpers', () => {
  it('returns accuracy-first rev_02 defaults when env vars are unset', () => {
    delete process.env.OLLAMA_MODEL;
    delete process.env.OLLAMA_KEEP_ALIVE;
    delete process.env.OLLAMA_MAX_INPUT_CHARS;
    delete process.env.OLLAMA_NUM_PREDICT;
    delete process.env.OLLAMA_STALL_TIMEOUT_MS;
    delete process.env.OLLAMA_TIMEOUT_MS;

    expect(getOllamaModel()).toBe(DEFAULT_OLLAMA_MODEL);
    expect(DEFAULT_OLLAMA_MODEL).toBe('qwen2.5:3b');
    expect(getOllamaKeepAlive()).toBe(DEFAULT_OLLAMA_KEEP_ALIVE);
    expect(DEFAULT_OLLAMA_KEEP_ALIVE).toBe(-1);
    expect(getOllamaMaxInputChars()).toBe(DEFAULT_OLLAMA_MAX_INPUT_CHARS);
    expect(DEFAULT_OLLAMA_MAX_INPUT_CHARS).toBe(6000);
    expect(getOllamaNumPredict()).toBe(DEFAULT_OLLAMA_NUM_PREDICT);
    expect(DEFAULT_OLLAMA_NUM_PREDICT).toBe(2048);
    expect(getOllamaStallTimeoutMs()).toBe(DEFAULT_OLLAMA_STALL_TIMEOUT_MS);
    expect(DEFAULT_OLLAMA_STALL_TIMEOUT_MS).toBe(60_000);
    expect(getOllamaTimeoutMs()).toBe(DEFAULT_OLLAMA_TIMEOUT_MS);
    expect(DEFAULT_OLLAMA_TIMEOUT_MS).toBe(300_000);
  });

  it('returns JSON numbers for integer OLLAMA_KEEP_ALIVE values and preserves duration strings', () => {
    delete process.env.OLLAMA_KEEP_ALIVE;
    expect(getOllamaKeepAlive()).toBe(-1);

    process.env.OLLAMA_KEEP_ALIVE = '  ';
    expect(getOllamaKeepAlive()).toBe(-1);

    process.env.OLLAMA_KEEP_ALIVE = '-1';
    expect(getOllamaKeepAlive()).toBe(-1);

    process.env.OLLAMA_KEEP_ALIVE = '0';
    expect(getOllamaKeepAlive()).toBe(0);

    process.env.OLLAMA_KEEP_ALIVE = '300';
    expect(getOllamaKeepAlive()).toBe(300);

    process.env.OLLAMA_KEEP_ALIVE = '-1m';
    expect(getOllamaKeepAlive()).toBe('-1m');

    process.env.OLLAMA_KEEP_ALIVE = '24h';
    expect(getOllamaKeepAlive()).toBe('24h');
  });

  it('clamps numeric env overrides safely', () => {
    process.env.OLLAMA_MAX_INPUT_CHARS = '200';
    process.env.OLLAMA_NUM_PREDICT = '100';
    process.env.OLLAMA_STALL_TIMEOUT_MS = '999999';
    process.env.OLLAMA_TIMEOUT_MS = '5000';

    expect(getOllamaMaxInputChars()).toBe(1500);
    expect(getOllamaNumPredict()).toBe(512);
    expect(getOllamaStallTimeoutMs()).toBe(180_000);
    expect(getOllamaTimeoutMs()).toBe(15_000);

    process.env.OLLAMA_MAX_INPUT_CHARS = 'not-a-number';
    expect(getOllamaMaxInputChars()).toBe(6000);
  });
});

describe('computeDynamicNumCtx', () => {
  it('selects 2048, 3072, 4096, or 6144 based on prompt size and numPredict', () => {
    delete process.env.OLLAMA_NUM_CTX;

    const shortMsgs = [
      { role: 'system' as const, content: 'x'.repeat(600) },
      { role: 'user' as const, content: 'y'.repeat(1200) },
    ];
    // (1801 / 4 = 451) + 1024 + 256 = 1731 <= 2048
    expect(computeDynamicNumCtx(shortMsgs, 1024)).toBe(2048);

    const medMsgs = [
      { role: 'system' as const, content: 'x'.repeat(600) },
      { role: 'user' as const, content: 'y'.repeat(3500) },
    ];
    // (4101 / 4 = 1026) + 1024 + 256 = 2306 <= 3072
    expect(computeDynamicNumCtx(medMsgs, 1024)).toBe(3072);

    const largeMsgs = [
      { role: 'system' as const, content: 'x'.repeat(600) },
      { role: 'user' as const, content: 'y'.repeat(6000) },
    ];
    // (6601 / 4 = 1651) + 2048 + 256 = 3955 <= 4096
    expect(computeDynamicNumCtx(largeMsgs, 2048)).toBe(4096);

    const xlargeMsgs = [
      { role: 'system' as const, content: 'x'.repeat(1000) },
      { role: 'user' as const, content: 'y'.repeat(12000) },
    ];
    // (13001 / 4 = 3251) + 2048 + 256 = 5555 > 4096 -> 6144
    expect(computeDynamicNumCtx(xlargeMsgs, 2048)).toBe(6144);
  });

  it('respects explicit OLLAMA_NUM_CTX override', () => {
    process.env.OLLAMA_NUM_CTX = '2560';
    expect(
      computeDynamicNumCtx([{ role: 'user', content: 'hello' }], 1024),
    ).toBe(2560);
  });
});

describe('callOllamaChatDetailed', () => {
  it('streams NDJSON chunks with stream: true, emits progress, and tracks eval_count', async () => {
    process.env.OLLAMA_BASE_URL = 'http://ollama.local:11434';
    delete process.env.OLLAMA_NUM_CTX;
    delete process.env.OLLAMA_MODEL;

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      createNdjsonResponse([
        { message: { content: '{"ok":' }, done: false },
        { message: { content: 'true}' }, done: false },
        {
          message: { content: '' },
          done: true,
          total_duration: 1_500_000_000,
          eval_count: 14,
        },
      ]),
    );

    const progressEvents: OllamaProgressInfo[] = [];
    const result = await callOllamaChatDetailed(
      [
        { role: 'system', content: 'Short system' },
        { role: 'user', content: 'Short user' },
      ],
      {},
      {
        onProgress: (info) => progressEvents.push(info),
      },
    );

    expect(result.content).toBe('{"ok":true}');
    expect(result.durationMs).toBe(1500);
    expect(result.model).toBe('qwen2.5:3b');
    expect(result.tokensGenerated).toBe(14);
    expect(progressEvents.some((e) => e.phase === 'loading')).toBe(true);
    expect(progressEvents.some((e) => e.phase === 'generating')).toBe(true);

    const [, init] = fetchSpy.mock.calls[0] ?? [];
    const payload = JSON.parse(String(init?.body)) as {
      model: string;
      keep_alive: string | number;
      think: boolean;
      stream: boolean;
      options: {
        temperature: number;
        num_ctx: number;
        num_predict: number;
        repeat_penalty: number;
      };
    };

    expect(payload.model).toBe('qwen2.5:3b');
    expect(payload.keep_alive).toBe(-1);
    expect(payload.think).toBe(false);
    expect(payload.stream).toBe(true);
    expect(payload.options).toEqual({
      temperature: 0,
      num_ctx: 3072,
      num_predict: 2048,
      repeat_penalty: 1.1,
    });
  });

  it('detects stream inactivity stall timeout', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const signal = init?.signal;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          signal?.addEventListener('abort', () => {
            controller.error(new DOMException('aborted', 'AbortError'));
          });
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'application/x-ndjson' },
      });
    });

    await expect(
      callOllamaChatDetailed(
        [{ role: 'user', content: 'hello' }],
        {},
        { stallTimeoutMs: 40, timeoutMs: 5000 },
      ),
    ).rejects.toThrow(/stalled.*OLLAMA_STALL_TIMEOUT_MS/i);
  });

  it('aborts cleanly when caller AbortSignal fires', async () => {
    const callerController = new AbortController();
    callerController.abort();

    await expect(
      callOllamaChatDetailed(
        [{ role: 'user', content: 'hello' }],
        {},
        { signal: callerController.signal },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('surfaces actionable overall timeout error message', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(
      new DOMException('timed out', 'TimeoutError'),
    );

    await expect(
      callOllamaChatDetailed([{ role: 'user', content: 'hello' }], {}, 30_000),
    ).rejects.toThrow(/timed out after 30s.*qwen2\.5:3b.*OLLAMA_TIMEOUT_MS/i);
  });
});
