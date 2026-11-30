'use client';

import React, {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  AlertTriangle,
  Bell,
  Check,
  CheckCircle2,
  ChevronDown,
  ClipboardPaste,
  Clock,
  Copy,
  FileAudio,
  FileText,
  Link2,
  Loader2,
  Pencil,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { Button, Card, ErrorBanner, LoadingSkeleton } from '@/components/ui';
import {
  RecipeForm,
  type RecipeFormInitialValues,
} from '@/components/RecipeForm';
import { inferAutoFolderSlugs } from '@/domain/folders';
import { useHouseholdSync } from '@/hooks/useHouseholdSync';
import { usePushNotifications } from '@/hooks/usePushNotifications';
import type { FolderRecord, RecipeInput, SourceType } from '@/domain/types';
import type { ExtractedRecipeDraft } from '@/domain/jsonld';
import type { ExtractionJobSummary } from '@/server/extract/jobRunner';

type ImportMode = 'url' | 'upload' | 'text';

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB
const ACTIVE_POLL_INTERVAL_MS = 3000;

interface ExtractJobDetailResult {
  status: 'ok' | 'needs_manual_text';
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
}

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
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

function formatExtractorBadge(extractor?: ExtractJobDetailResult['extractor']): string {
  switch (extractor) {
    case 'jsonld':
      return 'Extracted cleanly via JSON-LD';
    case 'themealdb':
      return 'Imported cleanly from TheMealDB';
    case 'ytdlp+whisper+ollama':
      return 'Extracted via Whisper Audio Transcription + Local AI';
    case 'upload+whisper+ollama':
      return 'Extracted via Uploaded Media + Whisper + Local AI';
    case 'ytdlp+ollama':
      return 'Extracted via Video Transcript + Local AI';
    default:
      return 'Extracted via Local Ollama AI';
  }
}

function ImportPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialQueryUrl = searchParams.get('url')?.trim() ?? '';
  const initialQueryJobId = searchParams.get('job')?.trim() ?? '';

  const push = usePushNotifications();

  const [mode, setMode] = useState<ImportMode>('url');
  const [url, setUrl] = useState('');
  const [rawText, setRawText] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadNotes, setUploadNotes] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [queueConfirmation, setQueueConfirmation] = useState<string | null>(null);
  const [duplicateRecipe, setDuplicateRecipe] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [jobs, setJobs] = useState<ExtractionJobSummary[]>([]);
  const [folders, setFolders] = useState<FolderRecord[]>([]);
  const [loadingJobId, setLoadingJobId] = useState<string | null>(null);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);

  const [reviewingJobId, setReviewingJobId] = useState<string | null>(null);
  const [draft, setDraft] = useState<RecipeFormInitialValues | null>(null);
  const [extractorBadge, setExtractorBadge] = useState<string | null>(null);
  const [extractedTranscript, setExtractedTranscript] = useState<string | null>(
    null,
  );
  const [copiedTranscript, setCopiedTranscript] = useState(false);

  const autoUrlHandledRef = useRef(false);
  const autoJobHandledRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const confirmTimerRef = useRef<number | null>(null);

  const showConfirmation = useCallback((message: string) => {
    setQueueConfirmation(message);
    if (confirmTimerRef.current) {
      window.clearTimeout(confirmTimerRef.current);
    }
    confirmTimerRef.current = window.setTimeout(() => {
      setQueueConfirmation(null);
      confirmTimerRef.current = null;
    }, 4500);
  }, []);

  useEffect(() => {
    return () => {
      if (confirmTimerRef.current) {
        window.clearTimeout(confirmTimerRef.current);
      }
    };
  }, []);

  const loadFolders = useCallback(async (): Promise<FolderRecord[]> => {
    try {
      const res = await fetch('/api/folders', { cache: 'no-store' });
      if (!res.ok) return [];
      const data = (await res.json()) as { folders?: FolderRecord[] };
      if (Array.isArray(data.folders)) {
        setFolders(data.folders);
        return data.folders;
      }
    } catch {
      // ignore transient network errors
    }
    return [];
  }, []);

  const refreshJobs = useCallback(async () => {
    try {
      const res = await fetch('/api/extract/jobs', { cache: 'no-store' });
      if (res.status === 401) {
        router.push('/login');
        return;
      }
      if (!res.ok) return;
      const data = (await res.json()) as { jobs?: ExtractionJobSummary[] };
      if (Array.isArray(data.jobs)) {
        setJobs(data.jobs);
      }
    } catch {
      // ignore transient network errors
    }
  }, [router]);

  const openJobForReview = useCallback(
    async (jobId: string) => {
      setLoadingJobId(jobId);
      setError(null);
      try {
        const [res, availableFolders] = await Promise.all([
          fetch(`/api/extract/jobs/${jobId}`, { cache: 'no-store' }),
          folders.length > 0 ? Promise.resolve(folders) : loadFolders(),
        ]);
        if (res.status === 401) {
          router.push('/login');
          return;
        }
        const data = (await res.json()) as {
          job?: ExtractionJobSummary;
          result?: ExtractJobDetailResult | null;
          error?: string;
        };
        if (!res.ok || !data.job) {
          setError(data.error || 'Could not load extracted recipe details.');
          return;
        }

        if (data.result?.status === 'ok' && data.result.recipe) {
          const rec = data.result.recipe;
          const inferredSlugs = inferAutoFolderSlugs({
            title: rec.title,
            tags: rec.tags,
            mealCategory: rec.mealCategory,
            ingredients: rec.ingredients,
          });
          const slugToId = new Map(availableFolders.map((f) => [f.slug, f.id]));
          const defaultFolderIds = inferredSlugs
            .map((slug) => slugToId.get(slug))
            .filter((fid): fid is string => Boolean(fid));

          setReviewingJobId(data.job.id);
          setDraft({
            title: rec.title,
            sourceUrl: data.result.sourceUrl || '',
            sourceType: toPersistedSourceType(data.result.sourceType),
            imagePath: null,
            remoteImageUrl: rec.remoteImageUrl,
            servings: rec.servings,
            prepMinutes: rec.prepMinutes,
            cookMinutes: rec.cookMinutes,
            ingredients: rec.ingredients,
            steps: rec.steps,
            tags: rec.tags,
            folderIds: defaultFolderIds,
            isFavorite: false,
            notes: rec.notes || '',
          });
          setExtractedTranscript(data.result.extractedTranscript?.trim() || null);
          setExtractorBadge(formatExtractorBadge(data.result.extractor));
          window.scrollTo({ top: 0, behavior: 'smooth' });
          return;
        }

        if (data.result?.status === 'needs_manual_text') {
          if (data.result.sourceUrl) {
            setUrl(data.result.sourceUrl);
          }
          setFallbackNotice(
            data.result.message ||
              'Automatic reading was blocked. Paste the video caption or recipe text below.',
          );
          setMode('text');
          window.scrollTo({ top: 0, behavior: 'smooth' });
          return;
        }

        if (data.job.status === 'failed' && data.job.error) {
          setError(data.job.error);
        }
      } catch {
        setError('Network error while loading recipe review.');
      } finally {
        setLoadingJobId(null);
      }
    },
    [folders, loadFolders, router],
  );

  const enqueueUrlOrText = useCallback(
    async (payload: { url?: string; rawText?: string }) => {
      setSubmitting(true);
      setError(null);
      setFallbackNotice(null);
      setDuplicateRecipe(null);

      try {
        const res = await fetch('/api/extract/jobs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (res.status === 401) {
          router.push('/login');
          return;
        }
        const data = (await res.json()) as {
          job?: ExtractionJobSummary;
          duplicateRecipe?: { id: string; title: string } | null;
          error?: string;
        };
        if (!res.ok) {
          setError(data.error || 'Could not queue recipe extraction.');
          return;
        }

        if (data.duplicateRecipe) {
          setDuplicateRecipe(data.duplicateRecipe);
        }

        if (payload.rawText) {
          setRawText('');
        }
        if (payload.url) {
          setUrl('');
        }
        showConfirmation(
          'Added to import queue — feel free to paste more links, switch tabs, or lock your phone.',
        );
        await refreshJobs();
      } catch {
        setError('Network error while contacting the CleanPlate server.');
      } finally {
        setSubmitting(false);
      }
    },
    [refreshJobs, router, showConfirmation],
  );

  const enqueueUpload = useCallback(async () => {
    if (!selectedFile) return;
    if (selectedFile.size > MAX_UPLOAD_BYTES) {
      setError('Selected file exceeds the 100 MB maximum upload size.');
      return;
    }

    setSubmitting(true);
    setError(null);
    setFallbackNotice(null);

    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      formData.append('mode', 'queue');
      if (uploadNotes.trim()) {
        formData.append('notes', uploadNotes.trim());
      }

      const res = await fetch('/api/extract/upload?mode=queue', {
        method: 'POST',
        body: formData,
      });
      if (res.status === 401) {
        router.push('/login');
        return;
      }
      const data = (await res.json()) as {
        job?: ExtractionJobSummary;
        error?: string;
      };
      if (!res.ok) {
        setError(data.error || 'Could not queue uploaded media.');
        return;
      }

      setSelectedFile(null);
      setUploadNotes('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      showConfirmation(
        'Media uploaded and queued for background Whisper transcription.',
      );
      await refreshJobs();
    } catch {
      setError('Network error while uploading media to CleanPlate.');
    } finally {
      setSubmitting(false);
    }
  }, [refreshJobs, router, selectedFile, showConfirmation, uploadNotes]);

  const handleCancelOrDismiss = useCallback(
    async (jobId: string) => {
      setBusyJobId(jobId);
      setError(null);
      try {
        const res = await fetch(`/api/extract/jobs/${jobId}`, {
          method: 'DELETE',
        });
        if (res.status === 401) {
          router.push('/login');
          return;
        }
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          setError(data.error || 'Could not update import job.');
          return;
        }
        await refreshJobs();
      } catch {
        setError('Network error while updating import queue.');
      } finally {
        setBusyJobId(null);
      }
    },
    [refreshJobs, router],
  );

  const handleRetryJob = useCallback(
    async (jobId: string) => {
      setBusyJobId(jobId);
      setError(null);
      try {
        const res = await fetch(`/api/extract/jobs/${jobId}/retry`, {
          method: 'POST',
        });
        if (res.status === 401) {
          router.push('/login');
          return;
        }
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) {
          setError(data.error || 'Could not retry extraction job.');
          return;
        }
        showConfirmation('Re-queued for extraction.');
        await refreshJobs();
      } catch {
        setError('Network error while retrying job.');
      } finally {
        setBusyJobId(null);
      }
    },
    [refreshJobs, router, showConfirmation],
  );

  // Household SSE live sync
  useHouseholdSync(['extract_job_updated'], () => {
    void refreshJobs();
  });

  // Initial load + visibilitychange sync (when waking phone)
  useEffect(() => {
    const initTimer = window.setTimeout(() => {
      void refreshJobs();
      void loadFolders();
    }, 0);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refreshJobs();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearTimeout(initTimer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [loadFolders, refreshJobs]);

  const importJobs = useMemo(
    () => jobs.filter((j) => j.sourceType !== 'gluten_free'),
    [jobs],
  );

  const runningJobs = useMemo(
    () => importJobs.filter((j) => j.status === 'running'),
    [importJobs],
  );
  const queuedJobs = useMemo(
    () => importJobs.filter((j) => j.status === 'queued'),
    [importJobs],
  );
  const readyJobs = useMemo(
    () => importJobs.filter((j) => j.status === 'completed'),
    [importJobs],
  );
  const attentionJobs = useMemo(
    () =>
      importJobs.filter(
        (j) =>
          j.status === 'needs_manual_text' ||
          j.status === 'failed' ||
          j.status === 'cancelled',
      ),
    [importJobs],
  );

  const hasActiveJobs = runningJobs.length > 0 || queuedJobs.length > 0;

  // Lightweight 3s polling ONLY while jobs are active and tab is visible
  useEffect(() => {
    if (!hasActiveJobs) return;
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshJobs();
      }
    }, ACTIVE_POLL_INTERVAL_MS);
    return () => window.clearInterval(intervalId);
  }, [hasActiveJobs, refreshJobs]);

  // Deep-link support: ?job=<id> (e.g. from tapping a Web Push notification)
  useEffect(() => {
    if (
      initialQueryJobId &&
      autoJobHandledRef.current !== initialQueryJobId
    ) {
      autoJobHandledRef.current = initialQueryJobId;
      const timer = window.setTimeout(() => {
        void openJobForReview(initialQueryJobId);
      }, 0);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [initialQueryJobId, openJobForReview]);

  // Auto-enqueue support: ?url=<url> (e.g. from Discover page)
  useEffect(() => {
    if (
      !autoUrlHandledRef.current &&
      initialQueryUrl &&
      isValidHttpUrl(initialQueryUrl)
    ) {
      autoUrlHandledRef.current = true;
      const timer = window.setTimeout(() => {
        void enqueueUrlOrText({ url: initialQueryUrl });
      }, 0);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [enqueueUrlOrText, initialQueryUrl]);

  async function pasteFromClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        if (
          text.trim().startsWith('http://') ||
          text.trim().startsWith('https://')
        ) {
          setUrl(text.trim());
          setMode('url');
        } else {
          setRawText(text);
          setMode('text');
        }
      }
    } catch {
      setError(
        'Clipboard access was blocked by the browser. Paste manually into the box.',
      );
    }
  }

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
    setReviewingJobId(null);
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
    const data = (await res.json()) as {
      recipe?: { id: string };
      error?: string;
    };
    if (!res.ok || !data.recipe) {
      throw new Error(data.error || 'Failed to save recipe');
    }

    if (reviewingJobId) {
      await fetch(`/api/extract/jobs/${reviewingJobId}`, {
        method: 'DELETE',
      }).catch(() => undefined);
    }

    router.push(`/recipes/${data.recipe.id}`);
  }

  function handlePasteFallbackFromJob(job: ExtractionJobSummary) {
    if (job.sourceUrl) {
      setUrl(job.sourceUrl);
    }
    setFallbackNotice(
      job.error ||
        job.message ||
        'Automatic reading was blocked. Paste the caption or recipe text below.',
    );
    setMode('text');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-2xl sm:text-3xl font-extrabold cp-ink">
          Import Recipe
        </h1>
        <p className="text-sm sm:text-base cp-ink-muted">
          Queue recipe blogs, YouTube/TikTok/Instagram videos, saved clips, or
          raw text. Extraction runs in the background even if you switch tabs or
          lock your phone.
        </p>
      </div>

      {error ? (
        <ErrorBanner message={error} onDismiss={() => setError(null)} />
      ) : null}

      {queueConfirmation ? (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center justify-between gap-3 px-4 py-3 rounded-2xl cp-pantry-badge text-sm font-semibold"
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{queueConfirmation}</span>
          </span>
          <button
            type="button"
            aria-label="Dismiss confirmation"
            onClick={() => setQueueConfirmation(null)}
            className="p-1 rounded-lg hover:opacity-80 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      ) : null}

      {duplicateRecipe ? (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-2xl cp-surface-muted border cp-border text-sm"
        >
          <span className="flex items-start gap-2 cp-ink">
            <AlertTriangle className="w-4 h-4 cp-accent-text shrink-0 mt-0.5" />
            <span>
              This link is already in your cookbook as{' '}
              <strong className="font-bold">{duplicateRecipe.title}</strong>.
              Your new extraction was still queued in case you want to update or
              re-import it.
            </span>
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <Link
              href={`/recipes/${duplicateRecipe.id}`}
              className="inline-flex items-center justify-center min-h-[36px] px-3 rounded-xl text-xs font-bold cp-accent-bg whitespace-nowrap"
            >
              View Saved Recipe
            </Link>
            <button
              type="button"
              aria-label="Dismiss duplicate notice"
              onClick={() => setDuplicateRecipe(null)}
              className="p-1.5 rounded-lg hover:bg-black/10 cp-ink-muted cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      ) : null}

      {draft ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-2xl cp-pantry-badge">
            <div className="flex items-center gap-2 font-semibold">
              <Sparkles className="w-5 h-5" />
              <span>
                {extractorBadge || 'Recipe extracted — review before saving'}
              </span>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setDraft(null);
                setReviewingJobId(null);
                setExtractorBadge(null);
                setExtractedTranscript(null);
                if (initialQueryJobId) {
                  router.replace('/import');
                }
              }}
            >
              Back to Queue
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
              setReviewingJobId(null);
              setExtractedTranscript(null);
              if (initialQueryJobId) {
                router.replace('/import');
              }
            }}
          />
        </div>
      ) : (
        <div className="space-y-6">
          {/* Compact Push Notification Prompt */}
          {push.needsIosHomeScreen ? (
            <div className="flex items-start gap-3 p-3.5 rounded-2xl cp-surface border cp-border text-sm">
              <Bell className="w-4 h-4 mt-0.5 cp-accent-text shrink-0" />
              <p className="cp-ink-muted">
                <strong className="cp-ink">Get lock-screen alerts on iOS:</strong>{' '}
                Tap <strong>Share → Add to Home Screen</strong>, then open
                CleanPlate from your Home Screen to enable push notifications.
              </p>
            </div>
          ) : push.supported &&
            push.permission === 'default' &&
            !push.subscribed ? (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-2xl cp-surface border cp-border">
              <div className="flex items-start gap-3 text-sm">
                <Bell className="w-4 h-4 mt-0.5 cp-accent-text shrink-0" />
                <div>
                  <p className="font-semibold cp-ink">
                    Notify me when queued recipes finish
                  </p>
                  <p className="text-xs cp-ink-muted">
                    Lock your phone while long videos transcribe — CleanPlate
                    will ping you when ready to review.
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={push.busy}
                onClick={() => void push.enablePush()}
              >
                <Bell className="w-4 h-4" />
                {push.busy ? 'Enabling…' : 'Enable Notifications'}
              </Button>
            </div>
          ) : null}

          {/* Mode Switcher Tabs */}
          <div className="space-y-5">
            <div
              role="tablist"
              aria-label="Import source type"
              className="grid grid-cols-3 gap-1.5 p-1.5 rounded-2xl cp-surface-muted border cp-border"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'url'}
                disabled={submitting}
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
                disabled={submitting}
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
                disabled={submitting}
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
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={pasteFromClipboard}
                  >
                    <ClipboardPaste className="w-4 h-4" />
                    Paste
                  </Button>
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!url.trim()) return;
                    void enqueueUrlOrText({ url: url.trim() });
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
                  <Button
                    type="submit"
                    size="lg"
                    disabled={submitting || !url.trim()}
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="w-5 h-5 animate-spin" />
                        Queuing…
                      </>
                    ) : (
                      'Extract Recipe'
                    )}
                  </Button>
                </form>

                <p className="text-xs cp-ink-muted">
                  Videos without subtitles are automatically transcribed locally
                  using built-in Whisper before structuring with Ollama. Queue
                  multiple links back-to-back!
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
                    speech locally in the background.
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
                      ? `${formatFileSize(selectedFile.size)} · Ready to queue`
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
                      disabled={submitting}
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

                <div className="flex justify-end">
                  <Button
                    type="button"
                    size="lg"
                    disabled={submitting || !selectedFile}
                    onClick={() => void enqueueUpload()}
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="w-5 h-5 animate-spin" />
                        Uploading…
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-5 h-5" />
                        Queue Transcription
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
                      Local Ollama AI will parse ingredients, quantities, and
                      numbered steps in the background.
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
                    disabled={submitting || rawText.trim().length < 20}
                    onClick={() =>
                      void enqueueUrlOrText({
                        url: url.trim() || undefined,
                        rawText: rawText.trim(),
                      })
                    }
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="w-5 h-5 animate-spin" />
                        Queuing…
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

          {/* Visible Import Queue Section */}
          {jobs.length > 0 ? (
            <section aria-label="Import Queue" className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-lg font-extrabold cp-ink">Import Queue</h2>
                <span className="text-xs font-semibold cp-ink-muted">
                  {jobs.length} item{jobs.length === 1 ? '' : 's'}
                </span>
              </div>

              {/* 1. Running Now */}
              {runningJobs.length > 0 ? (
                <div className="space-y-2.5">
                  <h3 className="text-xs font-bold uppercase tracking-wider cp-ink-muted">
                    Running Now
                  </h3>
                  {runningJobs.map((job) => (
                    <Card
                      key={job.id}
                      className="space-y-3 border-[var(--cp-accent)]"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="w-2.5 h-2.5 rounded-full bg-[var(--cp-accent)] animate-pulse shrink-0" />
                            <p className="text-sm font-bold cp-ink truncate">
                              {job.sourceLabel}
                            </p>
                          </div>
                          <p className="text-xs cp-ink-muted flex flex-wrap items-center gap-2">
                            <span>{job.message}</span>
                            {job.tokensGenerated > 0 ? (
                              <span className="px-2 py-0.5 rounded-full cp-surface-muted border cp-border font-semibold tabular-nums">
                                {job.tokensGenerated} tokens
                              </span>
                            ) : null}
                          </p>
                        </div>
                        <div className="flex items-center gap-2.5 shrink-0">
                          <span className="text-xs font-bold tabular-nums cp-ink">
                            {job.percent}%
                          </span>
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={busyJobId === job.id}
                            onClick={() => void handleCancelOrDismiss(job.id)}
                          >
                            <X className="w-3.5 h-3.5" />
                            Cancel
                          </Button>
                        </div>
                      </div>
                      <div
                        role="progressbar"
                        aria-label={`Progress for ${job.sourceLabel}`}
                        aria-valuenow={job.percent}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        className="w-full h-2.5 rounded-full overflow-hidden bg-black/10 dark:bg-white/10"
                      >
                        <div
                          className="h-full rounded-full transition-[width] duration-300 ease-out"
                          style={{
                            width: `${Math.max(4, Math.min(100, job.percent))}%`,
                            backgroundColor: 'var(--cp-accent)',
                          }}
                        />
                      </div>
                    </Card>
                  ))}
                </div>
              ) : null}

              {/* 2. Up Next (Queued) */}
              {queuedJobs.length > 0 ? (
                <div className="space-y-2.5">
                  <h3 className="text-xs font-bold uppercase tracking-wider cp-ink-muted">
                    Up Next ({queuedJobs.length})
                  </h3>
                  <Card className="divide-y cp-border !p-0 overflow-hidden">
                    {queuedJobs.map((job, idx) => (
                      <div
                        key={job.id}
                        className="flex items-center justify-between gap-3 px-4 py-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="px-2 py-0.5 rounded-lg cp-surface-muted border cp-border text-xs font-bold tabular-nums cp-ink shrink-0">
                            #{job.queuePosition ?? idx + 1}
                          </span>
                          <div className="min-w-0">
                            <p className="text-sm font-semibold cp-ink truncate">
                              {job.sourceLabel}
                            </p>
                            <p className="text-xs cp-ink-muted flex items-center gap-1">
                              <Clock className="w-3 h-3 shrink-0" />
                              Waiting in queue…
                            </p>
                          </div>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={busyJobId === job.id}
                          onClick={() => void handleCancelOrDismiss(job.id)}
                        >
                          <Trash2 className="w-4 h-4" />
                          <span className="hidden sm:inline">Remove</span>
                        </Button>
                      </div>
                    ))}
                  </Card>
                </div>
              ) : null}

              {/* 3. Ready to Review */}
              {readyJobs.length > 0 ? (
                <div className="space-y-2.5">
                  <h3 className="text-xs font-bold uppercase tracking-wider cp-ink-muted">
                    Ready to Review ({readyJobs.length})
                  </h3>
                  <div className="space-y-2.5">
                    {readyJobs.map((job) => (
                      <Card
                        key={job.id}
                        className="flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2">
                            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                            <p className="text-base font-bold cp-ink truncate">
                              {job.recipeTitle || job.sourceLabel}
                            </p>
                          </div>
                          <p className="text-xs cp-ink-muted">
                            {job.ingredientCount !== undefined &&
                            job.stepCount !== undefined
                              ? `${job.ingredientCount} ingredients · ${job.stepCount} steps`
                              : job.sourceLabel}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <Button
                            type="button"
                            size="sm"
                            disabled={loadingJobId === job.id}
                            onClick={() => void openJobForReview(job.id)}
                          >
                            {loadingJobId === job.id ? (
                              <>
                                <Loader2 className="w-4 h-4 animate-spin" />
                                Opening…
                              </>
                            ) : (
                              <>
                                <Sparkles className="w-4 h-4" />
                                Review &amp; Save
                              </>
                            )}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={busyJobId === job.id}
                            onClick={() => void handleCancelOrDismiss(job.id)}
                          >
                            Dismiss
                          </Button>
                        </div>
                      </Card>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* 4. Needs Attention */}
              {attentionJobs.length > 0 ? (
                <div className="space-y-2.5">
                  <h3 className="text-xs font-bold uppercase tracking-wider cp-ink-muted">
                    Needs Attention ({attentionJobs.length})
                  </h3>
                  <div className="space-y-2.5">
                    {attentionJobs.map((job) => (
                      <Card
                        key={job.id}
                        className="flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2">
                            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                            <p className="text-sm font-bold cp-ink truncate">
                              {job.sourceLabel}
                            </p>
                          </div>
                          <p className="text-xs cp-ink-muted">
                            {job.error || job.message}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {job.status === 'needs_manual_text' ? (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => handlePasteFallbackFromJob(job)}
                            >
                              <FileText className="w-4 h-4" />
                              Paste Recipe Text
                            </Button>
                          ) : job.sourceType !== 'upload' ? (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={busyJobId === job.id}
                              onClick={() => void handleRetryJob(job.id)}
                            >
                              <RotateCcw className="w-4 h-4" />
                              Retry
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={busyJobId === job.id}
                            onClick={() => void handleCancelOrDismiss(job.id)}
                          >
                            Dismiss
                          </Button>
                        </div>
                      </Card>
                    ))}
                  </div>
                </div>
              ) : null}
            </section>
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
