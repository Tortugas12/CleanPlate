import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { requireAuth } from '@/server/auth';
import {
  enqueueExtractionJob,
  getTmpUploadsDir,
} from '@/server/extract/jobRunner';
import {
  runUploadedMediaPipeline,
  type ExtractProgressEvent,
} from '@/server/extract/pipeline';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB
const HEARTBEAT_INTERVAL_MS = 10_000;

const ALLOWED_MEDIA_MIMES = new Set([
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'audio/mpeg',
  'audio/mp4',
  'audio/m4a',
  'audio/x-m4a',
  'audio/wav',
  'audio/x-wav',
  'audio/ogg',
  'audio/webm',
]);

const ALLOWED_MEDIA_EXTENSIONS = new Set([
  '.mp4',
  '.mov',
  '.webm',
  '.m4a',
  '.mp3',
  '.wav',
  '.ogg',
]);

function formatSseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function getValidatedMediaExtension(file: File): string | null {
  const mime = (file.type || '').split(';')[0]?.trim().toLowerCase() ?? '';
  const ext = path.extname(file.name || '').toLowerCase();

  if (ext && ALLOWED_MEDIA_EXTENSIONS.has(ext)) {
    return ext;
  }
  if (mime && ALLOWED_MEDIA_MIMES.has(mime)) {
    if (mime === 'video/mp4') return '.mp4';
    if (mime === 'video/quicktime') return '.mov';
    if (mime === 'video/webm' || mime === 'audio/webm') return '.webm';
    if (mime === 'audio/mpeg') return '.mp3';
    if (mime === 'audio/mp4' || mime === 'audio/m4a' || mime === 'audio/x-m4a') {
      return '.m4a';
    }
    if (mime === 'audio/wav' || mime === 'audio/x-wav') return '.wav';
    if (mime === 'audio/ogg') return '.ogg';
  }
  return null;
}

async function writeUploadedFileToTemp(
  file: File,
  ext: string,
  targetPath?: string,
): Promise<string> {
  const tmpPath =
    targetPath ?? path.join(os.tmpdir(), `cp-upload-${crypto.randomUUID()}${ext}`);
  if (targetPath) {
    await fs.mkdir(path.dirname(tmpPath), { recursive: true });
  }
  const fileHandle = await fs.open(/*turbopackIgnore: true*/ tmpPath, 'w');
  let written = 0;

  try {
    const reader = file.stream().getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        written += value.byteLength;
        if (written > MAX_UPLOAD_BYTES) {
          throw new Error('FILE_TOO_LARGE');
        }
        await fileHandle.write(value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    await fileHandle.close();
    return tmpPath;
  } catch (err) {
    await fileHandle.close().catch(() => undefined);
    await fs.unlink(tmpPath).catch(() => undefined);
    throw err;
  }
}

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const contentLength = Number.parseInt(
    request.headers.get('content-length') || '',
    10,
  );
  if (Number.isFinite(contentLength) && contentLength > MAX_UPLOAD_BYTES + 1024 * 1024) {
    return NextResponse.json(
      { error: 'Uploaded file exceeds the 100 MB maximum size limit.' },
      { status: 413 },
    );
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json(
      { error: 'Invalid multipart form-data upload.' },
      { status: 400 },
    );
  }

  const fileField = formData.get('file');
  if (!(fileField instanceof File) || fileField.size === 0) {
    return NextResponse.json(
      { error: 'Please select a video or audio file to upload.' },
      { status: 400 },
    );
  }

  if (fileField.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json(
      { error: 'Uploaded file exceeds the 100 MB maximum size limit.' },
      { status: 413 },
    );
  }

  const ext = getValidatedMediaExtension(fileField);
  if (!ext) {
    return NextResponse.json(
      {
        error:
          'Unsupported media format. Upload an MP4, MOV, WebM, M4A, MP3, WAV, or OGG file.',
      },
      { status: 400 },
    );
  }

  const rawNotes = formData.get('notes');
  const notes =
    typeof rawNotes === 'string' ? rawNotes.trim().slice(0, 10_000) : undefined;

  const requestUrl = new URL(request.url);
  const formMode = formData.get('mode');
  const isQueueMode =
    requestUrl.searchParams.get('mode') === 'queue' ||
    (typeof formMode === 'string' && formMode === 'queue');

  if (isQueueMode) {
    const jobId = crypto.randomUUID();
    const uploadPath = path.join(
      /*turbopackIgnore: true*/ getTmpUploadsDir(),
      `${jobId}${ext}`,
    );
    try {
      await writeUploadedFileToTemp(fileField, ext, uploadPath);
    } catch (err) {
      if (err instanceof Error && err.message === 'FILE_TOO_LARGE') {
        return NextResponse.json(
          { error: 'Uploaded file exceeds the 100 MB maximum size limit.' },
          { status: 413 },
        );
      }
      return NextResponse.json(
        { error: 'Failed to store uploaded media file for transcription.' },
        { status: 500 },
      );
    }

    try {
      const filename = fileField.name || `upload${ext}`;
      const job = await enqueueExtractionJob({
        id: jobId,
        householdId: auth.user.householdId,
        userId: auth.user.id,
        sourceType: 'upload',
        sourceLabel: filename.slice(0, 500),
        payload: {
          uploadPath,
          filename,
          ...(notes ? { notes } : {}),
        },
      });
      return NextResponse.json({ job }, { status: 202 });
    } catch {
      await fs.unlink(uploadPath).catch(() => undefined);
      return NextResponse.json(
        { error: 'Failed to enqueue media upload for extraction.' },
        { status: 500 },
      );
    }
  }

  let tmpPath: string;
  try {
    tmpPath = await writeUploadedFileToTemp(fileField, ext);
  } catch (err) {
    if (err instanceof Error && err.message === 'FILE_TOO_LARGE') {
      return NextResponse.json(
        { error: 'Uploaded file exceeds the 100 MB maximum size limit.' },
        { status: 413 },
      );
    }
    return NextResponse.json(
      { error: 'Failed to store uploaded media file for transcription.' },
      { status: 500 },
    );
  }

  const cleanupTempFile = async () => {
    await fs.unlink(tmpPath).catch(() => undefined);
  };

  const wantsSse =
    request.headers.get('accept')?.toLowerCase().includes('text/event-stream') ??
    false;

  if (!wantsSse) {
    try {
      const result = await runUploadedMediaPipeline(
        {
          filePath: tmpPath,
          filename: fileField.name || `upload${ext}`,
          notes,
        },
        { signal: request.signal },
      );
      return NextResponse.json(result);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to extract recipe from upload';
      return NextResponse.json({ error: message }, { status: 502 });
    } finally {
      await cleanupTempFile();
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

      heartbeat = setInterval(() => {
        safeEnqueue(': ping\n\n');
      }, HEARTBEAT_INTERVAL_MS);

      const onAbort = () => {
        clearHeartbeat();
        safeClose();
      };
      request.signal.addEventListener('abort', onAbort, { once: true });

      void (async () => {
        try {
          const result = await runUploadedMediaPipeline(
            {
              filePath: tmpPath,
              filename: fileField.name || `upload${ext}`,
              notes,
            },
            {
              signal: request.signal,
              onProgress: (event: ExtractProgressEvent) => {
                safeEnqueue(formatSseEvent('progress', event));
              },
            },
          );
          if (!request.signal.aborted) {
            safeEnqueue(formatSseEvent('result', result));
          }
        } catch (err) {
          if (
            !request.signal.aborted &&
            !(err instanceof Error && err.name === 'AbortError')
          ) {
            const message =
              err instanceof Error
                ? err.message
                : 'Failed to extract recipe from upload';
            safeEnqueue(
              formatSseEvent('error', { error: message, status: 502 }),
            );
          }
        } finally {
          clearHeartbeat();
          request.signal.removeEventListener('abort', onAbort);
          await cleanupTempFile();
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
