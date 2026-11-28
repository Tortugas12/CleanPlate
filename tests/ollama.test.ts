import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  callOllamaChatDetailed,
  computeDynamicNumCtx,
  DEFAULT_OLLAMA_KEEP_ALIVE,
  DEFAULT_OLLAMA_MAX_INPUT_CHARS,
  DEFAULT_OLLAMA_MODEL,
  DEFAULT_OLLAMA_NUM_PREDICT,
  DEFAULT_OLLAMA_TIMEOUT_MS,
  getOllamaKeepAlive,
  getOllamaMaxInputChars,
  getOllamaModel,
  getOllamaNumPredict,
  getOllamaTimeoutMs,
} from '@/server/extract/ollama';

const ORIGINAL_ENV = { ...process.env };

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  vi.restoreAllMocks();
});

describe('ollama configuration helpers', () => {
  it('returns tuned Phase 1 defaults when env vars are unset', () => {
    delete process.env.OLLAMA_MODEL;
    delete process.env.OLLAMA_KEEP_ALIVE;
    delete process.env.OLLAMA_MAX_INPUT_CHARS;
    delete process.env.OLLAMA_NUM_PREDICT;
    delete process.env.OLLAMA_TIMEOUT_MS;

    expect(getOllamaModel()).toBe(DEFAULT_OLLAMA_MODEL);
    expect(DEFAULT_OLLAMA_MODEL).toBe('qwen2.5:1.5b');
    expect(getOllamaKeepAlive()).toBe(DEFAULT_OLLAMA_KEEP_ALIVE);
    expect(DEFAULT_OLLAMA_KEEP_ALIVE).toBe(-1);
    expect(getOllamaMaxInputChars()).toBe(DEFAULT_OLLAMA_MAX_INPUT_CHARS);
    expect(DEFAULT_OLLAMA_MAX_INPUT_CHARS).toBe(3500);
    expect(getOllamaNumPredict()).toBe(DEFAULT_OLLAMA_NUM_PREDICT);
    expect(DEFAULT_OLLAMA_NUM_PREDICT).toBe(1024);
    expect(getOllamaTimeoutMs()).toBe(DEFAULT_OLLAMA_TIMEOUT_MS);
    expect(DEFAULT_OLLAMA_TIMEOUT_MS).toBe(180_000);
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
    process.env.OLLAMA_NUM_PREDICT = '99999';
    process.env.OLLAMA_TIMEOUT_MS = '5000';

    expect(getOllamaMaxInputChars()).toBe(1000);
    expect(getOllamaNumPredict()).toBe(4096);
    expect(getOllamaTimeoutMs()).toBe(15_000);

    process.env.OLLAMA_MAX_INPUT_CHARS = 'not-a-number';
    expect(getOllamaMaxInputChars()).toBe(3500);
  });
});

describe('computeDynamicNumCtx', () => {
  it('selects 2048 for short prompts, 3072 for medium prompts, and 4096 for large prompts', () => {
    delete process.env.OLLAMA_NUM_CTX;

    const shortMsgs = [
      { role: 'system' as const, content: 'x'.repeat(600) },
      { role: 'user' as const, content: 'y'.repeat(1200) },
    ];
    // (1800 / 4 = 450) + 1024 + 256 = 1730 <= 2048
    expect(computeDynamicNumCtx(shortMsgs, 1024)).toBe(2048);

    const medMsgs = [
      { role: 'system' as const, content: 'x'.repeat(600) },
      { role: 'user' as const, content: 'y'.repeat(3500) },
    ];
    // (4101 / 4 = 1026) + 1024 + 256 = 2306 <= 3072
    expect(computeDynamicNumCtx(medMsgs, 1024)).toBe(3072);

    const largeMsgs = [
      { role: 'system' as const, content: 'x'.repeat(600) },
      { role: 'user' as const, content: 'y'.repeat(8000) },
    ];
    // (8601 / 4 = 2151) + 1024 + 256 = 3431 > 3072 -> 4096
    expect(computeDynamicNumCtx(largeMsgs, 1024)).toBe(4096);
  });

  it('respects explicit OLLAMA_NUM_CTX override', () => {
    process.env.OLLAMA_NUM_CTX = '2560';
    expect(
      computeDynamicNumCtx([{ role: 'user', content: 'hello' }], 1024),
    ).toBe(2560);
  });
});

describe('callOllamaChatDetailed', () => {
  it('sends keep_alive, dynamic num_ctx, num_predict, and repeat_penalty', async () => {
    process.env.OLLAMA_BASE_URL = 'http://ollama.local:11434';
    delete process.env.OLLAMA_NUM_CTX;

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          message: { content: '{"ok":true}' },
          total_duration: 1_500_000_000,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const result = await callOllamaChatDetailed([
      { role: 'system', content: 'Short system' },
      { role: 'user', content: 'Short user' },
    ]);

    expect(result.content).toBe('{"ok":true}');
    expect(result.durationMs).toBe(1500);
    expect(result.model).toBe('qwen2.5:1.5b');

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

    expect(payload.model).toBe('qwen2.5:1.5b');
    expect(payload.keep_alive).toBe(-1);
    expect(payload.think).toBe(false);
    expect(payload.stream).toBe(false);
    expect(payload.options).toEqual({
      temperature: 0,
      num_ctx: 2048,
      num_predict: 1024,
      repeat_penalty: 1.1,
    });
  });

  it('surfaces actionable timeout error message', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(
      new DOMException('timed out', 'TimeoutError'),
    );

    await expect(
      callOllamaChatDetailed([{ role: 'user', content: 'hello' }], {}, 30_000),
    ).rejects.toThrow(/timed out after 30s.*qwen2\.5:1\.5b.*OLLAMA_TIMEOUT_MS/i);
  });
});
