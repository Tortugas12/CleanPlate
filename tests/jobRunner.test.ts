import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ExtractedRecipeDraft } from '@/domain/jsonld';
import {
  cancelOrDismissJob,
  classifyJobLane,
  enqueueExtractionJob,
  kickJobRunner,
  parseJobPayload,
  recoverInterruptedJobs,
  resetJobRunnerStateForTests,
  toJobSummary,
  type ExtractionJobRecord,
  type JobRunnerDeps,
  type JobRunnerStore,
} from '@/server/extract/jobRunner';
import { deleteLocalImageIfUnused } from '@/server/images';
import type { PushNotificationPayload } from '@/server/push';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cleanplate-jobs-test-'));
  tempDirs.push(dir);
  return dir;
}

function makeDraft(title: string): ExtractedRecipeDraft {
  return {
    title,
    servings: 4,
    prepMinutes: 10,
    cookMinutes: 20,
    ingredients: [
      {
        id: 'ing-1',
        name: 'garlic',
        quantity: 2,
        unit: 'cloves',
        notes: null,
        aisle: 'Produce',
      },
    ],
    steps: [{ id: 'step-1', order: 1, text: 'Cook garlic in olive oil.' }],
    tags: ['quick'],
    notes: null,
    remoteImageUrl: null,
  };
}

function createInMemoryStore(initialRows: ExtractionJobRecord[] = []): {
  store: JobRunnerStore;
  rows: Map<string, ExtractionJobRecord>;
} {
  const rows = new Map<string, ExtractionJobRecord>();
  for (const r of initialRows) {
    rows.set(r.id, { ...r });
  }

  let seq = 0;

  const store: JobRunnerStore = {
    async recoverStaleRunningJobs(errorMsg, now) {
      let count = 0;
      for (const row of rows.values()) {
        if (row.status === 'running') {
          const payload = parseJobPayload(row.payloadJson);
          const retryCount = payload.retryCount ?? 0;
          if (retryCount < 1) {
            row.status = 'queued';
            row.stage = 'queued';
            row.percent = 0;
            row.message = 'Re-queued after server restart…';
            row.payloadJson = JSON.stringify({
              ...payload,
              retryCount: retryCount + 1,
            });
            row.startedAt = null;
            row.completedAt = null;
            row.error = null;
            row.updatedAt = now;
          } else {
            row.status = 'failed';
            row.stage = 'failed';
            row.message = errorMsg;
            row.error = errorMsg;
            row.completedAt = now;
            row.updatedAt = now;
          }
          count += 1;
        }
      }
      return count;
    },

    async pruneOldTerminalJobs(cutoff) {
      let count = 0;
      for (const [id, row] of rows.entries()) {
        if (
          ['completed', 'needs_manual_text', 'failed', 'cancelled'].includes(
            row.status,
          ) &&
          row.completedAt &&
          row.completedAt < cutoff
        ) {
          rows.delete(id);
          count += 1;
        }
      }
      return count;
    },

    async listActiveUploadPaths() {
      const paths: string[] = [];
      for (const row of rows.values()) {
        if (row.status === 'queued' || row.status === 'running') {
          const parsed = JSON.parse(row.payloadJson) as { uploadPath?: string };
          if (parsed.uploadPath) paths.push(parsed.uploadPath);
        }
      }
      return paths;
    },

    async claimNextQueuedJob(now, lane) {
      const queued = Array.from(rows.values())
        .filter((r) => {
          if (r.status !== 'queued') return false;
          if (!lane) return true;
          return classifyJobLane(r.sourceType, parseJobPayload(r.payloadJson)) === lane;
        })
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      const next = queued[0];
      if (!next) return null;
      next.status = 'running';
      next.stage = 'starting';
      next.percent = 5;
      next.message =
        next.sourceType === 'gluten_free'
          ? 'Refining gluten-free steps…'
          : 'Starting extraction…';
      next.startedAt = now;
      next.updatedAt = now;
      return { ...next };
    },

    async updateJobProgress(jobId, patch) {
      const row = rows.get(jobId);
      if (!row || row.status !== 'running') return;
      row.stage = patch.stage;
      row.percent = patch.percent;
      row.message = patch.message;
      if (patch.tokensGenerated !== undefined) {
        row.tokensGenerated = patch.tokensGenerated;
      }
      if (patch.model !== undefined) {
        row.model = patch.model;
      }
      row.updatedAt = new Date();
    },

    async finishJob(jobId, patch) {
      const row = rows.get(jobId);
      if (!row) return;
      row.status = patch.status;
      row.stage = patch.stage;
      row.percent = patch.percent;
      row.message = patch.message;
      row.resultJson = patch.resultJson ?? null;
      row.error = patch.error ?? null;
      row.completedAt = patch.completedAt;
      row.updatedAt = patch.completedAt;
    },

    async insertJob(input) {
      seq += 1;
      const now = new Date(Date.now() + seq);
      const record: ExtractionJobRecord = {
        id: input.id,
        householdId: input.householdId,
        userId: input.userId,
        sourceType: input.sourceType,
        sourceLabel: input.sourceLabel,
        payloadJson: input.payloadJson,
        status: 'queued',
        stage: 'queued',
        percent: 0,
        message: 'Queued...',
        tokensGenerated: 0,
        model: null,
        resultJson: null,
        error: null,
        createdAt: now,
        startedAt: null,
        completedAt: null,
        updatedAt: now,
      };
      rows.set(record.id, record);
      return { ...record };
    },

    async getJobForHousehold(jobId, householdId) {
      const row = rows.get(jobId);
      if (!row || row.householdId !== householdId) return null;
      return { ...row };
    },

    async markJobCancelled(jobId, now) {
      const row = rows.get(jobId);
      if (!row) return;
      row.status = 'cancelled';
      row.stage = 'cancelled';
      row.message = 'Cancelled';
      row.completedAt = now;
      row.updatedAt = now;
    },

    async deleteJob(jobId, householdId) {
      const row = rows.get(jobId);
      if (row && row.householdId === householdId) {
        rows.delete(jobId);
      }
    },

    async requeueJob(jobId, householdId) {
      const row = rows.get(jobId);
      if (!row || row.householdId !== householdId) return null;
      row.status = 'queued';
      row.stage = 'queued';
      row.percent = 0;
      row.message = 'Queued...';
      row.tokensGenerated = 0;
      row.model = null;
      row.resultJson = null;
      row.error = null;
      row.startedAt = null;
      row.completedAt = null;
      row.updatedAt = new Date();
      return { ...row };
    },
  };

  return { store, rows };
}

afterEach(async () => {
  resetJobRunnerStateForTests();
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe('Background extraction jobRunner', () => {
  it('processes heavy video jobs strictly sequentially in FIFO order and sends push notifications', async () => {
    const { store, rows } = createInMemoryStore();
    const executionLog: string[] = [];
    let activeHeavyConcurrency = 0;
    let maxHeavyConcurrency = 0;
    const pushes: Array<{ userId: string; payload: PushNotificationPayload }> = [];

    const deps: JobRunnerDeps = {
      store,
      broadcastFn: () => undefined,
      sendPushFn: async (userId, payload) => {
        pushes.push({ userId, payload });
      },
      runExtractionPipelineFn: async (input) => {
        activeHeavyConcurrency += 1;
        maxHeavyConcurrency = Math.max(maxHeavyConcurrency, activeHeavyConcurrency);
        executionLog.push(`start:${input.url}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
        executionLog.push(`end:${input.url}`);
        activeHeavyConcurrency -= 1;
        return {
          status: 'ok',
          extractor: 'ytdlp+ollama',
          sourceType: 'youtube',
          sourceUrl: input.url ?? null,
          recipe: makeDraft(`Recipe for ${input.url}`),
        };
      },
    };

    await store.insertJob({
      id: 'job-1',
      householdId: 'hh-1',
      userId: 'u-1',
      sourceType: 'url',
      sourceLabel: 'https://www.youtube.com/watch?v=1',
      payloadJson: JSON.stringify({ url: 'https://www.youtube.com/watch?v=1' }),
    });
    await store.insertJob({
      id: 'job-2',
      householdId: 'hh-1',
      userId: 'u-1',
      sourceType: 'url',
      sourceLabel: 'https://www.youtube.com/watch?v=2',
      payloadJson: JSON.stringify({ url: 'https://www.youtube.com/watch?v=2' }),
    });

    await kickJobRunner(deps);

    expect(maxHeavyConcurrency).toBe(1);
    expect(executionLog).toEqual([
      'start:https://www.youtube.com/watch?v=1',
      'end:https://www.youtube.com/watch?v=1',
      'start:https://www.youtube.com/watch?v=2',
      'end:https://www.youtube.com/watch?v=2',
    ]);
    expect(rows.get('job-1')?.status).toBe('completed');
    expect(rows.get('job-2')?.status).toBe('completed');
    expect(pushes).toHaveLength(2);
    expect(pushes[0]?.payload.url).toBe('/import?job=job-1');
    expect(pushes[1]?.payload.url).toBe('/import?job=job-2');
  });

  it('runs fast web URL jobs concurrently while a heavy video/upload job is blocked', async () => {
    const { store, rows } = createInMemoryStore();
    let releaseHeavy!: () => void;
    const heavyGate = new Promise<void>((resolve) => {
      releaseHeavy = resolve;
    });
    let heavyStartedResolve!: () => void;
    const heavyStarted = new Promise<void>((resolve) => {
      heavyStartedResolve = resolve;
    });

    const completionOrder: string[] = [];

    const deps: JobRunnerDeps = {
      store,
      broadcastFn: () => undefined,
      sendPushFn: async () => undefined,
      runExtractionPipelineFn: async (input) => {
        if (input.url?.includes('tiktok.com')) {
          heavyStartedResolve();
          await heavyGate;
          completionOrder.push('heavy');
          return {
            status: 'ok',
            extractor: 'ytdlp+whisper+ollama',
            sourceType: 'tiktok',
            sourceUrl: input.url,
            recipe: makeDraft('TikTok Dish'),
          };
        }
        completionOrder.push('fast');
        return {
          status: 'ok',
          extractor: 'jsonld',
          sourceType: 'web',
          sourceUrl: input.url ?? null,
          recipe: makeDraft('Blog Dish'),
        };
      },
    };

    await store.insertJob({
      id: 'heavy-1',
      householdId: 'hh-1',
      userId: 'u-1',
      sourceType: 'url',
      sourceLabel: 'https://www.tiktok.com/@chef/video/1',
      payloadJson: JSON.stringify({ url: 'https://www.tiktok.com/@chef/video/1' }),
    });
    await store.insertJob({
      id: 'fast-1',
      householdId: 'hh-1',
      userId: 'u-1',
      sourceType: 'url',
      sourceLabel: 'https://preppykitchen.com/cake/',
      payloadJson: JSON.stringify({ url: 'https://preppykitchen.com/cake/' }),
    });

    const runPromise = kickJobRunner(deps);
    await heavyStarted;

    // Wait briefly for the fast lane to finish while heavy lane is still gated
    await new Promise((r) => setTimeout(r, 30));
    expect(rows.get('fast-1')?.status).toBe('completed');
    expect(rows.get('heavy-1')?.status).toBe('running');

    releaseHeavy();
    await runPromise;

    expect(rows.get('heavy-1')?.status).toBe('completed');
    expect(completionOrder).toEqual(['fast', 'heavy']);
  });

  it('aborts an actively running job on cancelOrDismissJob and keeps status cancelled', async () => {
    const { store, rows } = createInMemoryStore();
    const pushes: PushNotificationPayload[] = [];
    let signalWasAborted = false;
    let resolveStarted!: () => void;
    const jobStarted = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });

    const deps: JobRunnerDeps = {
      store,
      broadcastFn: () => undefined,
      sendPushFn: async (_uid, payload) => {
        pushes.push(payload);
      },
      runExtractionPipelineFn: async (_input, options) => {
        resolveStarted();
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => {
            signalWasAborted = true;
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      },
    };

    await store.insertJob({
      id: 'job-cancel',
      householdId: 'hh-1',
      userId: 'u-1',
      sourceType: 'url',
      sourceLabel: 'https://tiktok.com/@chef/video/1',
      payloadJson: JSON.stringify({ url: 'https://tiktok.com/@chef/video/1' }),
    });

    const runPromise = kickJobRunner(deps);
    await jobStarted;

    const cancelRes = await cancelOrDismissJob('job-cancel', 'hh-1', deps);
    await runPromise;

    expect(cancelRes).toEqual({ action: 'cancelled' });
    expect(signalWasAborted).toBe(true);
    expect(rows.get('job-cancel')?.status).toBe('cancelled');
    expect(pushes).toHaveLength(0);
  });

  it('auto-requeues interrupted running jobs once (retryCount 0 -> queued) and marks already-retried jobs failed', async () => {
    const tmpDir = await makeTempDir();
    const activeFile = path.join(tmpDir, 'active-upload.mp4');
    const orphanFile = path.join(tmpDir, 'orphan-upload.mp4');
    await fs.writeFile(activeFile, 'active');
    await fs.writeFile(orphanFile, 'orphan');

    const now = new Date();
    const oldDate = new Date(now.getTime() - 72 * 60 * 60 * 1000);

    const { store, rows } = createInMemoryStore([
      {
        id: 'stale-first-attempt',
        householdId: 'hh-1',
        userId: 'u-1',
        sourceType: 'url',
        sourceLabel: 'https://example.com/first-try',
        payloadJson: JSON.stringify({ url: 'https://example.com/first-try' }),
        status: 'running',
        stage: 'transcribe',
        percent: 30,
        message: 'Transcribing…',
        tokensGenerated: 0,
        model: null,
        resultJson: null,
        error: null,
        createdAt: now,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      },
      {
        id: 'stale-second-attempt',
        householdId: 'hh-1',
        userId: 'u-1',
        sourceType: 'url',
        sourceLabel: 'https://example.com/second-try',
        payloadJson: JSON.stringify({
          url: 'https://example.com/second-try',
          retryCount: 1,
        }),
        status: 'running',
        stage: 'ollama',
        percent: 50,
        message: 'Extracting…',
        tokensGenerated: 0,
        model: null,
        resultJson: null,
        error: null,
        createdAt: now,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      },
      {
        id: 'queued-upload',
        householdId: 'hh-1',
        userId: 'u-1',
        sourceType: 'upload',
        sourceLabel: 'active-upload.mp4',
        payloadJson: JSON.stringify({
          uploadPath: activeFile,
          filename: 'active-upload.mp4',
        }),
        status: 'queued',
        stage: 'queued',
        percent: 0,
        message: 'Queued...',
        tokensGenerated: 0,
        model: null,
        resultJson: null,
        error: null,
        createdAt: now,
        startedAt: null,
        completedAt: null,
        updatedAt: now,
      },
      {
        id: 'old-completed',
        householdId: 'hh-1',
        userId: 'u-1',
        sourceType: 'text',
        sourceLabel: 'Old recipe',
        payloadJson: JSON.stringify({ rawText: 'Old recipe' }),
        status: 'completed',
        stage: 'done',
        percent: 100,
        message: 'Done',
        tokensGenerated: 10,
        model: 'qwen2.5:3b',
        resultJson: null,
        error: null,
        createdAt: oldDate,
        startedAt: oldDate,
        completedAt: oldDate,
        updatedAt: oldDate,
      },
    ]);

    await recoverInterruptedJobs({ store, tmpUploadsDir: tmpDir });

    expect(rows.get('stale-first-attempt')?.status).toBe('queued');
    expect(
      parseJobPayload(rows.get('stale-first-attempt')!.payloadJson).retryCount,
    ).toBe(1);

    expect(rows.get('stale-second-attempt')?.status).toBe('failed');
    expect(rows.get('stale-second-attempt')?.error).toContain(
      'Interrupted by server restart',
    );
    expect(rows.has('old-completed')).toBe(false);

    // Active upload preserved; orphan cleaned up
    await expect(fs.access(activeFile)).resolves.toBeUndefined();
    await expect(fs.access(orphanFile)).rejects.toThrow();
  });

  it('executes gluten_free background jobs with progress, ratio/time adjustments, and push notifications', async () => {
    const { store, rows } = createInMemoryStore();
    const pushes: PushNotificationPayload[] = [];
    const stagesSeen: string[] = [];

    const origUpdate = store.updateJobProgress.bind(store);
    store.updateJobProgress = async (jobId, patch) => {
      stagesSeen.push(`${patch.stage}:${patch.percent}`);
      await origUpdate(jobId, patch);
    };

    const deps: JobRunnerDeps = {
      store,
      progressThrottleMs: 0,
      broadcastFn: () => undefined,
      sendPushFn: async (_uid, payload) => {
        pushes.push(payload);
      },
      refineGlutenFreeStepsFn: async (_input, options) => {
        options?.onProgress?.({
          phase: 'loading',
          tokensGenerated: 0,
          elapsedMs: 10,
          model: 'qwen2.5:3b',
        });
        options?.onProgress?.({
          phase: 'generating',
          tokensGenerated: 60,
          elapsedMs: 120,
          model: 'qwen2.5:3b',
        });
        options?.onValidating?.();
        return {
          addedIngredients: [
            {
              id: 'gf-add-1',
              quantity: 0.5,
              unit: 'tsp',
              name: 'xanthan gum',
              notes: 'Added for gluten-free binding',
              aisle: 'Other',
              isGfAddition: true,
            },
          ],
          ingredientAdjustments: [
            {
              id: 'ing-2',
              matchName: 'milk',
              gfQuantity: 1.25,
              gfNotes: 'extra 1/4 cup for GF hydration',
            },
          ],
          stepNotes: [
            {
              stepNumber: 1,
              note: 'Whisk in 1/2 tsp xanthan gum and let batter rest 15 minutes.',
            },
            {
              stepNumber: 2,
              note: 'Cook on medium-low heat until golden.',
            },
          ],
          prepMinutes: 25,
          cookMinutes: 15,
          adjustments: [
            'Added 1/2 tsp xanthan gum for GF structure',
            'Added 1/4 cup extra milk to account for GF flour absorption',
            'Increased prep time by 15 minutes for batter hydration rest',
          ],
          notes: 'Resting GF batter prevents grittiness.',
          model: 'qwen2.5:3b',
        };
      },
    };

    await store.insertJob({
      id: 'gf-1',
      householdId: 'hh-1',
      userId: 'u-1',
      sourceType: 'gluten_free',
      sourceLabel: 'Gluten-Free: Pancakes',
      payloadJson: JSON.stringify({
        glutenFree: {
          recipeId: '11111111-1111-1111-1111-111111111111',
          title: 'Pancakes',
          prepMinutes: 10,
          cookMinutes: 15,
          ingredients: [
            { id: 'ing-1', quantity: 1.25, unit: 'cup', name: 'GF 1-to-1 flour' },
            { id: 'ing-2', quantity: 1, unit: 'cup', name: 'milk' },
          ],
          steps: ['Whisk flour.', 'Cook.'],
          changes: [{ original: 'flour', replacement: 'GF 1-to-1 flour' }],
        },
      }),
    });

    await kickJobRunner(deps);

    const finished = rows.get('gf-1');
    expect(finished?.status).toBe('completed');
    expect(stagesSeen.some((s) => s.startsWith('ai_load:'))).toBe(true);
    expect(stagesSeen.some((s) => s.startsWith('ai_generate:'))).toBe(true);
    expect(stagesSeen.some((s) => s.startsWith('validate:'))).toBe(true);

    const parsedResult = JSON.parse(finished!.resultJson!) as {
      status: string;
      sourceType: string;
      addedIngredients: Array<{ id: string; name: string; isGfAddition: boolean }>;
      ingredientAdjustments: Array<{
        id?: string;
        matchName: string;
        gfQuantity?: number | null;
      }>;
      stepNotes: Array<{ stepNumber: number; note: string }>;
      prepMinutes?: number | null;
      cookMinutes?: number | null;
      adjustments: string[];
      notes: string | null;
      recipeId: string | null;
    };
    expect(parsedResult.status).toBe('ok');
    expect(parsedResult.sourceType).toBe('gluten_free');
    expect(parsedResult.addedIngredients).toHaveLength(1);
    expect(parsedResult.addedIngredients[0]?.isGfAddition).toBe(true);
    expect(parsedResult.ingredientAdjustments).toHaveLength(1);
    expect(parsedResult.stepNotes).toHaveLength(2);
    expect(parsedResult.prepMinutes).toBe(25);
    expect(parsedResult.cookMinutes).toBe(15);
    expect(parsedResult.adjustments).toHaveLength(3);
    expect(parsedResult.notes).toContain('grittiness');
    expect(pushes).toHaveLength(1);
    expect(pushes[0]?.title).toBe('Gluten-Free Refinement Ready!');
  });

  it('retries a url job once on transient fetch failed error and unwraps cause on persistent failure', async () => {
    const { store, rows } = createInMemoryStore();
    let attempts = 0;

    await store.insertJob({
      id: 'url-transient-1',
      householdId: 'hh-1',
      userId: 'u-1',
      sourceType: 'url',
      sourceLabel: 'https://example.com/flaky',
      payloadJson: JSON.stringify({ url: 'https://example.com/flaky' }),
    });

    await kickJobRunner({
      store,
      networkRetryDelayMs: 0,
      fastLaneStaggerMs: 0,
      broadcastFn: () => undefined,
      sendPushFn: async () => undefined,
      runExtractionPipelineFn: async () => {
        attempts += 1;
        if (attempts === 1) {
          const cause = Object.assign(new Error('read ECONNRESET'), {
            code: 'ECONNRESET',
          });
          throw new TypeError('fetch failed', { cause });
        }
        return {
          status: 'ok',
          extractor: 'jsonld',
          sourceType: 'web',
          sourceUrl: 'https://example.com/flaky',
          recipe: makeDraft('Recovered Flaky Recipe'),
        };
      },
    });

    expect(attempts).toBe(2);
    expect(rows.get('url-transient-1')?.status).toBe('completed');

    // Persistent failure must unwrap err.cause and never store bare "fetch failed"
    await store.insertJob({
      id: 'url-persistent-fail',
      householdId: 'hh-1',
      userId: 'u-1',
      sourceType: 'url',
      sourceLabel: 'https://example.com/down',
      payloadJson: JSON.stringify({ url: 'https://example.com/down' }),
    });

    await kickJobRunner({
      store,
      networkRetryDelayMs: 0,
      fastLaneStaggerMs: 0,
      broadcastFn: () => undefined,
      sendPushFn: async () => undefined,
      runExtractionPipelineFn: async () => {
        const cause = Object.assign(new Error('Connect Timeout Error'), {
          code: 'UND_ERR_CONNECT_TIMEOUT',
        });
        throw new TypeError('fetch failed', { cause });
      },
    });

    const failedRow = rows.get('url-persistent-fail');
    expect(failedRow?.status).toBe('failed');
    expect(failedRow?.error).toContain('UND_ERR_CONNECT_TIMEOUT');
    expect(failedRow?.error).not.toBe('fetch failed');
  });

  it('enqueues a url job and exposes sourceUrl on queued summary', async () => {
    const { store, rows } = createInMemoryStore();
    const summary = await enqueueExtractionJob(
      {
        id: 'url-job-1',
        householdId: 'hh-1',
        userId: 'u-1',
        sourceType: 'url',
        payload: { url: 'https://preppykitchen.com/chocolate-cake/' },
      },
      {
        store,
        broadcastFn: () => undefined,
        sendPushFn: async () => undefined,
        runExtractionPipelineFn: async () => ({
          status: 'ok',
          extractor: 'jsonld',
          sourceType: 'web',
          sourceUrl: 'https://preppykitchen.com/chocolate-cake/',
          recipe: makeDraft('Chocolate Cake'),
        }),
      },
    );

    expect(summary.sourceType).toBe('url');
    expect(summary.sourceUrl).toBe('https://preppykitchen.com/chocolate-cake/');
    expect(toJobSummary(rows.get('url-job-1')!).sourceUrl).toBe(
      'https://preppykitchen.com/chocolate-cake/',
    );
  });

  it('deletes orphaned local images only when unreferenced', async () => {
    const uploadsDir = await makeTempDir();
    const orphanPath = path.join(uploadsDir, 'orphan.jpg');
    const sharedPath = path.join(uploadsDir, 'shared.jpg');
    await fs.writeFile(orphanPath, 'img');
    await fs.writeFile(sharedPath, 'img');

    const deletedOrphan = await deleteLocalImageIfUnused('orphan.jpg', {
      uploadsDir,
      countReferencesFn: async () => 0,
    });
    expect(deletedOrphan).toBe(true);
    await expect(fs.access(orphanPath)).rejects.toThrow();

    const deletedShared = await deleteLocalImageIfUnused('shared.jpg', {
      uploadsDir,
      countReferencesFn: async () => 2,
    });
    expect(deletedShared).toBe(false);
    await expect(fs.access(sharedPath)).resolves.toBeUndefined();
  });
});
