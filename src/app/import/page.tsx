'use client';

import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Check,
  ChevronDown,
  ClipboardPaste,
  Copy,
  FileAudio,
  FileText,
  Link2,
  Loader2,
  Pencil,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { Button, Card, ErrorBanner, LoadingSkeleton } from '@/components/ui';
import {
  RecipeForm,
  type RecipeFormInitialValues,
} from '@/components/RecipeForm';
import type { RecipeInput, SourceType } from '@/domain/types';
import type { ExtractedRecipeDraft } from '@/domain/jsonld';

type ImportMode = 'url' | 'upload' | 'text';

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB

interface ExtractApiResponse {
  status?: 'ok' | 'needs_manual_text';
  extractor?:
    | 'jsonld'
    | 'ollama'
    | 'ytdlp+ollama'
    | 'ytdlp+whisper+ollama'
    | 'upload+whisper+ollama'
    | 'themealdb';
  sourceType?: SourceType | 'video_upload';
  sourceUrl?: string | null;
  recipe?: ExtractedRecipeDraft;
  extractedTranscript?: string;
  message?: string;
  error?: string;
}

interface ExtractProgressPayload {
  stage:
    | 'fetch'
    | 'audio_download'
    | 'transcribe'
    | 'parse'
    | 'ai_load'
    | 'ai_generate'
    | 'validate';
  percent: number;
  message: string;
  tokensGenerated?: number;
  model?: string;
  elapsedMs: number;
}

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function isVideoLinkUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
    return (
      host === 'youtube.com' ||
      host === 'm.youtube.com' ||
      host === 'youtu.be' ||
      host === 'tiktok.com' ||
      host.endsWith('.tiktok.com') ||
      host === 'instagram.com' ||
      host.endsWith('.instagram.com')
    );
  } catch {
    return false;
  }
}

function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function toPersistedSourceType(
  sourceType?: SourceType | 'video_upload',
): SourceType {
  if (!sourceType || sourceType === 'video_upload') return 'manual';
  return sourceType;
}

function ImportPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialQueryUrl = searchParams.get('url')?.trim() ?? '';

  const [mode, setMode] = useState<ImportMode>('url');
  const [url, setUrl] = useState(
    isValidHttpUrl(initialQueryUrl) ? initialQueryUrl : '',
  );
  const [rawText, setRawText] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadNotes, setUploadNotes] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [progressPercent, setProgressPercent] = useState(0);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<RecipeFormInitialValues | null>(null);
  const [extractorBadge, setExtractorBadge] = useState<string | null>(null);
  const [extractedTranscript, setExtractedTranscript] = useState<string | null>(
    null,
  );
  const [copiedTranscript, setCopiedTranscript] = useState(false);
  const autoExtractTriggeredRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Abort any in-flight extraction if the user navigates away
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, []);

  async function pasteFromClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        if (text.trim().startsWith('http://') || text.trim().startsWith('https://')) {
          setUrl(text.trim());
          setMode('url');
        } else {
          setRawText(text);
          setMode('text');
        }
      }
    } catch {
      setError('Clipboard access was blocked by the browser. Paste manually into the box.');
    }
  }

  const handleCancelExtract = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
  }, []);

  const handleExtractResult = useCallback((data: ExtractApiResponse) => {
    if (data.status === 'needs_manual_text') {
      setFallbackNotice(
        data.message ||
          'Automatic reading was blocked. Paste the video caption or recipe text below.',
      );
      setMode('text');
      return;
    }

    if (data.status === 'ok' && data.recipe) {
      setDraft({
        title: data.recipe.title,
        sourceUrl: data.sourceUrl || '',
        sourceType: toPersistedSourceType(data.sourceType),
        imagePath: null,
        remoteImageUrl: data.recipe.remoteImageUrl,
        servings: data.recipe.servings,
        prepMinutes: data.recipe.prepMinutes,
        cookMinutes: data.recipe.cookMinutes,
        ingredients: data.recipe.ingredients,
        steps: data.recipe.steps,
        tags: data.recipe.tags,
        isFavorite: false,
        notes: data.recipe.notes || '',
      });
      setExtractedTranscript(data.extractedTranscript?.trim() || null);
      setExtractorBadge(
        data.extractor === 'jsonld'
          ? 'Extracted cleanly via JSON-LD'
          : data.extractor === 'themealdb'
            ? 'Imported cleanly from TheMealDB'
            : data.extractor === 'ytdlp+whisper+ollama'
              ? 'Extracted via Whisper Audio Transcription + Local AI'
              : data.extractor === 'upload+whisper+ollama'
                ? 'Extracted via Uploaded Media + Whisper + Local AI'
                : data.extractor === 'ytdlp+ollama'
                  ? 'Extracted via Video Transcript + Local AI'
                  : 'Extracted via Local Ollama AI',
      );
    }
  }, [setMode]);

  const consumeExtractResponse = useCallback(
    async (res: Response) => {
      if (res.status === 401) {
        router.push('/login');
        return;
      }

      const contentType = (res.headers.get('content-type') || '').toLowerCase();

      if (!res.ok || !contentType.includes('text/event-stream') || !res.body) {
        const data = (await res.json()) as ExtractApiResponse;
        if (!res.ok) {
          setError(data.error || 'Could not extract recipe from that source.');
          return;
        }
        handleExtractResult(data);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let receivedTerminalEvent = false;

      const processFrame = (rawFrame: string) => {
        const lines = rawFrame.split(/\r?\n/);
        let eventName = 'message';
        const dataLines: string[] = [];

        for (const line of lines) {
          if (!line || line.startsWith(':')) continue;
          if (line.startsWith('event:')) {
            eventName = line.slice('event:'.length).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice('data:'.length).trim());
          }
        }

        if (dataLines.length === 0) return;
        const rawData = dataLines.join('\n');

        let parsedData: unknown;
        try {
          parsedData = JSON.parse(rawData);
        } catch {
          return;
        }

        if (eventName === 'progress') {
          const prog = parsedData as ExtractProgressPayload;
          if (typeof prog.percent === 'number') {
            setProgressPercent(Math.max(0, Math.min(100, Math.round(prog.percent))));
          }
          if (typeof prog.message === 'string' && prog.message) {
            setStatusMessage(prog.message);
          }
          if (typeof prog.elapsedMs === 'number') {
            setElapsedSeconds(Math.floor(prog.elapsedMs / 1000));
          }
        } else if (eventName === 'result') {
          receivedTerminalEvent = true;
          setProgressPercent(100);
          handleExtractResult(parsedData as ExtractApiResponse);
        } else if (eventName === 'error') {
          receivedTerminalEvent = true;
          const errPayload = parsedData as { error?: string };
          setError(
            errPayload.error || 'Could not extract recipe from that source.',
          );
        }
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;

          buffer += decoder.decode(value, { stream: true });
          let frameBoundary = buffer.indexOf('\n\n');
          while (frameBoundary !== -1) {
            const frame = buffer.slice(0, frameBoundary);
            buffer = buffer.slice(frameBoundary + 2);
            processFrame(frame);
            frameBoundary = buffer.indexOf('\n\n');
          }
        }
        buffer += decoder.decode();
        if (buffer.trim()) {
          processFrame(buffer);
        }
        if (!receivedTerminalEvent) {
          setError(
            'Connection closed before extraction finished. Please try again or upload the video file directly.',
          );
        }
      } finally {
        await reader.cancel().catch(() => undefined);
      }
    },
    [handleExtractResult, router],
  );

  const runExtract = useCallback(
    async (payload: { url?: string; rawText?: string }) => {
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setError(null);
      setFallbackNotice(null);
      setExtractedTranscript(null);
      setExtracting(true);
      setElapsedSeconds(0);
      setProgressPercent(5);

      const isRawText = Boolean(payload.rawText);
      const isVideo = Boolean(payload.url && isVideoLinkUrl(payload.url));
      setStatusMessage(
        isRawText
          ? 'Sending recipe text to local Ollama AI…'
          : isVideo
            ? 'Resolving video metadata & captions…'
            : 'Fetching recipe page…',
      );

      const startedAt = Date.now();
      const elapsedTickId = window.setInterval(() => {
        setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
      }, 1000);

      try {
        const res = await fetch('/api/extract', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        await consumeExtractResponse(res);
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof Error && err.name === 'AbortError')
        ) {
          return;
        }
        setError('Network error while contacting the CleanPlate server.');
      } finally {
        window.clearInterval(elapsedTickId);
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        setExtracting(false);
        setStatusMessage(null);
        setProgressPercent(0);
        setElapsedSeconds(0);
      }
    },
    [consumeExtractResponse],
  );

  const runUploadExtract = useCallback(async () => {
    if (!selectedFile) return;
    if (selectedFile.size > MAX_UPLOAD_BYTES) {
      setError('Selected file exceeds the 100 MB maximum upload size.');
      return;
    }

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setError(null);
    setFallbackNotice(null);
    setExtractedTranscript(null);
    setExtracting(true);
    setElapsedSeconds(0);
    setProgressPercent(8);
    setStatusMessage(`Uploading "${selectedFile.name}" for Whisper transcription…`);

    const startedAt = Date.now();
    const elapsedTickId = window.setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);

    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      if (uploadNotes.trim()) {
        formData.append('notes', uploadNotes.trim());
      }

      const res = await fetch('/api/extract/upload', {
        method: 'POST',
        headers: {
          Accept: 'text/event-stream',
        },
        body: formData,
        signal: controller.signal,
      });
      await consumeExtractResponse(res);
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof Error && err.name === 'AbortError')
      ) {
        return;
      }
      setError('Network error while uploading media to CleanPlate.');
    } finally {
      window.clearInterval(elapsedTickId);
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setExtracting(false);
      setStatusMessage(null);
      setProgressPercent(0);
      setElapsedSeconds(0);
    }
  }, [consumeExtractResponse, selectedFile, uploadNotes]);

  useEffect(() => {
    if (
      !autoExtractTriggeredRef.current &&
      initialQueryUrl &&
      isValidHttpUrl(initialQueryUrl)
    ) {
      autoExtractTriggeredRef.current = true;
      setMode('url');
      setUrl(initialQueryUrl);
      void runExtract({ url: initialQueryUrl });
    }
  }, [initialQueryUrl, runExtract]);

  function handleFilePicked(file: File | null) {
    setError(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setError(
        `File "${file.name}" (${formatFileSize(file.size)}) exceeds the 100 MB limit.`,
      );
      setSelectedFile(null);
      return;
    }
    setSelectedFile(file);
  }

  async function handleCopyTranscript() {
    if (!extractedTranscript) return;
    try {
      await navigator.clipboard.writeText(extractedTranscript);
      setCopiedTranscript(true);
      window.setTimeout(() => setCopiedTranscript(false), 2000);
    } catch {
      setError('Could not copy transcript to clipboard.');
    }
  }

  function handleEditAndReExtractTranscript() {
    if (!extractedTranscript) return;
    const prefill = draft?.title
      ? `${draft.title}\n\n${extractedTranscript}`
      : extractedTranscript;
    setRawText(prefill);
    setDraft(null);
    setExtractorBadge(null);
    setFallbackNotice(
      'Edit the transcript below (for example, add visual-only measurements) and re-extract with local Ollama AI.',
    );
    setMode('text');
  }

  async function handleSaveDraft(payload: RecipeInput) {
    const res = await fetch('/api/recipes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.status === 401) {
      router.push('/login');
      return;
    }
    const data = (await res.json()) as { recipe?: { id: string }; error?: string };
    if (!res.ok || !data.recipe) {
      throw new Error(data.error || 'Failed to save recipe');
    }
    router.push(`/recipes/${data.recipe.id}`);
  }

  const progressBanner =
    extracting && statusMessage ? (
      <div
        role="status"
        aria-live="polite"
        className="p-4 rounded-xl cp-surface-muted border cp-border space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-sm font-semibold cp-ink min-w-0">
            <Loader2 className="w-4 h-4 animate-spin cp-accent-text shrink-0" />
            <span className="truncate">{statusMessage}</span>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <span className="text-xs font-semibold tabular-nums cp-ink-muted">
              {progressPercent}% · {formatElapsed(elapsedSeconds)}
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={handleCancelExtract}
            >
              <X className="w-3.5 h-3.5" />
              Cancel
            </Button>
          </div>
        </div>
        <div
          role="progressbar"
          aria-label="Recipe extraction progress"
          aria-valuenow={progressPercent}
          aria-valuemin={0}
          aria-valuemax={100}
          className="w-full h-2.5 rounded-full overflow-hidden bg-black/10 dark:bg-white/10"
        >
          <div
            className="h-full rounded-full transition-[width] duration-300 ease-out"
            style={{
              width: `${progressPercent}%`,
              backgroundColor: 'var(--cp-accent)',
            }}
          />
        </div>
      </div>
    ) : null;

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-2xl sm:text-3xl font-extrabold cp-ink">
          Import Recipe
        </h1>
        <p className="text-sm sm:text-base cp-ink-muted">
          Paste any recipe blog link, YouTube/TikTok/Instagram video link, upload
          a saved video/audio clip, or paste raw recipe text.
        </p>
      </div>

      {error ? (
        <ErrorBanner message={error} onDismiss={() => setError(null)} />
      ) : null}

      {draft ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-2xl cp-pantry-badge">
            <div className="flex items-center gap-2 font-semibold">
              <Sparkles className="w-5 h-5" />
              <span>{extractorBadge || 'Recipe extracted — review before saving'}</span>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setDraft(null);
                setExtractorBadge(null);
                setExtractedTranscript(null);
              }}
            >
              Start Over
            </Button>
          </div>

          {extractedTranscript ? (
            <details className="group rounded-2xl border cp-border cp-surface overflow-hidden">
              <summary className="flex items-center justify-between gap-3 px-4 py-3.5 cursor-pointer select-none font-semibold text-sm cp-ink hover:opacity-90 list-none">
                <span className="flex items-center gap-2">
                  <FileAudio className="w-4 h-4 cp-accent-text shrink-0" />
                  View extracted audio transcript
                </span>
                <ChevronDown className="w-4 h-4 cp-ink-muted transition-transform group-open:rotate-180 shrink-0" />
              </summary>
              <div className="px-4 pb-4 pt-2 border-t cp-border space-y-3">
                <p className="text-sm cp-ink-muted leading-relaxed whitespace-pre-wrap max-h-56 overflow-y-auto rounded-xl cp-surface-muted p-3">
                  {extractedTranscript}
                </p>
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleCopyTranscript()}
                  >
                    {copiedTranscript ? (
                      <>
                        <Check className="w-4 h-4" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-4 h-4" />
                        Copy Transcript
                      </>
                    )}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={handleEditAndReExtractTranscript}
                  >
                    <Pencil className="w-4 h-4" />
                    Edit &amp; Re-extract
                  </Button>
                </div>
              </div>
            </details>
          ) : null}

          <RecipeForm
            initialValues={draft}
            submitLabel="Save to Cookbook"
            onSubmit={handleSaveDraft}
            onCancel={() => {
              setDraft(null);
              setExtractedTranscript(null);
            }}
          />
        </div>
      ) : (
        <div className="space-y-5">
          {/* Mode Switcher Tabs */}
          <div
            role="tablist"
            aria-label="Import source type"
            className="grid grid-cols-3 gap-1.5 p-1.5 rounded-2xl cp-surface-muted border cp-border"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'url'}
              disabled={extracting}
              onClick={() => setMode('url')}
              className={`min-h-[44px] px-3 py-2 rounded-xl text-sm font-semibold flex items-center justify-center gap-2 transition-colors ${
                mode === 'url'
                  ? 'cp-surface cp-ink shadow-sm'
                  : 'cp-ink-muted hover:cp-ink'
              }`}
            >
              <Link2 className="w-4 h-4 shrink-0" />
              <span className="truncate">URL</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'upload'}
              disabled={extracting}
              onClick={() => setMode('upload')}
              className={`min-h-[44px] px-3 py-2 rounded-xl text-sm font-semibold flex items-center justify-center gap-2 transition-colors ${
                mode === 'upload'
                  ? 'cp-surface cp-ink shadow-sm'
                  : 'cp-ink-muted hover:cp-ink'
              }`}
            >
              <Upload className="w-4 h-4 shrink-0" />
              <span className="truncate">Upload Video / Audio</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'text'}
              disabled={extracting}
              onClick={() => setMode('text')}
              className={`min-h-[44px] px-3 py-2 rounded-xl text-sm font-semibold flex items-center justify-center gap-2 transition-colors ${
                mode === 'text'
                  ? 'cp-surface cp-ink shadow-sm'
                  : 'cp-ink-muted hover:cp-ink'
              }`}
            >
              <FileText className="w-4 h-4 shrink-0" />
              <span className="truncate">Raw Text</span>
            </button>
          </div>

          {mode === 'url' ? (
            <Card className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="importUrl"
                  className="text-base font-bold cp-ink flex items-center gap-2"
                >
                  <Link2 className="w-5 h-5 cp-accent-text" />
                  Web or Video Link
                </label>
                <Button variant="secondary" size="sm" onClick={pasteFromClipboard}>
                  <ClipboardPaste className="w-4 h-4" />
                  Paste
                </Button>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void runExtract({ url });
                }}
                className="flex flex-col sm:flex-row gap-2.5"
              >
                <input
                  id="importUrl"
                  type="url"
                  required
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://example.com/recipe or YouTube / TikTok / Instagram URL"
                  className="flex-1 min-h-[52px] px-4 rounded-xl border cp-border cp-surface cp-ink text-base"
                />
                <Button type="submit" size="lg" disabled={extracting || !url.trim()}>
                  {extracting ? (
                    <>
                      <Loader2 className="w-5 h-5 animate-spin" />
                      Working…
                    </>
                  ) : (
                    'Extract Recipe'
                  )}
                </Button>
              </form>

              {progressBanner}

              <p className="text-xs cp-ink-muted">
                Videos without subtitles are automatically transcribed locally
                using built-in Whisper before structuring with Ollama.
              </p>
            </Card>
          ) : null}

          {mode === 'upload' ? (
            <Card className="space-y-4">
              <div className="space-y-1">
                <h2 className="text-base font-bold cp-ink flex items-center gap-2">
                  <FileAudio className="w-5 h-5 cp-accent-text" />
                  Upload Saved Video or Audio Clip
                </h2>
                <p className="text-sm cp-ink-muted">
                  Upload a downloaded TikTok, Reel, or voice memo (MP4, MOV,
                  WebM, M4A, MP3, WAV — up to 100 MB). CleanPlate transcribes
                  speech locally with Whisper and structures the recipe.
                </p>
              </div>

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                  const dropped = e.dataTransfer.files?.[0] ?? null;
                  handleFilePicked(dropped);
                }}
                onClick={() => fileInputRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                className={`p-6 rounded-2xl border-2 border-dashed transition-colors cursor-pointer text-center space-y-2 ${
                  dragActive
                    ? 'border-[var(--cp-accent)] cp-surface-muted'
                    : 'cp-border cp-surface hover:cp-surface-muted'
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="video/*,audio/*,.mp4,.mov,.webm,.m4a,.mp3,.wav,.ogg"
                  className="hidden"
                  onChange={(e) =>
                    handleFilePicked(e.target.files?.[0] ?? null)
                  }
                />
                <Upload className="w-8 h-8 mx-auto cp-accent-text" />
                <div className="text-sm font-semibold cp-ink">
                  {selectedFile
                    ? selectedFile.name
                    : 'Tap to choose a video/audio file or drag & drop here'}
                </div>
                <div className="text-xs cp-ink-muted">
                  {selectedFile
                    ? `${formatFileSize(selectedFile.size)} · Ready to transcribe`
                    : 'MP4, MOV, WebM, M4A, MP3, WAV · Max 100 MB'}
                </div>
              </div>

              {selectedFile ? (
                <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl cp-surface-muted border cp-border text-sm">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileAudio className="w-4 h-4 cp-accent-text shrink-0" />
                    <span className="font-medium cp-ink truncate">
                      {selectedFile.name}
                    </span>
                    <span className="text-xs font-semibold px-2 py-0.5 rounded-full cp-surface border cp-border cp-ink-muted shrink-0">
                      {formatFileSize(selectedFile.size)}
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={extracting}
                    onClick={() => {
                      setSelectedFile(null);
                      if (fileInputRef.current) fileInputRef.current.value = '';
                    }}
                  >
                    <X className="w-4 h-4" />
                  </Button>
                </div>
              ) : null}

              <div className="space-y-1.5">
                <label
                  htmlFor="uploadNotes"
                  className="text-sm font-semibold cp-ink"
                >
                  Optional Title or Caption Notes
                </label>
                <input
                  id="uploadNotes"
                  type="text"
                  value={uploadNotes}
                  onChange={(e) => setUploadNotes(e.target.value)}
                  placeholder="e.g., Crispy Garlic Chicken — 400°F for 25 mins"
                  className="w-full min-h-[46px] px-3.5 rounded-xl border cp-border cp-surface cp-ink text-sm"
                />
              </div>

              {progressBanner}

              <div className="flex justify-end">
                <Button
                  type="button"
                  size="lg"
                  disabled={extracting || !selectedFile}
                  onClick={() => void runUploadExtract()}
                >
                  {extracting ? (
                    <>
                      <Loader2 className="w-5 h-5 animate-spin" />
                      Transcribing…
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-5 h-5" />
                      Transcribe &amp; Extract
                    </>
                  )}
                </Button>
              </div>
            </Card>
          ) : null}

          {mode === 'text' ? (
            <Card className="space-y-4">
              <div className="space-y-1">
                <h2 className="text-lg font-bold cp-ink">
                  Paste Caption or Raw Recipe Text
                </h2>
                {fallbackNotice ? (
                  <p className="text-sm font-medium cp-accent-text">
                    {fallbackNotice}
                  </p>
                ) : (
                  <p className="text-sm cp-ink-muted">
                    Local Ollama AI will parse ingredients, quantities, and numbered
                    steps automatically.
                  </p>
                )}
              </div>

              <textarea
                rows={8}
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                placeholder="Paste the Instagram/TikTok caption, notes, or full recipe text here..."
                className="w-full p-3.5 rounded-xl border cp-border cp-surface cp-ink text-base leading-relaxed"
              />

              {progressBanner}

              <div className="flex justify-end">
                <Button
                  size="lg"
                  disabled={extracting || rawText.trim().length < 20}
                  onClick={() =>
                    void runExtract({
                      url: url.trim() || undefined,
                      rawText: rawText.trim(),
                    })
                  }
                >
                  {extracting ? (
                    <>
                      <Loader2 className="w-5 h-5 animate-spin" />
                      Extracting…
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-5 h-5" />
                      Extract with Local AI
                    </>
                  )}
                </Button>
              </div>
            </Card>
          ) : null}
        </div>
      )}
    </div>
  );
}

export default function ImportPage() {
  return (
    <Suspense fallback={<LoadingSkeleton rows={3} />}>
      <ImportPageContent />
    </Suspense>
  );
}
