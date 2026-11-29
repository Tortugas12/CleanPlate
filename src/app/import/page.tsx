'use client';

import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  ClipboardPaste,
  FileText,
  Link2,
  Loader2,
  Sparkles,
  X,
} from 'lucide-react';
import { Button, Card, ErrorBanner, LoadingSkeleton } from '@/components/ui';
import {
  RecipeForm,
  type RecipeFormInitialValues,
} from '@/components/RecipeForm';
import type { RecipeInput, SourceType } from '@/domain/types';
import type { ExtractedRecipeDraft } from '@/domain/jsonld';

interface ExtractApiResponse {
  status?: 'ok' | 'needs_manual_text';
  extractor?: 'jsonld' | 'ollama' | 'ytdlp+ollama' | 'themealdb';
  sourceType?: SourceType;
  sourceUrl?: string | null;
  recipe?: ExtractedRecipeDraft;
  message?: string;
  error?: string;
}

interface ExtractProgressPayload {
  stage: 'fetch' | 'parse' | 'ai_load' | 'ai_generate' | 'validate';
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

function ImportPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialQueryUrl = searchParams.get('url')?.trim() ?? '';

  const [url, setUrl] = useState(
    isValidHttpUrl(initialQueryUrl) ? initialQueryUrl : '',
  );
  const [rawText, setRawText] = useState('');
  const [showRawDrawer, setShowRawDrawer] = useState(false);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [progressPercent, setProgressPercent] = useState(0);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<RecipeFormInitialValues | null>(null);
  const [extractorBadge, setExtractorBadge] = useState<string | null>(null);
  const autoExtractTriggeredRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);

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
        } else {
          setRawText(text);
          setShowRawDrawer(true);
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
      setShowRawDrawer(true);
      return;
    }

    if (data.status === 'ok' && data.recipe) {
      setDraft({
        title: data.recipe.title,
        sourceUrl: data.sourceUrl || '',
        sourceType: data.sourceType || 'web',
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
      setExtractorBadge(
        data.extractor === 'jsonld'
          ? 'Extracted cleanly via JSON-LD'
          : data.extractor === 'themealdb'
            ? 'Imported cleanly from TheMealDB'
            : data.extractor === 'ytdlp+ollama'
              ? 'Extracted via Video Transcript + Local AI'
              : 'Extracted via Local Ollama AI',
      );
    }
  }, []);

  const runExtract = useCallback(
    async (payload: { url?: string; rawText?: string }) => {
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setError(null);
      setFallbackNotice(null);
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
            setProgressPercent(100);
            handleExtractResult(parsedData as ExtractApiResponse);
          } else if (eventName === 'error') {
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
        } finally {
          await reader.cancel().catch(() => undefined);
        }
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
    [handleExtractResult, router],
  );

  useEffect(() => {
    if (
      !autoExtractTriggeredRef.current &&
      initialQueryUrl &&
      isValidHttpUrl(initialQueryUrl)
    ) {
      autoExtractTriggeredRef.current = true;
      setUrl(initialQueryUrl);
      void runExtract({ url: initialQueryUrl });
    }
  }, [initialQueryUrl, runExtract]);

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

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-2xl sm:text-3xl font-extrabold cp-ink">
          Import Recipe
        </h1>
        <p className="text-sm sm:text-base cp-ink-muted">
          Paste any recipe blog link, YouTube/TikTok/Instagram video link, or raw
          recipe text. CleanPlate strips all fluff locally.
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
              }}
            >
              Start Over
            </Button>
          </div>

          <RecipeForm
            initialValues={draft}
            submitLabel="Save to Cookbook"
            onSubmit={handleSaveDraft}
            onCancel={() => setDraft(null)}
          />
        </div>
      ) : (
        <div className="space-y-5">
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

            {extracting && statusMessage ? (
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
            ) : null}

            <div className="pt-2 border-t cp-border flex items-center justify-between">
              <span className="text-sm cp-ink-muted">
                Have a video caption or copied text instead?
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setShowRawDrawer((v) => !v)}
              >
                <FileText className="w-4 h-4" />
                {showRawDrawer ? 'Hide Paste Box' : 'Paste Recipe Text'}
              </Button>
            </div>
          </Card>

          {showRawDrawer ? (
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
