'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Folder,
  FolderPlus,
  Loader2,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  WheatOff,
} from 'lucide-react';
import {
  convertRecipeToGlutenFree,
  type GlutenFreeChange,
} from '@/domain/glutenFree';
import {
  AISLE_CATEGORIES,
  type FolderRecord,
  type Ingredient,
  type RecipeInput,
  type RecipeStep,
  type SourceType,
} from '@/domain/types';
import { Button, Card, ErrorBanner } from '@/components/ui';
import { useHouseholdSync } from '@/hooks/useHouseholdSync';
import type { ExtractionJobSummary } from '@/server/extract/jobRunner';

export interface RecipeFormInitialValues {
  title: string;
  sourceUrl: string;
  sourceType: SourceType;
  imagePath: string | null;
  remoteImageUrl: string | null;
  servings: number;
  prepMinutes: number | null;
  cookMinutes: number | null;
  ingredients: Ingredient[];
  steps: RecipeStep[];
  tags: string[];
  folderIds?: string[];
  isFavorite: boolean;
  notes: string;
}

interface RecipeFormProps {
  recipeId?: string;
  initialValues?: Partial<RecipeFormInitialValues>;
  defaultFolderIds?: string[];
  submitLabel?: string;
  onSubmit: (payload: RecipeInput) => Promise<void>;
  onCancel?: () => void;
}

interface GlutenFreeSnapshot {
  ingredients: Ingredient[];
  steps: RecipeStep[];
  prepMinutes: string;
  cookMinutes: string;
  tagsText: string;
  notes: string;
}

interface GlutenFreeSummaryState {
  changes: GlutenFreeChange[];
  adjustments: string[];
  alreadyGlutenFree: boolean;
  aiRefined: boolean;
}

interface GfProgressState {
  percent: number;
  stage: string;
  tokensGenerated: number;
  model: string | null;
  message: string;
}

interface GfJobDetailResponse {
  job?: ExtractionJobSummary;
  result?: {
    status?: string;
    sourceType?: string;
    steps?: string[];
    ingredients?: Array<{
      id?: string;
      quantity: number | null;
      unit: string | null;
      name: string;
      notes: string | null;
      aisle?: string;
    }>;
    prepMinutes?: number | null;
    cookMinutes?: number | null;
    adjustments?: string[];
    notes?: string | null;
  } | null;
}

function makeEmptyIngredient(): Ingredient {
  return {
    id: `ing-${Math.random().toString(36).slice(2, 9)}`,
    quantity: null,
    unit: null,
    name: '',
    notes: null,
    aisle: 'Other',
  };
}

function makeEmptyStep(order: number): RecipeStep {
  return {
    id: `step-${Math.random().toString(36).slice(2, 9)}`,
    order,
    text: '',
  };
}

export function RecipeForm({
  recipeId,
  initialValues,
  defaultFolderIds,
  submitLabel = 'Save Recipe',
  onSubmit,
  onCancel,
}: RecipeFormProps) {
  const [title, setTitle] = useState(initialValues?.title || '');
  const [sourceUrl, setSourceUrl] = useState(initialValues?.sourceUrl || '');
  const [sourceType] = useState<SourceType>(initialValues?.sourceType || 'manual');
  const [imagePath] = useState<string | null>(initialValues?.imagePath ?? null);
  const [remoteImageUrl] = useState<string | null>(
    initialValues?.remoteImageUrl ?? null,
  );
  const [servings, setServings] = useState(String(initialValues?.servings ?? 4));
  const [prepMinutes, setPrepMinutes] = useState(
    initialValues?.prepMinutes !== null && initialValues?.prepMinutes !== undefined
      ? String(initialValues.prepMinutes)
      : '',
  );
  const [cookMinutes, setCookMinutes] = useState(
    initialValues?.cookMinutes !== null && initialValues?.cookMinutes !== undefined
      ? String(initialValues.cookMinutes)
      : '',
  );
  const [tagsText, setTagsText] = useState((initialValues?.tags || []).join(', '));
  const [notes, setNotes] = useState(initialValues?.notes || '');
  const [ingredients, setIngredients] = useState<Ingredient[]>(
    initialValues?.ingredients && initialValues.ingredients.length > 0
      ? initialValues.ingredients
      : [makeEmptyIngredient()],
  );
  const [steps, setSteps] = useState<RecipeStep[]>(
    initialValues?.steps && initialValues.steps.length > 0
      ? initialValues.steps
      : [makeEmptyStep(1)],
  );

  // Folders state
  const [folders, setFolders] = useState<FolderRecord[]>([]);
  const [selectedFolderIds, setSelectedFolderIds] = useState<string[]>(
    initialValues?.folderIds ?? defaultFolderIds ?? [],
  );
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [folderError, setFolderError] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [gfSnapshot, setGfSnapshot] = useState<GlutenFreeSnapshot | null>(null);
  const [gfSummary, setGfSummary] = useState<GlutenFreeSummaryState | null>(null);
  const [gfRefining, setGfRefining] = useState(false);
  const [gfJobId, setGfJobId] = useState<string | null>(null);
  const [gfProgress, setGfProgress] = useState<GfProgressState>({
    percent: 5,
    stage: 'queued',
    tokensGenerated: 0,
    model: null,
    message: 'Queueing gluten-free AI refinement…',
  });
  const [gfAiNotice, setGfAiNotice] = useState<string | null>(null);

  const gfStorageKey = recipeId ? `cp:gfJob:${recipeId}` : 'cp:gfJob:draft';

  const loadFolders = useCallback(async () => {
    try {
      const res = await fetch('/api/folders', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { folders?: FolderRecord[] };
      if (Array.isArray(data.folders)) {
        setFolders(data.folders);
      }
    } catch {
      // ignore offline folder load errors
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadFolders();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadFolders]);

  useHouseholdSync(['folders'], () => {
    void loadFolders();
  });

  // Restore any active GF refinement job from sessionStorage or URL ?gfJob=
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const urlParams = new URLSearchParams(window.location.search);
    const fromUrl = urlParams.get('gfJob')?.trim();
    const fromStorage = window.sessionStorage.getItem(gfStorageKey)?.trim();
    const restored = fromUrl || fromStorage || null;
    if (restored) {
      const timer = window.setTimeout(() => {
        setGfJobId(restored);
        setGfRefining(true);
      }, 0);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [gfStorageKey]);

  const checkGfJobStatus = useCallback(
    async (jobId: string) => {
      try {
        const res = await fetch(`/api/extract/jobs/${jobId}`, {
          cache: 'no-store',
        });
        if (res.status === 404) {
          window.sessionStorage.removeItem(gfStorageKey);
          setGfJobId(null);
          setGfRefining(false);
          return;
        }
        if (!res.ok) return;
        const data = (await res.json()) as GfJobDetailResponse;
        const job = data.job;
        if (!job) return;

        if (job.status === 'queued' || job.status === 'running') {
          setGfProgress({
            percent: Math.max(5, Math.min(99, job.percent || 5)),
            stage: job.stage || job.status,
            tokensGenerated: job.tokensGenerated ?? 0,
            model: job.model ?? null,
            message: job.message || 'Refining gluten-free ratios, times & steps…',
          });
          return;
        }

        window.sessionStorage.removeItem(gfStorageKey);
        setGfJobId(null);
        setGfRefining(false);

        if (
          job.status === 'completed' &&
          data.result?.steps &&
          data.result.steps.length > 0
        ) {
          const refinedSteps = data.result.steps;
          setSteps((prev) =>
            refinedSteps.map((text, idx) => ({
              id: prev[idx]?.id || `step-${idx + 1}`,
              order: idx + 1,
              text,
            })),
          );

          if (
            Array.isArray(data.result.ingredients) &&
            data.result.ingredients.length > 0
          ) {
            const refinedIngredients = data.result.ingredients;
            setIngredients((prev) =>
              refinedIngredients.map((item, idx) => ({
                id: item.id || prev[idx]?.id || `ing-${idx + 1}`,
                quantity: item.quantity,
                unit: item.unit,
                name: item.name,
                notes: item.notes,
                aisle: item.aisle || prev[idx]?.aisle || 'Other',
              })),
            );
          }

          if (
            typeof data.result.prepMinutes === 'number' &&
            Number.isFinite(data.result.prepMinutes) &&
            data.result.prepMinutes >= 0
          ) {
            setPrepMinutes(String(Math.round(data.result.prepMinutes)));
          }

          if (
            typeof data.result.cookMinutes === 'number' &&
            Number.isFinite(data.result.cookMinutes) &&
            data.result.cookMinutes >= 0
          ) {
            setCookMinutes(String(Math.round(data.result.cookMinutes)));
          }

          if (data.result.notes) {
            const gfNote = data.result.notes.trim();
            if (gfNote) {
              setNotes((prev) => {
                if (prev.includes(gfNote)) return prev;
                return prev.trim()
                  ? `${prev.trim()}\n\nGluten-Free Tip: ${gfNote}`
                  : `Gluten-Free Tip: ${gfNote}`;
              });
            }
          }

          const adjustments = Array.isArray(data.result.adjustments)
            ? data.result.adjustments.filter(Boolean)
            : [];

          setGfSummary((prev) =>
            prev
              ? { ...prev, adjustments, aiRefined: true }
              : {
                  changes: [],
                  adjustments,
                  alreadyGlutenFree: false,
                  aiRefined: true,
                },
          );
          setGfAiNotice(
            'Gluten-free ratios, timings, and steps refined by local AI and applied below.',
          );
          void fetch(`/api/extract/jobs/${jobId}`, { method: 'DELETE' }).catch(
            () => undefined,
          );
        } else if (job.status === 'failed' || job.status === 'cancelled') {
          setGfAiNotice(
            job.error ||
              'Local AI refinement did not complete — your instant gluten-free swaps are still applied.',
          );
        }
      } catch {
        // ignore transient poll failure
      }
    },
    [gfStorageKey],
  );

  useHouseholdSync(['extract_job_updated'], () => {
    if (gfJobId) {
      void checkGfJobStatus(gfJobId);
    }
  });

  useEffect(() => {
    if (!gfJobId) return;
    const initTimer = window.setTimeout(() => {
      void checkGfJobStatus(gfJobId);
    }, 0);
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void checkGfJobStatus(gfJobId);
      }
    }, 2000);
    return () => {
      window.clearTimeout(initTimer);
      window.clearInterval(interval);
    };
  }, [checkGfJobStatus, gfJobId]);

  function toggleFolder(folderId: string) {
    setSelectedFolderIds((prev) =>
      prev.includes(folderId)
        ? prev.filter((id) => id !== folderId)
        : [...prev, folderId],
    );
  }

  async function handleCreateFolder() {
    const trimmed = newFolderName.trim();
    if (!trimmed) return;
    setCreatingFolder(true);
    setFolderError(null);
    try {
      const res = await fetch('/api/folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed }),
      });
      const data = (await res.json()) as {
        folder?: FolderRecord;
        error?: string;
      };
      if (!res.ok || !data.folder) {
        setFolderError(data.error || 'Could not create folder.');
        return;
      }
      setFolders((prev) => [...prev, data.folder!]);
      setSelectedFolderIds((prev) =>
        prev.includes(data.folder!.id) ? prev : [...prev, data.folder!.id],
      );
      setNewFolderName('');
      setShowNewFolder(false);
    } catch {
      setFolderError('Network error while creating folder.');
    } finally {
      setCreatingFolder(false);
    }
  }

  function handleConvertGlutenFree() {
    setGfAiNotice(null);
    const currentTags = tagsText
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    const snapshot: GlutenFreeSnapshot = {
      ingredients: ingredients.map((ing) => ({ ...ing })),
      steps: steps.map((step) => ({ ...step })),
      prepMinutes,
      cookMinutes,
      tagsText,
      notes,
    };

    const converted = convertRecipeToGlutenFree({
      ingredients,
      steps,
      tags: currentTags,
    });

    if (!converted.alreadyGlutenFree) {
      setGfSnapshot(snapshot);
      setIngredients(converted.ingredients);
      setSteps(converted.steps);
      setTagsText(converted.tags.join(', '));
    } else {
      setGfSnapshot(null);
    }

    setGfSummary({
      changes: converted.changes,
      adjustments: [],
      alreadyGlutenFree: converted.alreadyGlutenFree,
      aiRefined: false,
    });
  }

  function handleUndoGlutenFree() {
    if (!gfSnapshot) return;
    setIngredients(gfSnapshot.ingredients);
    setSteps(gfSnapshot.steps);
    setPrepMinutes(gfSnapshot.prepMinutes);
    setCookMinutes(gfSnapshot.cookMinutes);
    setTagsText(gfSnapshot.tagsText);
    setNotes(gfSnapshot.notes);
    setGfSnapshot(null);
    setGfSummary(null);
    setGfAiNotice(null);
  }

  async function handleAiRefineGlutenFree() {
    if (!gfSummary) return;
    const validSteps = steps.map((s) => s.text.trim()).filter(Boolean);
    const validIngredients = ingredients
      .filter((i) => i.name.trim().length > 0)
      .map((i) => ({
        id: i.id,
        quantity: i.quantity,
        unit: i.unit,
        name: i.name.trim(),
        notes: i.notes,
        aisle: i.aisle,
      }));

    if (validSteps.length === 0 || validIngredients.length === 0) {
      setGfAiNotice('Add at least one ingredient and step before refining.');
      return;
    }

    const parsedPrep = prepMinutes.trim() ? Number(prepMinutes) : null;
    const parsedCook = cookMinutes.trim() ? Number(cookMinutes) : null;

    setGfRefining(true);
    setGfAiNotice(null);
    setGfProgress({
      percent: 5,
      stage: 'queued',
      tokensGenerated: 0,
      model: null,
      message: 'Queueing gluten-free AI refinement…',
    });

    try {
      const res = await fetch('/api/extract/gluten-free?mode=queue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipeId: recipeId ?? null,
          title: title.trim() || 'Untitled Recipe',
          prepMinutes:
            parsedPrep !== null && Number.isFinite(parsedPrep) && parsedPrep >= 0
              ? Math.round(parsedPrep)
              : null,
          cookMinutes:
            parsedCook !== null && Number.isFinite(parsedCook) && parsedCook >= 0
              ? Math.round(parsedCook)
              : null,
          ingredients: validIngredients,
          steps: validSteps,
          changes: gfSummary.changes,
        }),
      });

      if (res.status === 401) {
        setGfRefining(false);
        setGfAiNotice('Please sign in again to use local AI refinement.');
        return;
      }

      const data = (await res.json()) as {
        job?: ExtractionJobSummary;
        error?: string;
      };

      if (!res.ok || !data.job) {
        setGfRefining(false);
        setGfAiNotice(
          data.error ||
            'Local AI is unavailable right now — your instant gluten-free swaps are still applied.',
        );
        return;
      }

      window.sessionStorage.setItem(gfStorageKey, data.job.id);
      setGfJobId(data.job.id);
      setGfProgress({
        percent: Math.max(5, data.job.percent || 5),
        stage: data.job.stage || 'queued',
        tokensGenerated: data.job.tokensGenerated ?? 0,
        model: data.job.model ?? null,
        message: data.job.message || 'Queued for local AI refinement…',
      });
    } catch {
      setGfRefining(false);
      setGfAiNotice(
        'Could not reach local AI — your instant gluten-free swaps are still applied.',
      );
    }
  }

  function updateIngredient(idx: number, patch: Partial<Ingredient>) {
    setIngredients((prev) =>
      prev.map((item, i) => (i === idx ? { ...item, ...patch } : item)),
    );
  }

  function removeIngredient(idx: number) {
    setIngredients((prev) =>
      prev.length <= 1 ? [makeEmptyIngredient()] : prev.filter((_, i) => i !== idx),
    );
  }

  function updateStep(idx: number, text: string) {
    setSteps((prev) =>
      prev.map((step, i) => (i === idx ? { ...step, text } : step)),
    );
  }

  function moveStep(idx: number, dir: -1 | 1) {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= steps.length) return;
    setSteps((prev) => {
      const copy = [...prev];
      const a = copy[idx];
      const b = copy[nextIdx];
      if (!a || !b) return prev;
      copy[idx] = b;
      copy[nextIdx] = a;
      return copy.map((s, i) => ({ ...s, order: i + 1 }));
    });
  }

  function removeStep(idx: number) {
    setSteps((prev) => {
      const filtered = prev.filter((_, i) => i !== idx);
      if (filtered.length === 0) return [makeEmptyStep(1)];
      return filtered.map((s, i) => ({ ...s, order: i + 1 }));
    });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError('Recipe title is required.');
      return;
    }

    const cleanedIngredients = ingredients
      .map((ing) => ({
        ...ing,
        name: ing.name.trim(),
        unit: ing.unit?.trim() || null,
        notes: ing.notes?.trim() || null,
      }))
      .filter((ing) => ing.name.length > 0);

    const cleanedSteps = steps
      .map((s) => ({ ...s, text: s.text.trim() }))
      .filter((s) => s.text.length > 0)
      .map((s, i) => ({ ...s, order: i + 1 }));

    const parsedServings = Number(servings);
    const parsedPrep = prepMinutes.trim() ? Number(prepMinutes) : null;
    const parsedCook = cookMinutes.trim() ? Number(cookMinutes) : null;

    const tags = tagsText
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    const payload: RecipeInput = {
      title: trimmedTitle,
      sourceUrl: sourceUrl.trim() || null,
      sourceType,
      imagePath,
      remoteImageUrl: remoteImageUrl || null,
      servings:
        Number.isFinite(parsedServings) && parsedServings > 0 ? parsedServings : 4,
      prepMinutes:
        parsedPrep !== null && Number.isFinite(parsedPrep) && parsedPrep >= 0
          ? Math.round(parsedPrep)
          : null,
      cookMinutes:
        parsedCook !== null && Number.isFinite(parsedCook) && parsedCook >= 0
          ? Math.round(parsedCook)
          : null,
      ingredients: cleanedIngredients,
      steps: cleanedSteps,
      tags,
      folderIds: selectedFolderIds,
      isFavorite: initialValues?.isFavorite ?? false,
      notes: notes.trim() || null,
    };

    setSaving(true);
    try {
      await onSubmit(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save recipe');
      setSaving(false);
    }
  }

  const previewSrc = imagePath
    ? `/api/images/${encodeURIComponent(imagePath)}`
    : remoteImageUrl;

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {error ? (
        <ErrorBanner message={error} onDismiss={() => setError(null)} />
      ) : null}

      {/* Dietary & Recipe Toolbar */}
      <Card className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-bold cp-ink">Dietary Adaptation</p>
            <p className="text-xs sm:text-sm cp-ink-muted">
              Instantly swap common wheat &amp; gluten ingredients to 1:1
              gluten-free equivalents.
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={handleConvertGlutenFree}
            disabled={gfRefining || saving}
          >
            <WheatOff className="w-4 h-4 cp-accent-text" />
            Convert to Gluten-Free
          </Button>
        </div>

        {gfSummary ? (
          <div className="p-3.5 sm:p-4 rounded-xl cp-surface-muted border cp-border space-y-3">
            {gfSummary.alreadyGlutenFree ? (
              <p className="text-sm font-medium cp-ink">
                No common gluten ingredients detected — this recipe already looks
                gluten-free.
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-bold cp-ink">
                    Applied {gfSummary.changes.length} gluten-free{' '}
                    {gfSummary.changes.length === 1 ? 'swap' : 'swaps'}
                    {gfSummary.aiRefined ? ' · AI-refined' : ''}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void handleAiRefineGlutenFree()}
                      disabled={gfRefining || saving}
                    >
                      {gfRefining ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          Refining…
                        </>
                      ) : (
                        <>
                          <Sparkles className="w-4 h-4 cp-accent-text" />
                          Refine with AI
                        </>
                      )}
                    </Button>
                    {gfSnapshot ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={handleUndoGlutenFree}
                        disabled={gfRefining || saving}
                      >
                        <RotateCcw className="w-4 h-4" />
                        Undo
                      </Button>
                    ) : null}
                  </div>
                </div>

                {gfSummary.changes.length > 0 ? (
                  <ul className="space-y-1 text-xs sm:text-sm cp-ink">
                    {gfSummary.changes.map((change, idx) => (
                      <li key={`${change.original}-${idx}`}>
                        <span className="line-through cp-ink-muted">
                          {change.original}
                        </span>{' '}
                        → <span className="font-semibold">{change.replacement}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}

                {gfSummary.adjustments.length > 0 ? (
                  <div className="pt-2 border-t cp-border space-y-1.5">
                    <p className="text-xs font-bold uppercase tracking-wide cp-ink-muted">
                      AI Ratio, Temperature &amp; Timing Adjustments
                    </p>
                    <ul className="list-disc pl-4 space-y-1 text-xs sm:text-sm cp-ink">
                      {gfSummary.adjustments.map((adj, idx) => (
                        <li key={`${adj}-${idx}`}>{adj}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </>
            )}

            {gfRefining ? (
              <div
                role="status"
                aria-live="polite"
                className="space-y-2 cp-surface rounded-xl px-3.5 py-3 border cp-border"
              >
                <div className="flex items-center justify-between gap-2 text-xs sm:text-sm font-semibold cp-ink">
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <Loader2 className="w-4 h-4 animate-spin cp-accent-text shrink-0" />
                    <span className="truncate">{gfProgress.message}</span>
                  </span>
                  <span className="tabular-nums cp-accent-text shrink-0">
                    {gfProgress.percent}%
                  </span>
                </div>
                <div
                  role="progressbar"
                  aria-label="Gluten-free AI refinement progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={gfProgress.percent}
                  className="w-full h-2 rounded-full cp-surface-muted overflow-hidden border cp-border"
                >
                  <div
                    className="h-full rounded-full bg-[#D95D39] transition-all duration-300 ease-out"
                    style={{ width: `${Math.max(5, Math.min(100, gfProgress.percent))}%` }}
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs cp-ink-muted">
                  <span>Running on server — safe to leave this page</span>
                  {gfProgress.tokensGenerated > 0 ? (
                    <span className="tabular-nums">
                      {gfProgress.tokensGenerated} tokens
                      {gfProgress.model ? ` · ${gfProgress.model}` : ''}
                    </span>
                  ) : null}
                </div>
              </div>
            ) : null}

            {gfAiNotice ? (
              <p className="text-xs sm:text-sm font-medium cp-accent-text">
                {gfAiNotice}
              </p>
            ) : null}

            <p className="text-xs cp-ink-muted">
              Double-check packaged sauces, broths, and oats for certified
              gluten-free labels.
            </p>
          </div>
        ) : gfRefining ? (
          <div
            role="status"
            aria-live="polite"
            className="space-y-2 cp-surface-muted rounded-xl px-3.5 py-3 border cp-border"
          >
            <div className="flex items-center justify-between gap-2 text-xs sm:text-sm font-semibold cp-ink">
              <span className="inline-flex items-center gap-2 min-w-0">
                <Loader2 className="w-4 h-4 animate-spin cp-accent-text shrink-0" />
                <span className="truncate">{gfProgress.message}</span>
              </span>
              <span className="tabular-nums cp-accent-text shrink-0">
                {gfProgress.percent}%
              </span>
            </div>
            <div
              role="progressbar"
              aria-label="Gluten-free AI refinement progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={gfProgress.percent}
              className="w-full h-2 rounded-full cp-surface overflow-hidden border cp-border"
            >
              <div
                className="h-full rounded-full bg-[#D95D39] transition-all duration-300 ease-out"
                style={{ width: `${Math.max(5, Math.min(100, gfProgress.percent))}%` }}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs cp-ink-muted">
              <span>Running on server — safe to leave this page</span>
              {gfProgress.tokensGenerated > 0 ? (
                <span className="tabular-nums">
                  {gfProgress.tokensGenerated} tokens
                  {gfProgress.model ? ` · ${gfProgress.model}` : ''}
                </span>
              ) : null}
            </div>
          </div>
        ) : null}
      </Card>

      <Card className="space-y-4">
        <h2 className="text-lg font-bold cp-ink">Recipe Basics</h2>

        {previewSrc ? (
          <div className="w-full max-w-sm aspect-video rounded-xl overflow-hidden cp-surface-muted border cp-border">
            <img
              src={previewSrc}
              alt={title || 'Recipe preview'}
              className="w-full h-full object-cover"
            />
          </div>
        ) : null}

        <div className="space-y-1.5">
          <label className="block text-sm font-semibold cp-ink" htmlFor="recipeTitle">
            Title *
          </label>
          <input
            id="recipeTitle"
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Garlic Butter Skillet Chicken"
            className="w-full min-h-[48px] px-3.5 rounded-xl border cp-border cp-surface cp-ink text-base font-medium"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="space-y-1.5">
            <label className="block text-sm font-semibold cp-ink" htmlFor="servings">
              Servings
            </label>
            <input
              id="servings"
              type="number"
              min="0.5"
              step="0.5"
              value={servings}
              onChange={(e) => setServings(e.target.value)}
              className="w-full min-h-[48px] px-3.5 rounded-xl border cp-border cp-surface cp-ink text-base"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-sm font-semibold cp-ink" htmlFor="prepMinutes">
              Prep (mins)
            </label>
            <input
              id="prepMinutes"
              type="number"
              min="0"
              value={prepMinutes}
              onChange={(e) => setPrepMinutes(e.target.value)}
              placeholder="15"
              className="w-full min-h-[48px] px-3.5 rounded-xl border cp-border cp-surface cp-ink text-base"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-sm font-semibold cp-ink" htmlFor="cookMinutes">
              Cook (mins)
            </label>
            <input
              id="cookMinutes"
              type="number"
              min="0"
              value={cookMinutes}
              onChange={(e) => setCookMinutes(e.target.value)}
              placeholder="25"
              className="w-full min-h-[48px] px-3.5 rounded-xl border cp-border cp-surface cp-ink text-base"
            />
          </div>
        </div>

        {/* Folders Multi-Select Chip Picker */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-semibold cp-ink flex items-center gap-1.5">
              <Folder className="w-4 h-4 cp-accent-text" />
              Folders
            </span>
            <button
              type="button"
              onClick={() => {
                setShowNewFolder((v) => !v);
                setFolderError(null);
              }}
              className="text-xs font-semibold cp-accent-text hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              New Folder
            </button>
          </div>

          <div
            className="flex flex-wrap gap-2"
            role="group"
            aria-label="Assign recipe folders"
          >
            {folders.map((folder) => {
              const selected = selectedFolderIds.includes(folder.id);
              return (
                <button
                  key={folder.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => toggleFolder(folder.id)}
                  className={`inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-full text-xs sm:text-sm font-medium border transition-colors cursor-pointer select-none ${
                    selected
                      ? 'cp-accent-bg border-transparent'
                      : 'cp-surface cp-border cp-ink hover:bg-[var(--cp-surface-muted)]'
                  }`}
                >
                  {selected ? <Check className="w-3.5 h-3.5" /> : null}
                  {folder.name}
                </button>
              );
            })}
          </div>

          {showNewFolder ? (
            <div className="flex flex-col sm:flex-row gap-2 pt-1">
              <input
                type="text"
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleCreateFolder();
                  }
                }}
                placeholder="Folder name (e.g. Weeknight, Holiday)…"
                aria-label="New folder name"
                maxLength={80}
                className="flex-1 min-h-[42px] px-3 rounded-xl border cp-border cp-surface cp-ink text-sm"
              />
              <Button
                type="button"
                size="sm"
                disabled={creatingFolder || !newFolderName.trim()}
                onClick={() => void handleCreateFolder()}
              >
                {creatingFolder ? 'Creating…' : 'Create & Select'}
              </Button>
            </div>
          ) : null}

          {folderError ? (
            <p className="text-xs font-medium cp-accent-text">{folderError}</p>
          ) : null}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label className="block text-sm font-semibold cp-ink" htmlFor="tagsText">
              Tags (comma separated)
            </label>
            <input
              id="tagsText"
              type="text"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="dinner, quick, high-protein"
              className="w-full min-h-[48px] px-3.5 rounded-xl border cp-border cp-surface cp-ink text-base"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-sm font-semibold cp-ink" htmlFor="sourceUrl">
              Source URL (optional)
            </label>
            <input
              id="sourceUrl"
              type="url"
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
              placeholder="https://..."
              className="w-full min-h-[48px] px-3.5 rounded-xl border cp-border cp-surface cp-ink text-base"
            />
          </div>
        </div>
      </Card>

      {/* Ingredients */}
      <Card className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-bold cp-ink">
            Ingredients ({ingredients.length})
          </h2>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setIngredients((prev) => [...prev, makeEmptyIngredient()])}
          >
            <Plus className="w-4 h-4" />
            Add Ingredient
          </Button>
        </div>

        <div className="space-y-3">
          {ingredients.map((ing, idx) => (
            <div
              key={ing.id}
              className="p-3 rounded-xl cp-surface-muted border cp-border grid grid-cols-12 gap-2 items-center"
            >
              <input
                type="number"
                step="any"
                min="0"
                aria-label="Quantity"
                value={ing.quantity ?? ''}
                onChange={(e) => {
                  const val = e.target.value.trim();
                  const num = val ? Number(val) : null;
                  updateIngredient(idx, {
                    quantity: num !== null && Number.isFinite(num) && num > 0 ? num : null,
                  });
                }}
                placeholder="Qty"
                className="col-span-4 sm:col-span-2 min-h-[44px] px-2.5 rounded-lg border cp-border cp-surface cp-ink text-sm"
              />
              <input
                type="text"
                aria-label="Unit"
                value={ing.unit ?? ''}
                onChange={(e) => updateIngredient(idx, { unit: e.target.value || null })}
                placeholder="Unit"
                className="col-span-4 sm:col-span-2 min-h-[44px] px-2.5 rounded-lg border cp-border cp-surface cp-ink text-sm"
              />
              <select
                aria-label="Aisle"
                value={ing.aisle}
                onChange={(e) => updateIngredient(idx, { aisle: e.target.value })}
                className="col-span-4 sm:col-span-2 min-h-[44px] px-2 rounded-lg border cp-border cp-surface cp-ink text-sm"
              >
                {AISLE_CATEGORIES.map((aisle) => (
                  <option key={aisle} value={aisle}>
                    {aisle}
                  </option>
                ))}
              </select>
              <input
                type="text"
                aria-label="Ingredient name"
                value={ing.name}
                onChange={(e) => updateIngredient(idx, { name: e.target.value })}
                placeholder="Ingredient name (e.g. chicken thighs)"
                className="col-span-10 sm:col-span-3 min-h-[44px] px-2.5 rounded-lg border cp-border cp-surface cp-ink text-sm font-medium"
              />
              <input
                type="text"
                aria-label="Prep notes"
                value={ing.notes ?? ''}
                onChange={(e) =>
                  updateIngredient(idx, { notes: e.target.value || null })
                }
                placeholder="Notes (e.g. diced)"
                className="col-span-10 sm:col-span-2 min-h-[44px] px-2.5 rounded-lg border cp-border cp-surface cp-ink text-sm"
              />
              <button
                type="button"
                aria-label="Remove ingredient"
                onClick={() => removeIngredient(idx)}
                className="col-span-2 sm:col-span-1 min-h-[44px] flex items-center justify-center rounded-lg hover:bg-black/10 cp-ink-muted cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      </Card>

      {/* Steps */}
      <Card className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-bold cp-ink">Steps ({steps.length})</h2>
          <Button
            variant="secondary"
            size="sm"
            onClick={() =>
              setSteps((prev) => [...prev, makeEmptyStep(prev.length + 1)])
            }
          >
            <Plus className="w-4 h-4" />
            Add Step
          </Button>
        </div>

        <div className="space-y-3">
          {steps.map((step, idx) => (
            <div key={step.id} className="flex items-start gap-2">
              <span className="w-8 h-8 rounded-full cp-accent-soft font-bold text-sm flex items-center justify-center shrink-0 mt-2">
                {idx + 1}
              </span>
              <textarea
                rows={3}
                aria-label={`Step ${idx + 1}`}
                value={step.text}
                onChange={(e) => updateStep(idx, e.target.value)}
                placeholder="Describe this cooking step clearly..."
                className="flex-1 p-3 rounded-xl border cp-border cp-surface cp-ink text-base leading-relaxed"
              />
              <div className="flex flex-col gap-1 shrink-0">
                <button
                  type="button"
                  aria-label="Move step up"
                  disabled={idx === 0}
                  onClick={() => moveStep(idx, -1)}
                  className="w-9 h-9 rounded-lg border cp-border flex items-center justify-center disabled:opacity-30 hover:bg-[var(--cp-surface-muted)] cursor-pointer"
                >
                  <ArrowUp className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  aria-label="Move step down"
                  disabled={idx === steps.length - 1}
                  onClick={() => moveStep(idx, 1)}
                  className="w-9 h-9 rounded-lg border cp-border flex items-center justify-center disabled:opacity-30 hover:bg-[var(--cp-surface-muted)] cursor-pointer"
                >
                  <ArrowDown className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  aria-label="Remove step"
                  onClick={() => removeStep(idx)}
                  className="w-9 h-9 rounded-lg border cp-border flex items-center justify-center hover:bg-black/10 cp-ink-muted cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </Card>

      {/* Notes */}
      <Card className="space-y-2">
        <label className="block text-sm font-semibold cp-ink" htmlFor="recipeNotes">
          Kitchen Notes (optional)
        </label>
        <textarea
          id="recipeNotes"
          rows={3}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Tips, swaps, or storage notes..."
          className="w-full p-3 rounded-xl border cp-border cp-surface cp-ink text-base"
        />
      </Card>

      {/* Sticky Action Bar */}
      <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
        {onCancel ? (
          <Button variant="secondary" onClick={onCancel} disabled={saving}>
            Cancel
          </Button>
        ) : null}
        <Button type="submit" size="lg" disabled={saving}>
          {saving ? 'Saving…' : submitLabel}
        </Button>
      </div>
    </form>
  );
}
