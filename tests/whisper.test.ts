import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ALLOWED_WHISPER_MODELS,
  cleanWhisperTranscript,
  DEFAULT_WHISPER_MODEL,
  getWhisperModel,
  transcribeAudioFile,
  validateWhisperModel,
} from '@/server/extract/whisper';

const ORIGINAL_ENV = { ...process.env };

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  vi.restoreAllMocks();
});

describe('whisper model validation & transcript cleaning', () => {
  it('defaults to small.en-q5_1 and validates against ALLOWED_WHISPER_MODELS', () => {
    delete process.env.WHISPER_MODEL;
    expect(getWhisperModel()).toBe(DEFAULT_WHISPER_MODEL);
    expect(DEFAULT_WHISPER_MODEL).toBe('small.en-q5_1');

    for (const model of ALLOWED_WHISPER_MODELS) {
      expect(validateWhisperModel(model)).toBe(model);
    }

    expect(() => validateWhisperModel('../../etc/passwd')).toThrow(
      /Unsupported WHISPER_MODEL/i,
    );
    expect(() => validateWhisperModel('unknown-model')).toThrow(
      /Unsupported WHISPER_MODEL/i,
    );
  });

  it('strips [BLANK_AUDIO], [MUSIC], (music), and normalizes whitespace', () => {
    expect(
      cleanWhisperTranscript(
        '[BLANK_AUDIO]  [MUSIC] Add two tablespoons of butter (music) and   simmer for 5 minutes. ♪ [APPLAUSE]',
      ),
    ).toBe('Add two tablespoons of butter and simmer for 5 minutes.');

    expect(cleanWhisperTranscript('[BLANK_AUDIO]\n[MUSIC]\n(silence)')).toBe('');
  });
});

describe('transcribeAudioFile', () => {
  it('uses remote WHISPER_URL OpenAI-compatible API when configured', async () => {
    process.env.WHISPER_URL = 'http://whisper.local:9000/';
    process.env.WHISPER_API_KEY = 'secret-key-123';
    process.env.WHISPER_MODEL = 'base.en-q5_1';

    const tmpFile = path.join(os.tmpdir(), `cp-whisper-test-${Date.now()}.mp3`);
    await fs.writeFile(tmpFile, Buffer.from('fake-mp3-bytes'));

    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          text: '[MUSIC] Melt 2 tablespoons butter and add 3 cloves garlic. [BLANK_AUDIO]',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    try {
      const result = await transcribeAudioFile(tmpFile, { fetchFn: mockFetch });
      expect(result.engine).toBe('whisper-api');
      expect(result.model).toBe('base.en-q5_1');
      expect(result.text).toBe(
        'Melt 2 tablespoons butter and add 3 cloves garlic.',
      );

      expect(mockFetch).toHaveBeenCalledTimes(1);
      const [endpoint, init] = mockFetch.mock.calls[0] ?? [];
      expect(endpoint).toBe('http://whisper.local:9000/v1/audio/transcriptions');
      expect(init?.method).toBe('POST');
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer secret-key-123');
      expect(headers['X-API-Key']).toBe('secret-key-123');
      expect(init?.body).toBeInstanceOf(FormData);
    } finally {
      await fs.unlink(tmpFile).catch(() => undefined);
    }
  });

  it('surfaces a clean error when local whisper-cli or ffmpeg is unavailable', async () => {
    delete process.env.WHISPER_URL;
    process.env.WHISPER_CLI_PATH = '/nonexistent/whisper-cli-binary';
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-whisper-missing-'));
    process.env.DATA_DIR = tmpDir;

    // Pre-create dummy model file so ensureWhisperModel does not attempt network download
    const whisperDir = path.join(tmpDir, 'whisper');
    await fs.mkdir(whisperDir, { recursive: true });
    await fs.writeFile(
      path.join(whisperDir, `ggml-${DEFAULT_WHISPER_MODEL}.bin`),
      Buffer.from('dummy-ggml'),
    );

    const tmpAudio = path.join(tmpDir, 'clip.wav');
    await fs.writeFile(tmpAudio, Buffer.from('RIFF....WAVE'));

    try {
      await expect(transcribeAudioFile(tmpAudio)).rejects.toThrow(
        /whisper-cli|ffmpeg/i,
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });
});
