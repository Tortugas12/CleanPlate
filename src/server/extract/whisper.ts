import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const ALLOWED_WHISPER_MODELS = [
  'tiny.en-q5_1',
  'tiny.en',
  'base.en-q5_1',
  'base.en',
  'small.en-q5_1',
  'small.en',
  'medium.en-q5_0',
  'base',
  'small',
] as const;

export type WhisperModelName = (typeof ALLOWED_WHISPER_MODELS)[number];

export const DEFAULT_WHISPER_MODEL: WhisperModelName = 'small.en-q5_1';

const FFMPEG_TIMEOUT_MS = 60_000;
const WHISPER_CLI_TIMEOUT_MS = 180_000;
const WHISPER_API_TIMEOUT_MS = 180_000;
const MODEL_DOWNLOAD_TIMEOUT_MS = 300_000;

export interface WhisperProgressInfo {
  phase: 'model_download' | 'converting' | 'transcribing';
  percent: number;
  message: string;
}

export interface WhisperTranscriptionResult {
  text: string;
  engine: 'whisper.cpp' | 'whisper-api';
  model: string;
  durationMs: number;
}

const inFlightModelDownloads = new Map<string, Promise<string>>();

export function validateWhisperModel(rawModel: string): WhisperModelName {
  const trimmed = rawModel.trim();
  if ((ALLOWED_WHISPER_MODELS as readonly string[]).includes(trimmed)) {
    return trimmed as WhisperModelName;
  }
  throw new Error(
    `Unsupported WHISPER_MODEL "${trimmed}". Allowed models: ${ALLOWED_WHISPER_MODELS.join(', ')}`,
  );
}

export function getWhisperModel(): WhisperModelName {
  const raw = process.env.WHISPER_MODEL?.trim();
  if (!raw) return DEFAULT_WHISPER_MODEL;
  return validateWhisperModel(raw);
}

export function getWhisperDir(): string {
  const dataDir = process.env.DATA_DIR || '/data';
  return path.resolve(dataDir, 'whisper');
}

export function getWhisperThreads(): number {
  const raw = process.env.WHISPER_THREADS?.trim();
  if (raw) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      return Math.min(16, parsed);
    }
  }
  return Math.max(1, Math.min(4, os.cpus().length - 1));
}

export function cleanWhisperTranscript(raw: string): string {
  return raw
    .replace(
      /\[(?:\s*(?:BLANK_AUDIO|MUSIC|APPLAUSE|LAUGHTER|SILENCE|INAUDIBLE|NOISE|SOUND)\s*)\]/gi,
      ' ',
    )
    .replace(
      /\((?:\s*(?:music|applause|laughter|silence|inaudible|upbeat music|background music)\s*)\)/gi,
      ' ',
    )
    .replace(/[♪♫]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function createAbortError(message = 'Transcription cancelled'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export async function ensureWhisperModel(
  modelName: string = getWhisperModel(),
  onProgress?: (info: WhisperProgressInfo) => void,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  const validatedModel = validateWhisperModel(modelName);
  const whisperDir = getWhisperDir();
  const modelPath = path.join(whisperDir, `ggml-${validatedModel}.bin`);

  try {
    const stat = await fs.stat(modelPath);
    if (stat.isFile() && stat.size > 0) {
      return modelPath;
    }
  } catch {
    // Model not downloaded yet
  }

  if (signal?.aborted) {
    throw createAbortError();
  }

  const existing = inFlightModelDownloads.get(validatedModel);
  if (existing) {
    return existing;
  }

  const downloadPromise = (async () => {
    await fs.mkdir(whisperDir, { recursive: true });
    const tmpPath = `${modelPath}.tmp-${crypto.randomUUID()}`;
    const downloadUrl = `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${validatedModel}.bin`;

    onProgress?.({
      phase: 'model_download',
      percent: 0,
      message: `Downloading Whisper model (${validatedModel})…`,
    });

    const timeoutSignal = AbortSignal.timeout(MODEL_DOWNLOAD_TIMEOUT_MS);
    const combinedSignal = signal
      ? AbortSignal.any([signal, timeoutSignal])
      : timeoutSignal;

    let fileHandle: fs.FileHandle | null = null;
    try {
      const res = await fetchFn(downloadUrl, {
        method: 'GET',
        redirect: 'follow',
        signal: combinedSignal,
      });

      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        throw new Error(
          `Failed to download Whisper model "${validatedModel}" (HTTP ${res.status})`,
        );
      }

      const contentLength = Number.parseInt(
        res.headers.get('content-length') || '',
        10,
      );
      const totalBytes =
        Number.isFinite(contentLength) && contentLength > 0 ? contentLength : 0;

      fileHandle = await fs.open(tmpPath, 'w');

      if (res.body) {
        const reader = res.body.getReader();
        let received = 0;
        let lastReportedPercent = -1;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || value.byteLength === 0) continue;

            await fileHandle.write(value);
            received += value.byteLength;

            if (totalBytes > 0) {
              const pct = Math.min(99, Math.floor((received / totalBytes) * 100));
              if (pct >= lastReportedPercent + 5) {
                lastReportedPercent = pct;
                onProgress?.({
                  phase: 'model_download',
                  percent: pct,
                  message: `Downloading Whisper model (${validatedModel} · ${pct}%)…`,
                });
              }
            }
          }
        } finally {
          await reader.cancel().catch(() => undefined);
        }
      } else {
        const buf = Buffer.from(await res.arrayBuffer());
        await fileHandle.write(buf);
      }

      await fileHandle.close();
      fileHandle = null;

      await fs.rename(tmpPath, modelPath);
      onProgress?.({
        phase: 'model_download',
        percent: 100,
        message: `Whisper model (${validatedModel}) ready`,
      });
      return modelPath;
    } catch (err) {
      if (fileHandle) {
        await fileHandle.close().catch(() => undefined);
      }
      await fs.unlink(tmpPath).catch(() => undefined);
      if (signal?.aborted) {
        throw createAbortError();
      }
      throw err;
    }
  })();

  inFlightModelDownloads.set(validatedModel, downloadPromise);
  try {
    return await downloadPromise;
  } finally {
    inFlightModelDownloads.delete(validatedModel);
  }
}

export async function convertToWhisperWav(
  inputPath: string,
  outputWavPath: string,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) {
    throw createAbortError();
  }

  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        inputPath,
        '-vn',
        '-ar',
        '16000',
        '-ac',
        '1',
        '-c:a',
        'pcm_s16le',
        outputWavPath,
      ],
      {
        timeout: FFMPEG_TIMEOUT_MS,
        maxBuffer: 10 * 1024 * 1024,
        signal,
      },
    );
  } catch (err) {
    if (signal?.aborted) {
      throw createAbortError();
    }
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT') {
      throw new Error(
        'ffmpeg is not installed in this environment. Built-in audio transcription requires ffmpeg (bundled in the CleanPlate Docker image) or an external WHISPER_URL server.',
      );
    }
    throw new Error(
      `Failed to convert media to 16 kHz WAV with ffmpeg: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function runWhisperCli(
  args: string[],
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }

    const bin = process.env.WHISPER_CLI_PATH?.trim() || 'whisper-cli';
    const child = spawn(/*turbopackIgnore: true*/ bin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 4000) {
        stderr += chunk.toString('utf8');
      }
    });

    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve();
    };

    const onAbort = () => {
      child.kill('SIGKILL');
      finish(createAbortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(
        new Error(
          `whisper-cli timed out after ${Math.round(WHISPER_CLI_TIMEOUT_MS / 1000)}s`,
        ),
      );
    }, WHISPER_CLI_TIMEOUT_MS);

    child.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') {
        finish(
          new Error(
            'whisper-cli binary was not found. Built-in transcription is bundled in the CleanPlate Docker image; for local dev, install whisper.cpp or configure WHISPER_URL.',
          ),
        );
        return;
      }
      finish(new Error(`whisper-cli failed to start: ${err.message}`));
    });

    child.on('close', (exitCode) => {
      if (exitCode === 0) {
        finish();
      } else {
        finish(
          new Error(
            `whisper-cli exited with code ${exitCode ?? 'unknown'}: ${stderr.trim().slice(0, 300)}`,
          ),
        );
      }
    });
  });
}

async function transcribeWithRemoteApi(
  whisperUrl: string,
  inputPath: string,
  options?: {
    onProgress?: (info: WhisperProgressInfo) => void;
    signal?: AbortSignal;
    fetchFn?: typeof fetch;
  },
): Promise<WhisperTranscriptionResult> {
  const startedAt = Date.now();
  const fetchFn = options?.fetchFn ?? fetch;
  const model = process.env.WHISPER_API_MODEL?.trim() || getWhisperModel();

  options?.onProgress?.({
    phase: 'transcribing',
    percent: 30,
    message: `Transcribing audio via remote Whisper (${model})…`,
  });

  const fileBytes = await fs.readFile(inputPath);
  const formData = new FormData();
  const filename = path.basename(inputPath) || 'audio.mp3';
  formData.append('file', new Blob([fileBytes]), filename);
  formData.append('model', model);
  formData.append('response_format', 'json');

  const headers: Record<string, string> = {};
  const apiKey = process.env.WHISPER_API_KEY?.trim();
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
    headers['X-API-Key'] = apiKey;
  }

  const endpoint = `${whisperUrl.replace(/\/+$/, '')}/v1/audio/transcriptions`;
  const timeoutSignal = AbortSignal.timeout(WHISPER_API_TIMEOUT_MS);
  const combinedSignal = options?.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal;

  const res = await fetchFn(endpoint, {
    method: 'POST',
    headers,
    body: formData,
    signal: combinedSignal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(
      `Remote Whisper API failed (${res.status}): ${errText.slice(0, 200) || res.statusText}`,
    );
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  let rawText = '';
  if (contentType.includes('application/json')) {
    const data = (await res.json()) as { text?: unknown };
    rawText = typeof data.text === 'string' ? data.text : '';
  } else {
    rawText = await res.text();
  }

  const text = cleanWhisperTranscript(rawText);
  return {
    text,
    engine: 'whisper-api',
    model,
    durationMs: Date.now() - startedAt,
  };
}

export async function transcribeAudioFile(
  inputPath: string,
  options?: {
    onProgress?: (info: WhisperProgressInfo) => void;
    signal?: AbortSignal;
    fetchFn?: typeof fetch;
  },
): Promise<WhisperTranscriptionResult> {
  if (options?.signal?.aborted) {
    throw createAbortError();
  }

  const remoteWhisperUrl = process.env.WHISPER_URL?.trim();
  if (remoteWhisperUrl) {
    return transcribeWithRemoteApi(remoteWhisperUrl, inputPath, options);
  }

  const startedAt = Date.now();
  const model = getWhisperModel();
  const threads = getWhisperThreads();
  const prefix = `cp-whisper-${crypto.randomUUID()}`;
  const tmpDir = os.tmpdir();
  const wavPath = path.join(tmpDir, `${prefix}.wav`);
  const outPrefix = path.join(tmpDir, `${prefix}-out`);
  const outTxtPath = `${outPrefix}.txt`;

  try {
    options?.onProgress?.({
      phase: 'converting',
      percent: 15,
      message: 'Preparing audio track for Whisper…',
    });
    await convertToWhisperWav(inputPath, wavPath, options?.signal);

    const modelPath = await ensureWhisperModel(
      model,
      options?.onProgress,
      options?.signal,
      options?.fetchFn,
    );

    options?.onProgress?.({
      phase: 'transcribing',
      percent: 50,
      message: `Transcribing spoken recipe with Whisper (${model})…`,
    });

    await runWhisperCli(
      [
        '-m',
        modelPath,
        '-f',
        wavPath,
        '-t',
        String(threads),
        '--no-timestamps',
        '--output-txt',
        '--output-file',
        outPrefix,
      ],
      options?.signal,
    );

    const rawTranscript = await fs.readFile(outTxtPath, 'utf8').catch(() => '');
    const text = cleanWhisperTranscript(rawTranscript);
    const durationMs = Date.now() - startedAt;

    console.info(
      `[whisper] completed engine=whisper.cpp model=${model} threads=${threads} chars=${text.length} duration=${durationMs}ms`,
    );

    return {
      text,
      engine: 'whisper.cpp',
      model,
      durationMs,
    };
  } finally {
    await fs.unlink(wavPath).catch(() => undefined);
    await fs.unlink(outTxtPath).catch(() => undefined);
  }
}
