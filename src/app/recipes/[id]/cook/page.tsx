'use client';

import React, { use, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  ArrowLeft,
  Check,
  Monitor,
  MonitorOff,
  Timer,
  WheatOff,
} from 'lucide-react';
import { Card, ErrorBanner, LoadingSkeleton } from '@/components/ui';
import { IngredientRow } from '@/components/IngredientRow';
import { CookTimerBar, type ActiveTimer } from '@/components/CookTimerBar';
import { hasGlutenFreeAdaptation } from '@/domain/glutenFree';
import { parseStepTimers } from '@/domain/timers';
import type { RecipeRecord, UnitSystem } from '@/domain/types';
import { usePreferences } from '@/hooks/usePreferences';
import { useWakeLock } from '@/hooks/useWakeLock';
import { readOfflineCache, writeOfflineCache } from '@/hooks/useOfflineCache';

export default function CookModePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const router = useRouter();
  const searchParams = useSearchParams();
  const { prefs, stepTextScale, textPx } = usePreferences();

  const [recipe, setRecipe] = useState<RecipeRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Kitchen Mode Controls
  const [keepAwake, setKeepAwake] = useState(true);
  const wakeLock = useWakeLock(keepAwake);
  const [mobileTab, setMobileTab] = useState<'steps' | 'ingredients'>('steps');

  const queryServings = Number(searchParams.get('servings'));
  const queryUnits = searchParams.get('units');
  const queryView = searchParams.get('view');
  const [unitOverride, setUnitOverride] = useState<UnitSystem | null>(
    queryUnits === 'us' || queryUnits === 'metric' ? queryUnits : null,
  );
  const [viewOverride, setViewOverride] = useState<'gf' | 'original' | null>(
    queryView === 'gf' || queryView === 'original' ? queryView : null,
  );

  const unitSystem = unitOverride ?? prefs.unitSystem;
  const hasGf = useMemo(
    () => (recipe ? hasGlutenFreeAdaptation(recipe) : false),
    [recipe],
  );
  const recipeView: 'gf' | 'original' = hasGf
    ? (viewOverride ?? 'gf')
    : 'original';

  // Checkboxes & completed steps
  const [checkedIngredients, setCheckedIngredients] = useState<Set<string>>(
    () => new Set(),
  );
  const [completedSteps, setCompletedSteps] = useState<Set<string>>(
    () => new Set(),
  );

  // Concurrent countdown timers
  const [timers, setTimers] = useState<ActiveTimer[]>([]);

  useEffect(() => {
    let active = true;
    fetch(`/api/recipes/${id}`, { cache: 'no-store' })
      .then(async (res) => {
        if (res.status === 401) {
          router.push('/login');
          return null;
        }
        if (!res.ok) throw new Error('Could not load recipe');
        const data = (await res.json()) as { recipe: RecipeRecord };
        writeOfflineCache(`recipe:${id}`, data.recipe);
        return data.recipe;
      })
      .then((rec) => {
        if (!active || !rec) return;
        setRecipe(rec);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        const cached = readOfflineCache<RecipeRecord>(`recipe:${id}`);
        if (cached) {
          setRecipe(cached);
        } else {
          setError(err instanceof Error ? err.message : 'Unable to load recipe');
        }
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [id, router]);

  // 1-second timer tick loop
  useEffect(() => {
    const hasRunning = timers.some((t) => t.running && !t.finished);
    if (!hasRunning) return;

    const interval = setInterval(() => {
      setTimers((prev) =>
        prev.map((t) => {
          if (!t.running || t.finished) return t;
          const nextRemaining = t.remainingSeconds - 1;
          if (nextRemaining <= 0) {
            return {
              ...t,
              remainingSeconds: 0,
              running: false,
              finished: true,
            };
          }
          return { ...t, remainingSeconds: nextRemaining };
        }),
      );
    }, 1000);

    return () => clearInterval(interval);
  }, [timers]);

  const targetServings = useMemo(() => {
    if (Number.isFinite(queryServings) && queryServings > 0) {
      return queryServings;
    }
    return recipe?.servings ?? 4;
  }, [queryServings, recipe?.servings]);

  const timerSeqRef = useRef(1);

  function startInlineTimer(seconds: number, label: string, stepIndex: number) {
    const timerId = `timer-${timerSeqRef.current++}`;
    setTimers((prev) => [
      ...prev,
      {
        id: timerId,
        label: `Step ${stepIndex + 1} · ${label}`,
        initialSeconds: seconds,
        remainingSeconds: seconds,
        running: true,
        finished: false,
      },
    ]);
  }

  function toggleIngredient(ingId: string) {
    setCheckedIngredients((prev) => {
      const next = new Set(prev);
      if (next.has(ingId)) next.delete(ingId);
      else next.add(ingId);
      return next;
    });
  }

  function toggleStep(stepId: string) {
    setCompletedSteps((prev) => {
      const next = new Set(prev);
      if (next.has(stepId)) next.delete(stepId);
      else next.add(stepId);
      return next;
    });
  }

  if (loading) {
    return (
      <div className="max-w-5xl mx-auto p-5">
        <LoadingSkeleton rows={4} />
      </div>
    );
  }

  if (error || !recipe) {
    return (
      <div className="max-w-3xl mx-auto p-5 space-y-4">
        <Link
          href={`/recipes/${id}`}
          className="inline-flex items-center gap-2 text-sm font-semibold cp-ink-muted"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Recipe
        </Link>
        <ErrorBanner message={error || 'Recipe not found'} />
      </div>
    );
  }

  const visibleIngredients =
    recipeView === 'original'
      ? recipe.ingredients.filter((ing) => !ing.isGfAddition)
      : recipe.ingredients;

  const checkedVisibleCount = visibleIngredients.filter((ing) =>
    checkedIngredients.has(ing.id),
  ).length;

  function renderTimerSegments(text: string, stepIdx: number, isGf = false) {
    const segments = parseStepTimers(text);
    return segments.map((seg, segIdx) => {
      if (seg.type === 'text') {
        return <React.Fragment key={segIdx}>{seg.text}</React.Fragment>;
      }
      return (
        <button
          key={segIdx}
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            startInlineTimer(seg.seconds, seg.label, stepIdx);
          }}
          className={`inline-flex items-center gap-1.5 mx-1 px-3 py-0.5 rounded-full font-bold hover:opacity-90 align-baseline cursor-pointer ${
            isGf
              ? 'cp-gf-badge'
              : 'cp-accent-soft border border-[#D95D39]/30'
          }`}
          style={{ fontSize: `${Math.max(15, textPx - 2)}px` }}
        >
          <Timer className="w-4 h-4 shrink-0" />
          {seg.text}
        </button>
      );
    });
  }

  const ingredientsPanel = (
    <Card className="space-y-3">
      <div className="flex items-center justify-between pb-2 border-b cp-border">
        <h2 className="text-lg font-bold cp-ink">
          Ingredients ({targetServings} serv)
        </h2>
        <span className="text-xs font-semibold cp-ink-muted">
          {checkedVisibleCount}/{visibleIngredients.length} ready
        </span>
      </div>
      <div className="divide-y cp-border">
        {visibleIngredients.map((ing) => (
          <IngredientRow
            key={ing.id}
            ingredient={ing}
            baseServings={recipe.servings}
            targetServings={targetServings}
            unitSystem={unitSystem}
            viewMode={recipeView}
            checkable
            checked={checkedIngredients.has(ing.id)}
            onToggleCheck={() => toggleIngredient(ing.id)}
            fontSizePx={Math.max(16, textPx - 2)}
          />
        ))}
      </div>
    </Card>
  );

  const stepsPanel = (
    <div className="space-y-4">
      {recipe.steps.map((step, idx) => {
        const isDone = completedSteps.has(step.id);

        return (
          <div
            key={step.id}
            onClick={() => toggleStep(step.id)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                toggleStep(step.id);
              }
            }}
            className={`cp-surface border-2 rounded-2xl p-5 sm:p-6 transition-all cursor-pointer select-none ${
              isDone
                ? 'opacity-45 border-transparent cp-surface-muted'
                : 'cp-border hover:border-[#D95D39]/50 shadow-xs'
            }`}
          >
            <div className="flex items-start gap-4">
              <span
                className={`w-10 h-10 rounded-full font-extrabold text-base flex items-center justify-center shrink-0 mt-0.5 transition-colors ${
                  isDone
                    ? 'bg-[#2E7D5B] text-white'
                    : 'cp-accent-bg'
                }`}
              >
                {isDone ? <Check className="w-5 h-5 stroke-[3]" /> : idx + 1}
              </span>

              <div
                className="flex-1 min-w-0 cp-ink space-y-3"
                style={{ fontSize: `${textPx}px`, lineHeight: 1.45 }}
              >
                <div>{renderTimerSegments(step.text, idx)}</div>

                {recipeView === 'gf' && step.gfNote?.trim() ? (
                  <div
                    className="px-3.5 py-2.5 rounded-xl cp-gf-note leading-relaxed"
                    style={{ fontSize: `${Math.max(15, textPx - 2)}px` }}
                  >
                    <span className="font-bold">GF Note: </span>
                    {renderTimerSegments(step.gfNote, idx, true)}
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );

  return (
    <div
      className={`min-h-screen cp-canvas ${
        timers.length > 0 ? 'pb-32' : 'pb-12'
      }`}
    >
      {/* Sticky Kitchen Control Bar */}
      <header className="sticky top-0 z-30 cp-surface border-b cp-border px-3 sm:px-6 py-2.5">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Link
              href={`/recipes/${recipe.id}`}
              aria-label="Exit Cook Mode"
              className="min-w-[44px] min-h-[44px] px-3 rounded-xl cp-surface-muted flex items-center gap-1.5 text-sm font-bold cp-ink shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
              <span className="hidden sm:inline">Exit</span>
            </Link>
            <h1 className="text-base sm:text-lg font-extrabold cp-ink truncate">
              {recipe.title}
            </h1>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {/* GF / Original Toggle Pill */}
            {hasGf ? (
              <div
                className="inline-flex items-center rounded-xl cp-surface-muted p-0.5 border cp-border"
                role="group"
                aria-label="Recipe version"
              >
                <button
                  type="button"
                  onClick={() => setViewOverride('gf')}
                  aria-pressed={recipeView === 'gf'}
                  className={`inline-flex items-center gap-1 px-2.5 min-h-[40px] rounded-lg text-xs sm:text-sm font-bold cursor-pointer transition-colors ${
                    recipeView === 'gf'
                      ? 'cp-gf-badge shadow-2xs'
                      : 'cp-ink-muted'
                  }`}
                >
                  <WheatOff className="w-3.5 h-3.5" />
                  GF
                </button>
                <button
                  type="button"
                  onClick={() => setViewOverride('original')}
                  aria-pressed={recipeView === 'original'}
                  className={`px-2.5 min-h-[40px] rounded-lg text-xs sm:text-sm font-bold cursor-pointer transition-colors ${
                    recipeView === 'original'
                      ? 'cp-surface cp-ink shadow-2xs'
                      : 'cp-ink-muted'
                  }`}
                >
                  Orig
                </button>
              </div>
            ) : null}

            {/* Keep Screen On Pill */}
            <button
              type="button"
              onClick={() => setKeepAwake((v) => !v)}
              aria-pressed={keepAwake}
              className={`inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-xl text-xs sm:text-sm font-bold border transition-colors cursor-pointer ${
                keepAwake && wakeLock.active
                  ? 'bg-[#2E7D5B] text-white border-transparent'
                  : keepAwake
                    ? 'cp-accent-soft border-[#D95D39]/40'
                    : 'cp-surface cp-border cp-ink-muted'
              }`}
            >
              {keepAwake ? (
                <Monitor className="w-4 h-4" />
              ) : (
                <MonitorOff className="w-4 h-4" />
              )}
              <span>Screen On</span>
            </button>

            {/* A- / A+ Resizable Text Controls */}
            <div className="inline-flex items-center rounded-xl border cp-border cp-surface overflow-hidden">
              <button
                type="button"
                aria-label="Decrease text size"
                disabled={prefs.textScale === 'S'}
                onClick={() => stepTextScale(-1)}
                className="min-w-[44px] min-h-[44px] font-bold text-sm cp-ink hover:bg-[var(--cp-surface-muted)] disabled:opacity-35 cursor-pointer"
              >
                A-
              </button>
              <span className="px-2 text-xs font-extrabold cp-ink-muted">
                {prefs.textScale}
              </span>
              <button
                type="button"
                aria-label="Increase text size"
                disabled={prefs.textScale === 'XL'}
                onClick={() => stepTextScale(1)}
                className="min-w-[44px] min-h-[44px] font-bold text-base cp-ink hover:bg-[var(--cp-surface-muted)] disabled:opacity-35 cursor-pointer"
              >
                A+
              </button>
            </div>

            {/* US / Metric Quick Toggle */}
            <button
              type="button"
              onClick={() =>
                setUnitOverride(unitSystem === 'us' ? 'metric' : 'us')
              }
              className="min-h-[44px] px-3 rounded-xl border cp-border cp-surface text-xs sm:text-sm font-bold uppercase cp-ink hover:bg-[var(--cp-surface-muted)] cursor-pointer"
            >
              {unitSystem}
            </button>
          </div>
        </div>

        {!wakeLock.supported ? (
          <p className="max-w-7xl mx-auto mt-1.5 text-xs cp-ink-muted">
            Tip: Keep Screen On requires HTTPS (reverse proxy / Tailscale) or
            localhost in this browser.
          </p>
        ) : null}
      </header>

      {/* Mobile Segmented Switcher (< 768px) */}
      <div className="md:hidden sticky top-[65px] z-20 cp-canvas px-4 pt-3 pb-2">
        <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl cp-surface-muted border cp-border">
          <button
            type="button"
            onClick={() => setMobileTab('steps')}
            className={`min-h-[46px] rounded-xl text-base font-bold transition-colors cursor-pointer ${
              mobileTab === 'steps' ? 'cp-accent-bg shadow-xs' : 'cp-ink-muted'
            }`}
          >
            Steps ({recipe.steps.length})
          </button>
          <button
            type="button"
            onClick={() => setMobileTab('ingredients')}
            className={`min-h-[46px] rounded-xl text-base font-bold transition-colors cursor-pointer ${
              mobileTab === 'ingredients'
                ? 'cp-accent-bg shadow-xs'
                : 'cp-ink-muted'
            }`}
          >
            Ingredients ({visibleIngredients.length})
          </button>
        </div>
      </div>

      {/* Main Kitchen Content */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 pt-4 sm:pt-6">
        {/* Phone View */}
        <div className="md:hidden">
          {mobileTab === 'ingredients' ? ingredientsPanel : stepsPanel}
        </div>

        {/* Laptop / Tablet Side-by-Side Split View */}
        <div className="hidden md:grid md:grid-cols-12 gap-6 items-start">
          <div className="md:col-span-4 lg:col-span-4 sticky top-20 max-h-[calc(100vh-6rem)] overflow-y-auto">
            {ingredientsPanel}
          </div>
          <div className="md:col-span-8 lg:col-span-8">{stepsPanel}</div>
        </div>
      </main>

      {/* Docked Multi-Timer Bar */}
      <CookTimerBar
        timers={timers}
        onToggle={(timerId) =>
          setTimers((prev) =>
            prev.map((t) =>
              t.id === timerId ? { ...t, running: !t.running } : t,
            ),
          )
        }
        onAddMinute={(timerId) =>
          setTimers((prev) =>
            prev.map((t) =>
              t.id === timerId
                ? {
                    ...t,
                    remainingSeconds: t.remainingSeconds + 60,
                    finished: false,
                    running: true,
                  }
                : t,
            ),
          )
        }
        onReset={(timerId) =>
          setTimers((prev) =>
            prev.map((t) =>
              t.id === timerId
                ? {
                    ...t,
                    remainingSeconds: t.initialSeconds,
                    finished: false,
                    running: false,
                  }
                : t,
            ),
          )
        }
        onDismiss={(timerId) =>
          setTimers((prev) => prev.filter((t) => t.id !== timerId))
        }
      />
    </div>
  );
}
