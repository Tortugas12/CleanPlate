'use client';

import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  ClipboardPaste,
  FileText,
  Link2,
  Loader2,
  Sparkles,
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
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<RecipeFormInitialValues | null>(null);
  const [extractorBadge, setExtractorBadge] = useState<string | null>(null);
  const autoExtractTriggeredRef = useRef(false);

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

  const runExtract = useCallback(
    async (payload: { url?: string; rawText?: string }) => {
      setError(null);
      setFallbackNotice(null);
      setExtracting(true);
      setElapsedSeconds(0);

      const isRawText = Boolean(payload.rawText);
      const isVideo = Boolean(payload.url && isVideoLinkUrl(payload.url));
      setStatusMessage(
        isRawText
          ? 'Structuring recipe with local Ollama…'
          : isVideo
            ? 'Fetching video captions & details…'
            : 'Fetching recipe page…',
      );

      const startedAt = Date.now();
      const timerId = window.setInterval(() => {
        const secs = Math.floor((Date.now() - startedAt) / 1000);
        setElapsedSeconds(secs);
        if (!isRawText && secs >= (isVideo ? 5 : 3)) {
          setStatusMessage('Structuring recipe with local Ollama…');
        }
      }, 1000);

      try {
        const res = await fetch('/api/extract', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });

        if (res.status === 401) {
          router.push('/login');
          return;
        }

        const data = (await res.json()) as ExtractApiResponse;
        if (!res.ok) {
          setError(data.error || 'Could not extract recipe from that source.');
          return;
        }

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
      } catch {
        setError('Network error while contacting the CleanPlate server.');
      } finally {
        window.clearInterval(timerId);
        setExtracting(false);
        setStatusMessage(null);
        setElapsedSeconds(0);
      }
    },
    [router],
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
                className="p-3.5 rounded-xl cp-surface-muted flex items-center justify-between gap-3 text-sm font-medium cp-ink"
              >
                <div className="flex items-center gap-3">
                  <Loader2 className="w-4 h-4 animate-spin cp-accent-text shrink-0" />
                  <span>{statusMessage}</span>
                </div>
                <span className="text-xs font-semibold tabular-nums cp-ink-muted shrink-0">
                  {elapsedSeconds}s
                </span>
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
