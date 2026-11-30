import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { and, asc, eq, inArray, lt } from 'drizzle-orm';
import { db } from '@/db';
import { extractionJobs } from '@/db/schema';
import { broadcastHouseholdEvent } from '@/server/events';
import { getDataDir, sendPushToUser, type PushNotificationPayload } from '@/server/push';
import { formatNetworkError } from '@/server/http/safeFetch';
import {
  refineGlutenFreeSteps,
  type GlutenFreeAddedIngredient,
  type GlutenFreeIngredientAdjustment,
  type GlutenFreeRefineInput,
  type GlutenFreeStepNote,
} from './glutenFreeRefine';
import {
  runExtractionPipeline,
  runUploadedMediaPipeline,
  type ExtractProgressEvent,
  type ExtractionResult,
} from './pipeline';

export type ExtractionJobSourceType = 'url' | 'text' | 'upload' | 'gluten_free';

export type ExtractionJobLane = 'fast' | 'heavy';

export type ExtractionJobStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'needs_manual_text'
  | 'failed'
  | 'cancelled';

export interface GlutenFreeJobPayload {
  recipeId?: string | null;
  title: string;
  prepMinutes?: number | null;
  cookMinutes?: number | null;
  ingredients: GlutenFreeRefineInput['ingredients'];
  steps: string[];
  changes: GlutenFreeRefineInput['changes'];
}

export interface GlutenFreeJobResult {
  status: 'ok';
  extractor: 'ollama';
  sourceType: 'gluten_free';
  addedIngredients: GlutenFreeAddedIngredient[];
  ingredientAdjustments: GlutenFreeIngredientAdjustment[];
  stepNotes: GlutenFreeStepNote[];
  prepMinutes?: number | null;
  cookMinutes?: number | null;
  adjustments: string[];
  notes: string | null;
  recipeId: string | null;
}

export interface ExtractionJobPayload {
  url?: string;
  rawText?: string;
  uploadPath?: string;
  filename?: string;
  notes?: string;
  glutenFree?: GlutenFreeJobPayload;
  retryCount?: number;
}

export interface ExtractionJobRecord {
  id: string;
  householdId: string;
  userId: string;
  sourceType: string;
  sourceLabel: string;
  payloadJson: string;
  status: string;
  stage: string;
  percent: number;
  message: string;
  tokensGenerated: number;
  model: string | null;
  resultJson: string | null;
  error: string | null;
  createdAt: Date;
  startedAt: Date | null;
  completedAt: Date | null;
  updatedAt: Date;
}

export interface ExtractionJobSummary {
  id: string;
  sourceType: ExtractionJobSourceType;
  sourceLabel: string;
  status: ExtractionJobStatus;
  stage: string;
  percent: number;
  message: string;
  tokensGenerated: number;
  model: string | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  queuePosition?: number;
  recipeTitle?: string;
  ingredientCount?: number;
  stepCount?: number;
  extractor?: string;
  sourceUrl?: string | null;
}

export interface JobRunnerStore {
  recoverStaleRunningJobs: (errorMsg: string, now: Date) => Promise<number>;
  pruneOldTerminalJobs: (cutoff: Date) => Promise<number>;
  listActiveUploadPaths: () => Promise<string[]>;
  claimNextQueuedJob: (
    now: Date,
    lane?: ExtractionJobLane,
  ) => Promise<ExtractionJobRecord | null>;
  updateJobProgress: (
    jobId: string,
    patch: {
      stage: string;
      percent: number;
      message: string;
      tokensGenerated?: number;
      model?: string;
    },
  ) => Promise<void>;
  finishJob: (
    jobId: string,
    patch: {
      status: ExtractionJobStatus;
      stage: string;
      percent: number;
      message: string;
      resultJson?: string | null;
      error?: string | null;
      completedAt: Date;
    },
  ) => Promise<void>;
  insertJob: (row: {
    id: string;
    householdId: string;
    userId: string;
    sourceType: ExtractionJobSourceType;
    sourceLabel: string;
    payloadJson: string;
  }) => Promise<ExtractionJobRecord>;
  getJobForHousehold: (
    jobId: string,
    householdId: string,
  ) => Promise<ExtractionJobRecord | null>;
  markJobCancelled: (jobId: string, now: Date) => Promise<void>;
  deleteJob: (jobId: string, householdId: string) => Promise<void>;
  requeueJob: (
    jobId: string,
    householdId: string,
  ) => Promise<ExtractionJobRecord | null>;
}

export interface JobRunnerDeps {
  store?: JobRunnerStore;
  runExtractionPipelineFn?: typeof runExtractionPipeline;
  runUploadedMediaPipelineFn?: typeof runUploadedMediaPipeline;
  refineGlutenFreeStepsFn?: typeof refineGlutenFreeSteps;
  sendPushFn?: (userId: string, payload: PushNotificationPayload) => Promise<void>;
  broadcastFn?: (householdId: string) => void;
  tmpUploadsDir?: string;
  progressThrottleMs?: number;
  networkRetryDelayMs?: number;
  fastLaneStaggerMs?: number;
}

interface RunnerGlobalState {
  fastActive: number;
  heavyActive: number;
  initialized: boolean;
  initPromise: Promise<void> | null;
  claimLock: Promise<void>;
  activeLanePromises: Set<Promise<void>>;
  activeControllers: Map<string, AbortController>;
  cancelledIds: Set<string>;
}

const globalForJobRunner = globalThis as unknown as {
  cleanplateJobRunner?: RunnerGlobalState;
};

const TERMINAL_STATUSES: ExtractionJobStatus[] = [
  'completed',
  'needs_manual_text',
  'failed',
  'cancelled',
];

const FAST_LANE_CONCURRENCY = 2;
const HEAVY_LANE_CONCURRENCY = 1;
const FORTY_EIGHT_HOURS_MS = 48 * 60 * 60 * 1000;
const DEFAULT_PROGRESS_THROTTLE_MS = 750;
const DEFAULT_JOB_NETWORK_RETRY_DELAY_MS = 500;
const DEFAULT_FAST_LANE_STAGGER_MS = 100;
const RESTART_ERROR_MESSAGE =
  'Interrupted by server restart. Tap Retry to run again.';
const HEAVY_VIDEO_HOST_REGEX =
  /(^|\.)(youtube\.com|youtu\.be|tiktok\.com|instagram\.com)$/i;

export function classifyJobLane(
  sourceType: string,
  payload: ExtractionJobPayload,
): ExtractionJobLane {
  if (sourceType === 'upload') return 'heavy';
  if (sourceType === 'url' && payload.url) {
    try {
      const host = new URL(payload.url).hostname.toLowerCase();
      if (HEAVY_VIDEO_HOST_REGEX.test(host)) {
        return 'heavy';
      }
    } catch {
      // Malformed URL falls into fast lane where validation will fail quickly
    }
  }
  return 'fast';
}

function getRunnerState(): RunnerGlobalState {
  if (!globalForJobRunner.cleanplateJobRunner) {
    globalForJobRunner.cleanplateJobRunner = {
      fastActive: 0,
      heavyActive: 0,
      initialized: false,
      initPromise: null,
      claimLock: Promise.resolve(),
      activeLanePromises: new Set(),
      activeControllers: new Map(),
      cancelledIds: new Set(),
    };
  }
  return globalForJobRunner.cleanplateJobRunner;
}

export function resetJobRunnerStateForTests(): void {
  const state = getRunnerState();
  for (const controller of state.activeControllers.values()) {
    controller.abort();
  }
  state.activeControllers.clear();
  state.cancelledIds.clear();
  state.activeLanePromises.clear();
  state.fastActive = 0;
  state.heavyActive = 0;
  state.initialized = false;
  state.initPromise = null;
  state.claimLock = Promise.resolve();
}

export function getTmpUploadsDir(): string {
  return path.join(getDataDir(), 'tmp-uploads');
}

export function buildSourceLabel(
  sourceType: ExtractionJobSourceType,
  payload: ExtractionJobPayload,
): string {
  if (sourceType === 'url') {
    return (payload.url || 'Recipe URL').trim().slice(0, 500);
  }
  if (sourceType === 'upload') {
    return (payload.filename || 'Uploaded media').trim().slice(0, 500);
  }
  if (sourceType === 'gluten_free') {
    return `Gluten-Free: ${payload.glutenFree?.title || 'Recipe'}`.slice(0, 500);
  }
  const firstLine = (payload.rawText || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  const excerpt = firstLine || 'Pasted recipe text';
  return excerpt.length > 120 ? `${excerpt.slice(0, 117)}…` : excerpt;
}

export function parseJobPayload(payloadJson: string): ExtractionJobPayload {
  try {
    return JSON.parse(payloadJson) as ExtractionJobPayload;
  } catch {
    return {};
  }
}

export function parseJobResult(
  resultJson: string | null,
): ExtractionResult | GlutenFreeJobResult | null {
  if (!resultJson) return null;
  try {
    return JSON.parse(resultJson) as ExtractionResult | GlutenFreeJobResult;
  } catch {
    return null;
  }
}

function isGlutenFreeJobResult(
  result: ExtractionResult | GlutenFreeJobResult,
): result is GlutenFreeJobResult {
  return result.sourceType === 'gluten_free';
}

export function toJobSummary(
  row: ExtractionJobRecord,
  queuePosition?: number,
): ExtractionJobSummary {
  const parsedPayload = parseJobPayload(row.payloadJson);
  const parsedResult = parseJobResult(row.resultJson);
  const summary: ExtractionJobSummary = {
    id: row.id,
    sourceType: row.sourceType as ExtractionJobSourceType,
    sourceLabel: row.sourceLabel,
    status: row.status as ExtractionJobStatus,
    stage: row.stage,
    percent: row.percent,
    message: row.message,
    tokensGenerated: row.tokensGenerated,
    model: row.model,
    error: row.error,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    updatedAt: row.updatedAt.toISOString(),
  };

  if (queuePosition !== undefined) {
    summary.queuePosition = queuePosition;
  }

  if (row.sourceType === 'url' && parsedPayload.url) {
    summary.sourceUrl = parsedPayload.url;
  }

  if (parsedResult) {
    if (isGlutenFreeJobResult(parsedResult)) {
      summary.extractor = parsedResult.extractor;
      summary.stepCount = parsedResult.stepNotes?.length ?? 0;
    } else {
      summary.sourceUrl = parsedResult.sourceUrl ?? summary.sourceUrl ?? null;
      if (parsedResult.status === 'ok') {
        summary.recipeTitle = parsedResult.recipe.title;
        summary.ingredientCount = parsedResult.recipe.ingredients.length;
        summary.stepCount = parsedResult.recipe.steps.length;
        summary.extractor = parsedResult.extractor;
      }
    }
  }

  return summary;
}

function createDrizzleJobStore(): JobRunnerStore {
  return {
    async recoverStaleRunningJobs(errorMsg, now) {
      const staleRows = await db
        .select({
          id: extractionJobs.id,
          householdId: extractionJobs.householdId,
          payloadJson: extractionJobs.payloadJson,
        })
        .from(extractionJobs)
        .where(eq(extractionJobs.status, 'running'));

      if (staleRows.length === 0) return 0;

      const notifiedHouseholds = new Set<string>();
      for (const row of staleRows) {
        const payload = parseJobPayload(row.payloadJson);
        const retryCount = payload.retryCount ?? 0;

        if (retryCount < 1) {
          const updatedPayload: ExtractionJobPayload = {
            ...payload,
            retryCount: retryCount + 1,
          };
          await db
            .update(extractionJobs)
            .set({
              status: 'queued',
              stage: 'queued',
              percent: 0,
              message: 'Re-queued after server restart…',
              payloadJson: JSON.stringify(updatedPayload),
              startedAt: null,
              completedAt: null,
              error: null,
            })
            .where(eq(extractionJobs.id, row.id));
        } else {
          await db
            .update(extractionJobs)
            .set({
              status: 'failed',
              stage: 'failed',
              message: errorMsg,
              error: errorMsg,
              completedAt: now,
            })
            .where(eq(extractionJobs.id, row.id));
        }

        if (!notifiedHouseholds.has(row.householdId)) {
          notifiedHouseholds.add(row.householdId);
          broadcastHouseholdEvent(row.householdId, 'extract_job_updated');
        }
      }

      return staleRows.length;
    },

    async pruneOldTerminalJobs(cutoff) {
      const oldRows = await db
        .select({ id: extractionJobs.id })
        .from(extractionJobs)
        .where(
          and(
            inArray(extractionJobs.status, TERMINAL_STATUSES),
            lt(extractionJobs.completedAt, cutoff),
          ),
        );

      if (oldRows.length === 0) return 0;

      await db.delete(extractionJobs).where(
        and(
          inArray(extractionJobs.status, TERMINAL_STATUSES),
          lt(extractionJobs.completedAt, cutoff),
        ),
      );
      return oldRows.length;
    },

    async listActiveUploadPaths() {
      const rows = await db
        .select({ payloadJson: extractionJobs.payloadJson })
        .from(extractionJobs)
        .where(inArray(extractionJobs.status, ['queued', 'running']));

      const paths: string[] = [];
      for (const row of rows) {
        const payload = parseJobPayload(row.payloadJson);
        if (payload.uploadPath) {
          paths.push(path.resolve(/*turbopackIgnore: true*/ payload.uploadPath));
        }
      }
      return paths;
    },

    async claimNextQueuedJob(now, lane) {
      const rows = await db
        .select()
        .from(extractionJobs)
        .where(eq(extractionJobs.status, 'queued'))
        .orderBy(asc(extractionJobs.createdAt))
        .limit(25);

      const next = lane
        ? rows.find(
            (r) =>
              classifyJobLane(r.sourceType, parseJobPayload(r.payloadJson)) ===
              lane,
          )
        : rows[0];

      if (!next) return null;

      await db
        .update(extractionJobs)
        .set({
          status: 'running',
          stage: 'starting',
          percent: 5,
          message:
            next.sourceType === 'gluten_free'
              ? 'Refining gluten-free steps…'
              : 'Starting extraction…',
          startedAt: now,
          error: null,
        })
        .where(
          and(eq(extractionJobs.id, next.id), eq(extractionJobs.status, 'queued')),
        );

      const claimed = await db
        .select()
        .from(extractionJobs)
        .where(eq(extractionJobs.id, next.id))
        .limit(1);

      return claimed[0] ?? null;
    },

    async updateJobProgress(jobId, patch) {
      await db
        .update(extractionJobs)
        .set({
          stage: patch.stage,
          percent: patch.percent,
          message: patch.message.slice(0, 500),
          ...(patch.tokensGenerated !== undefined
            ? { tokensGenerated: patch.tokensGenerated }
            : {}),
          ...(patch.model !== undefined ? { model: patch.model } : {}),
        })
        .where(
          and(eq(extractionJobs.id, jobId), eq(extractionJobs.status, 'running')),
        );
    },

    async finishJob(jobId, patch) {
      await db
        .update(extractionJobs)
        .set({
          status: patch.status,
          stage: patch.stage,
          percent: patch.percent,
          message: patch.message.slice(0, 500),
          resultJson: patch.resultJson ?? null,
          error: patch.error ?? null,
          completedAt: patch.completedAt,
        })
        .where(eq(extractionJobs.id, jobId));
    },

    async insertJob(row) {
      await db.insert(extractionJobs).values({
        id: row.id,
        householdId: row.householdId,
        userId: row.userId,
        sourceType: row.sourceType,
        sourceLabel: row.sourceLabel,
        payloadJson: row.payloadJson,
        status: 'queued',
        stage: 'queued',
        percent: 0,
        message: 'Queued...',
        tokensGenerated: 0,
      });

      const created = await db
        .select()
        .from(extractionJobs)
        .where(eq(extractionJobs.id, row.id))
        .limit(1);

      if (!created[0]) {
        throw new Error('Failed to insert extraction job');
      }
      return created[0];
    },

    async getJobForHousehold(jobId, householdId) {
      const rows = await db
        .select()
        .from(extractionJobs)
        .where(
          and(
            eq(extractionJobs.id, jobId),
            eq(extractionJobs.householdId, householdId),
          ),
        )
        .limit(1);
      return rows[0] ?? null;
    },

    async markJobCancelled(jobId, now) {
      await db
        .update(extractionJobs)
        .set({
          status: 'cancelled',
          stage: 'cancelled',
          message: 'Cancelled',
          completedAt: now,
        })
        .where(eq(extractionJobs.id, jobId));
    },

    async deleteJob(jobId, householdId) {
      await db
        .delete(extractionJobs)
        .where(
          and(
            eq(extractionJobs.id, jobId),
            eq(extractionJobs.householdId, householdId),
          ),
        );
    },

    async requeueJob(jobId, householdId) {
      await db
        .update(extractionJobs)
        .set({
          status: 'queued',
          stage: 'queued',
          percent: 0,
          message: 'Queued...',
          tokensGenerated: 0,
          model: null,
          resultJson: null,
          error: null,
          startedAt: null,
          completedAt: null,
        })
        .where(
          and(
            eq(extractionJobs.id, jobId),
            eq(extractionJobs.householdId, householdId),
          ),
        );

      const updated = await db
        .select()
        .from(extractionJobs)
        .where(
          and(
            eq(extractionJobs.id, jobId),
            eq(extractionJobs.householdId, householdId),
          ),
        )
        .limit(1);
      return updated[0] ?? null;
    },
  };
}

async function cleanupOrphanedTmpUploads(
  tmpDir: string,
  activeUploadPaths: string[],
): Promise<void> {
  const activeSet = new Set(activeUploadPaths.map((p) => path.resolve(p)));
  try {
    const entries = await fs.readdir(tmpDir);
    await Promise.all(
      entries.map(async (entry) => {
        const fullPath = path.resolve(tmpDir, entry);
        if (activeSet.has(fullPath)) return;
        await fs.unlink(fullPath).catch(() => undefined);
      }),
    );
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'ENOENT') {
      console.warn(
        '[extract/jobRunner] Failed to clean orphaned tmp-uploads:',
        err instanceof Error ? err.message : String(err),
      );
    }
  }
}

export async function recoverInterruptedJobs(
  deps?: JobRunnerDeps,
): Promise<void> {
  const store = deps?.store ?? createDrizzleJobStore();
  const now = new Date();
  const cutoff = new Date(now.getTime() - FORTY_EIGHT_HOURS_MS);

  try {
    const recovered = await store.recoverStaleRunningJobs(
      RESTART_ERROR_MESSAGE,
      now,
    );
    if (recovered > 0) {
      console.info(
        `[extract/jobRunner] Recovered ${recovered} interrupted running job(s).`,
      );
    }
  } catch (err) {
    console.warn(
      '[extract/jobRunner] Failed recovering stale running jobs:',
      err instanceof Error ? err.message : String(err),
    );
  }

  try {
    await store.pruneOldTerminalJobs(cutoff);
  } catch (err) {
    console.warn(
      '[extract/jobRunner] Failed pruning old terminal jobs:',
      err instanceof Error ? err.message : String(err),
    );
  }

  try {
    const activePaths = await store.listActiveUploadPaths();
    await cleanupOrphanedTmpUploads(
      deps?.tmpUploadsDir ?? getTmpUploadsDir(),
      activePaths,
    );
  } catch (err) {
    console.warn(
      '[extract/jobRunner] Failed checking active upload paths:',
      err instanceof Error ? err.message : String(err),
    );
  }
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function isTransientNetworkError(err: unknown): boolean {
  if (!(err instanceof Error) || isAbortError(err)) return false;
  const msg = `${err.message} ${formatNetworkError(err)}`.toLowerCase();
  return (
    msg.includes('fetch failed') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('econnrefused') ||
    msg.includes('epipe') ||
    msg.includes('enotfound') ||
    msg.includes('eai_again') ||
    msg.includes('socket hang up') ||
    msg.includes('und_err_connect_timeout') ||
    msg.includes('und_err_socket') ||
    msg.includes('network error') ||
    msg.includes('network connection failed')
  );
}

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  if (signal?.aborted) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function processSingleJob(
  job: ExtractionJobRecord,
  deps: JobRunnerDeps,
): Promise<void> {
  const state = getRunnerState();
  const store = deps.store ?? createDrizzleJobStore();
  const runPipeline = deps.runExtractionPipelineFn ?? runExtractionPipeline;
  const runUploadPipeline =
    deps.runUploadedMediaPipelineFn ?? runUploadedMediaPipeline;
  const sendPush = deps.sendPushFn ?? sendPushToUser;
  const broadcast =
    deps.broadcastFn ??
    ((householdId: string) =>
      broadcastHouseholdEvent(householdId, 'extract_job_updated'));
  const throttleMs = deps.progressThrottleMs ?? DEFAULT_PROGRESS_THROTTLE_MS;
  const networkRetryDelayMs =
    deps.networkRetryDelayMs ?? DEFAULT_JOB_NETWORK_RETRY_DELAY_MS;

  const controller = new AbortController();
  state.activeControllers.set(job.id, controller);
  broadcast(job.householdId);

  const payload = parseJobPayload(job.payloadJson);
  let lastProgressAt = 0;
  let lastStage = job.stage;
  let pendingProgressChain = Promise.resolve();

  const onProgress = (event: ExtractProgressEvent) => {
    if (controller.signal.aborted || state.cancelledIds.has(job.id)) return;
    const now = Date.now();
    const stageChanged = event.stage !== lastStage;
    if (!stageChanged && now - lastProgressAt < throttleMs) {
      return;
    }
    lastProgressAt = now;
    lastStage = event.stage;

    pendingProgressChain = pendingProgressChain
      .then(async () => {
        if (controller.signal.aborted || state.cancelledIds.has(job.id)) return;
        await store.updateJobProgress(job.id, {
          stage: event.stage,
          percent: event.percent,
          message: event.message,
          tokensGenerated: event.tokensGenerated,
          model: event.model,
        });
        broadcast(job.householdId);
      })
      .catch(() => undefined);
  };

  try {
    if (job.sourceType === 'gluten_free') {
      const gf = payload.glutenFree;
      if (!gf) {
        throw new Error('Gluten-free refinement payload is missing.');
      }
      const runGfRefine = deps.refineGlutenFreeStepsFn ?? refineGlutenFreeSteps;
      const startedAt = Date.now();
      onProgress({
        stage: 'ai_load',
        percent: 10,
        message: 'Evaluating gluten-free ratios, times & steps with local AI…',
        elapsedMs: 0,
      });

      const refined = await runGfRefine(
        {
          title: gf.title,
          prepMinutes: gf.prepMinutes ?? null,
          cookMinutes: gf.cookMinutes ?? null,
          ingredients: gf.ingredients,
          steps: gf.steps,
          changes: gf.changes,
        },
        {
          signal: controller.signal,
          onProgress: (info) => {
            onProgress({
              stage: info.phase === 'loading' ? 'ai_load' : 'ai_generate',
              percent:
                info.phase === 'loading'
                  ? 20
                  : Math.min(90, 25 + Math.round(info.tokensGenerated / 6)),
              message:
                info.phase === 'loading'
                  ? `Loading ${info.model}…`
                  : `Refining gluten-free ratios, times & steps (${info.tokensGenerated} tokens)…`,
              elapsedMs: info.elapsedMs,
              tokensGenerated: info.tokensGenerated,
              model: info.model,
            });
          },
          onValidating: () => {
            onProgress({
              stage: 'validate',
              percent: 95,
              message: 'Validating gluten-free ratios, times & steps…',
              elapsedMs: Date.now() - startedAt,
            });
          },
        },
      );

      await pendingProgressChain;
      if (controller.signal.aborted || state.cancelledIds.has(job.id)) {
        return;
      }

      const gfResult: GlutenFreeJobResult = {
        status: 'ok',
        extractor: 'ollama',
        sourceType: 'gluten_free',
        addedIngredients: refined.addedIngredients ?? [],
        ingredientAdjustments: refined.ingredientAdjustments ?? [],
        stepNotes: refined.stepNotes ?? [],
        ...(refined.prepMinutes !== undefined
          ? { prepMinutes: refined.prepMinutes }
          : {}),
        ...(refined.cookMinutes !== undefined
          ? { cookMinutes: refined.cookMinutes }
          : {}),
        adjustments: refined.adjustments ?? [],
        notes: refined.notes,
        recipeId: gf.recipeId ?? null,
      };

      await store.finishJob(job.id, {
        status: 'completed',
        stage: 'done',
        percent: 100,
        message: 'Gluten-free refinement ready',
        resultJson: JSON.stringify(gfResult),
        error: null,
        completedAt: new Date(),
      });
      broadcast(job.householdId);
      await sendPush(job.userId, {
        title: 'Gluten-Free Refinement Ready!',
        body: `Gluten-free ratios, times & steps for ${gf.title} are ready.`,
        url: gf.recipeId
          ? `/recipes/${gf.recipeId}/edit?gfJob=${job.id}`
          : `/import?job=${job.id}`,
        tag: `gf-${job.id}`,
      });
      return;
    }

    let result: ExtractionResult;
    if (job.sourceType === 'upload') {
      if (!payload.uploadPath) {
        throw new Error('Uploaded media file path is missing for this job.');
      }
      result = await runUploadPipeline(
        {
          filePath: payload.uploadPath,
          filename: payload.filename || job.sourceLabel,
          notes: payload.notes,
        },
        {
          signal: controller.signal,
          onProgress,
        },
      );
    } else {
      const executePipeline = () =>
        runPipeline(
          {
            url: payload.url,
            rawText: payload.rawText,
          },
          {
            signal: controller.signal,
            onProgress,
          },
        );

      try {
        result = await executePipeline();
      } catch (firstErr) {
        if (
          job.sourceType === 'url' &&
          isTransientNetworkError(firstErr) &&
          !controller.signal.aborted &&
          !state.cancelledIds.has(job.id)
        ) {
          console.warn(
            `[extract/jobRunner] Transient network error for job ${job.id} (${formatNetworkError(firstErr)}); retrying once…`,
          );
          onProgress({
            stage: 'fetch',
            percent: 12,
            message: 'Connection hiccup — retrying recipe fetch…',
            elapsedMs: 0,
          });
          await sleepWithAbort(networkRetryDelayMs, controller.signal);
          if (controller.signal.aborted || state.cancelledIds.has(job.id)) {
            return;
          }
          result = await executePipeline();
        } else {
          throw firstErr;
        }
      }
    }

    await pendingProgressChain;

    if (controller.signal.aborted || state.cancelledIds.has(job.id)) {
      return;
    }

    const completedAt = new Date();
    if (result.status === 'ok') {
      await store.finishJob(job.id, {
        status: 'completed',
        stage: 'done',
        percent: 100,
        message: 'Recipe ready to review',
        resultJson: JSON.stringify(result),
        error: null,
        completedAt,
      });
      broadcast(job.householdId);
      await sendPush(job.userId, {
        title: 'Recipe Ready!',
        body: `${result.recipe.title} is ready to review and save.`,
        url: `/import?job=${job.id}`,
        tag: `extract-${job.id}`,
      });
    } else {
      await store.finishJob(job.id, {
        status: 'needs_manual_text',
        stage: 'done',
        percent: 100,
        message: result.message,
        resultJson: JSON.stringify(result),
        error: result.message,
        completedAt,
      });
      broadcast(job.householdId);
      await sendPush(job.userId, {
        title: 'Recipe Needs Manual Text',
        body: result.message,
        url: `/import?job=${job.id}`,
        tag: `extract-${job.id}`,
      });
    }
  } catch (err) {
    await pendingProgressChain;

    if (
      controller.signal.aborted ||
      state.cancelledIds.has(job.id) ||
      isAbortError(err)
    ) {
      return;
    }

    const errorMessage =
      err instanceof Error
        ? formatNetworkError(err)
        : 'Recipe extraction failed';
    await store.finishJob(job.id, {
      status: 'failed',
      stage: 'failed',
      percent: 0,
      message: errorMessage,
      resultJson: null,
      error: errorMessage,
      completedAt: new Date(),
    });
    broadcast(job.householdId);
    await sendPush(job.userId, {
      title:
        job.sourceType === 'gluten_free'
          ? 'Gluten-Free Refinement Failed'
          : 'Recipe Import Failed',
      body: errorMessage,
      url: `/import?job=${job.id}`,
      tag: `extract-${job.id}`,
    });
  } finally {
    state.activeControllers.delete(job.id);
    state.cancelledIds.delete(job.id);
    if (payload.uploadPath) {
      await fs.unlink(payload.uploadPath).catch(() => undefined);
    }
  }
}

async function claimNextLocked(
  store: JobRunnerStore,
  lane: ExtractionJobLane,
): Promise<ExtractionJobRecord | null> {
  const state = getRunnerState();
  const nextClaim = state.claimLock.then(() =>
    store.claimNextQueuedJob(new Date(), lane),
  );
  state.claimLock = nextClaim.then(
    () => undefined,
    () => undefined,
  );
  return nextClaim;
}

function spawnLaneWorker(
  lane: ExtractionJobLane,
  store: JobRunnerStore,
  deps: JobRunnerDeps,
  initialDelayMs = 0,
): Promise<void> {
  const state = getRunnerState();
  if (lane === 'fast') {
    state.fastActive += 1;
  } else {
    state.heavyActive += 1;
  }

  const workerPromise = (async () => {
    try {
      if (initialDelayMs > 0) {
        await sleepWithAbort(initialDelayMs);
      }
      while (true) {
        const nextJob = await claimNextLocked(store, lane);
        if (!nextJob) break;
        await processSingleJob(nextJob, deps);
      }
    } catch (err) {
      console.error(
        `[extract/jobRunner] ${lane} lane worker error:`,
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      if (lane === 'fast') {
        state.fastActive = Math.max(0, state.fastActive - 1);
      } else {
        state.heavyActive = Math.max(0, state.heavyActive - 1);
      }
    }
  })();

  state.activeLanePromises.add(workerPromise);
  void workerPromise.finally(() => {
    state.activeLanePromises.delete(workerPromise);
  });
  return workerPromise;
}

export function kickJobRunner(deps: JobRunnerDeps = {}): Promise<void> {
  const state = getRunnerState();
  const store = deps.store ?? createDrizzleJobStore();
  const staggerMs = deps.fastLaneStaggerMs ?? DEFAULT_FAST_LANE_STAGGER_MS;

  return (async () => {
    if (!state.initialized) {
      if (!state.initPromise) {
        state.initPromise = recoverInterruptedJobs(deps)
          .catch(() => undefined)
          .finally(() => {
            state.initialized = true;
            state.initPromise = null;
          });
      }
      await state.initPromise;
    }

    const spawned: Promise<void>[] = [];
    while (state.fastActive < FAST_LANE_CONCURRENCY) {
      const delay = state.fastActive > 0 ? staggerMs : 0;
      spawned.push(spawnLaneWorker('fast', store, deps, delay));
    }
    while (state.heavyActive < HEAVY_LANE_CONCURRENCY) {
      spawned.push(spawnLaneWorker('heavy', store, deps, 0));
    }

    if (spawned.length > 0) {
      await Promise.all(spawned);
    }
  })();
}

export async function enqueueExtractionJob(
  params: {
    id?: string;
    householdId: string;
    userId: string;
    sourceType: ExtractionJobSourceType;
    payload: ExtractionJobPayload;
    sourceLabel?: string;
  },
  deps: JobRunnerDeps = {},
): Promise<ExtractionJobSummary> {
  const store = deps.store ?? createDrizzleJobStore();
  const broadcast =
    deps.broadcastFn ??
    ((householdId: string) =>
      broadcastHouseholdEvent(householdId, 'extract_job_updated'));

  const id = params.id ?? crypto.randomUUID();
  const sourceLabel =
    params.sourceLabel ?? buildSourceLabel(params.sourceType, params.payload);

  const inserted = await store.insertJob({
    id,
    householdId: params.householdId,
    userId: params.userId,
    sourceType: params.sourceType,
    sourceLabel,
    payloadJson: JSON.stringify(params.payload),
  });

  broadcast(params.householdId);
  void kickJobRunner(deps);

  return toJobSummary(inserted);
}

export async function cancelOrDismissJob(
  jobId: string,
  householdId: string,
  deps: JobRunnerDeps = {},
): Promise<{ action: 'cancelled' | 'removed' | 'dismissed' } | null> {
  const state = getRunnerState();
  const store = deps.store ?? createDrizzleJobStore();
  const broadcast =
    deps.broadcastFn ??
    ((hid: string) => broadcastHouseholdEvent(hid, 'extract_job_updated'));

  const job = await store.getJobForHousehold(jobId, householdId);
  if (!job) return null;

  const payload = parseJobPayload(job.payloadJson);

  if (job.status === 'running') {
    state.cancelledIds.add(job.id);
    await store.markJobCancelled(job.id, new Date());
    const controller = state.activeControllers.get(job.id);
    if (controller) {
      controller.abort();
    }
    broadcast(householdId);
    return { action: 'cancelled' };
  }

  await store.deleteJob(job.id, householdId);
  if (payload.uploadPath) {
    await fs.unlink(payload.uploadPath).catch(() => undefined);
  }
  broadcast(householdId);
  return { action: job.status === 'queued' ? 'removed' : 'dismissed' };
}

export async function retryExtractionJob(
  jobId: string,
  householdId: string,
  deps: JobRunnerDeps = {},
): Promise<
  | { ok: true; job: ExtractionJobSummary }
  | { ok: false; status: 400 | 404; error: string }
> {
  const store = deps.store ?? createDrizzleJobStore();
  const broadcast =
    deps.broadcastFn ??
    ((hid: string) => broadcastHouseholdEvent(hid, 'extract_job_updated'));

  const existing = await store.getJobForHousehold(jobId, householdId);
  if (!existing) {
    return { ok: false, status: 404, error: 'Extraction job not found' };
  }

  if (existing.status !== 'failed' && existing.status !== 'cancelled') {
    return {
      ok: false,
      status: 400,
      error: 'Only failed or cancelled jobs can be retried',
    };
  }

  if (existing.sourceType === 'upload') {
    return {
      ok: false,
      status: 400,
      error: 'Uploaded media files cannot be retried automatically. Please upload the file again.',
    };
  }

  const requeued = await store.requeueJob(jobId, householdId);
  if (!requeued) {
    return { ok: false, status: 404, error: 'Extraction job not found' };
  }

  broadcast(householdId);
  void kickJobRunner(deps);

  return { ok: true, job: toJobSummary(requeued) };
}
