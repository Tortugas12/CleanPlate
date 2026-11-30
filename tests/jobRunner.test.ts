import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ExtractedRecipeDraft } from '@/domain/jsonld';
import {
  cancelOrDismissJob,
  enqueueExtractionJob,
  kickJobRunner,
  recoverInterruptedJobs,
  resetJobRunnerStateForTests,
  type ExtractionJobRecord,
  type JobRunnerDeps,
  type JobRunnerStore,
} from '@/server/extract/jobRunner';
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
          row.status = 'failed';
          row.stage = 'failed';
          row.message = errorMsg;
          row.error = errorMsg;
          row.completedAt = now;
          row.updatedAt = now;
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

    async claimNextQueuedJob(now) {
      const queued = Array.from(rows.values())
        .filter((r) => r.status === 'queued')
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      const next = queued[0];
      if (!next) return null;
      next.status = 'running';
      next.stage = 'starting';
      next.percent = 5;
      next.message = 'Starting extraction…';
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
  it('processes queued jobs strictly sequentially in FIFO order and sends push notifications', async () => {
    const { store, rows } = createInMemoryStore();
    const executionLog: string[] = [];
    let activeConcurrency = 0;
    let maxConcurrency = 0;
    const pushes: Array<{ userId: string; payload: PushNotificationPayload }> = [];

    const deps: JobRunnerDeps = {
      store,
      broadcastFn: () => undefined,
      sendPushFn: async (userId, payload) => {
        pushes.push({ userId, payload });
      },
      runExtractionPipelineFn: async (input) => {
        activeConcurrency += 1;
        maxConcurrency = Math.max(maxConcurrency, activeConcurrency);
        executionLog.push(`start:${input.url}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
        executionLog.push(`end:${input.url}`);
        activeConcurrency -= 1;
        return {
          status: 'ok',
          extractor: 'jsonld',
          sourceType: 'web',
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
      sourceLabel: 'https://example.com/1',
      payloadJson: JSON.stringify({ url: 'https://example.com/1' }),
    });
    await store.insertJob({
      id: 'job-2',
      householdId: 'hh-1',
      userId: 'u-1',
      sourceType: 'url',
      sourceLabel: 'https://example.com/2',
      payloadJson: JSON.stringify({ url: 'https://example.com/2' }),
    });

    await kickJobRunner(deps);

    expect(maxConcurrency).toBe(1);
    expect(executionLog).toEqual([
      'start:https://example.com/1',
      'end:https://example.com/1',
      'start:https://example.com/2',
      'end:https://example.com/2',
    ]);
    expect(rows.get('job-1')?.status).toBe('completed');
    expect(rows.get('job-2')?.status).toBe('completed');
    expect(pushes).toHaveLength(2);
    expect(pushes[0]?.payload.url).toBe('/import?job=job-1');
    expect(pushes[1]?.payload.url).toBe('/import?job=job-2');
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

  it('recovers stale running jobs as failed and cleans orphaned temp upload files on startup', async () => {
    const tmpDir = await makeTempDir();
    const activeFile = path.join(tmpDir, 'active-upload.mp4');
    const orphanFile = path.join(tmpDir, 'orphan-upload.mp4');
    await fs.writeFile(activeFile, 'active');
    await fs.writeFile(orphanFile, 'orphan');

    const now = new Date();
    const oldDate = new Date(now.getTime() - 72 * 60 * 60 * 1000);

    const { store, rows } = createInMemoryStore([
      {
        id: 'stale-running',
        householdId: 'hh-1',
        userId: 'u-1',
        sourceType: 'url',
        sourceLabel: 'https://example.com/interrupted',
        payloadJson: JSON.stringify({ url: 'https://example.com/interrupted' }),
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

    expect(rows.get('stale-running')?.status).toBe('failed');
    expect(rows.get('stale-running')?.error).toContain('Interrupted by server restart');
    expect(rows.has('old-completed')).toBe(false);

    // Active upload preserved; orphan cleaned up
    await expect(fs.access(activeFile)).resolves.toBeUndefined();
    await expect(fs.access(orphanFile)).rejects.toThrow();
  });

  it('enqueues a job and immediately returns a queued summary', async () => {
    const { store } = createInMemoryStore();
    const summary = await enqueueExtractionJob(
      {
        householdId: 'hh-1',
        userId: 'u-1',
        sourceType: 'text',
        payload: { rawText: 'Crispy Garlic Chicken\n2 tbsp olive oil' },
      },
      {
        store,
        broadcastFn: () => undefined,
        sendPushFn: async () => undefined,
        runExtractionPipelineFn: async () => ({
          status: 'ok',
          extractor: 'ollama',
          sourceType: 'manual',
          sourceUrl: null,
          recipe: makeDraft('Crispy Garlic Chicken'),
        }),
      },
    );

    expect(summary.sourceType).toBe('text');
    expect(summary.sourceLabel).toBe('Crispy Garlic Chicken');
    expect(summary.status).toBe('queued');
  });
});
