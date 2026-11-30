import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getOrCreateVapidKeys,
  hashEndpoint,
  resetVapidKeyCacheForTests,
  sendPushToUser,
  type StoredPushSubscription,
} from '@/server/push';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cleanplate-push-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  resetVapidKeyCacheForTests();
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe('Web Push VAPID key persistence & delivery', () => {
  it('generates VAPID keys once, writes vapid.json, and never rotates existing keys on reload', async () => {
    const dir = await makeTempDir();
    let generateCount = 0;
    const generateKeys = () => {
      generateCount += 1;
      return {
        publicKey: `pub-key-${generateCount}`,
        privateKey: `priv-key-${generateCount}`,
      };
    };

    const first = await getOrCreateVapidKeys({
      dataDir: dir,
      env: {},
      generateKeys,
    });
    expect(first.publicKey).toBe('pub-key-1');
    expect(first.privateKey).toBe('priv-key-1');
    expect(first.subject).toBe('mailto:cleanplate@localhost');
    expect(generateCount).toBe(1);

    const stat = await fs.stat(path.join(dir, 'vapid.json'));
    expect(stat.mode & 0o777).toBe(0o600);

    // Simulate process restart by clearing in-memory cache
    resetVapidKeyCacheForTests();

    const second = await getOrCreateVapidKeys({
      dataDir: dir,
      env: {},
      generateKeys,
    });
    expect(second.publicKey).toBe('pub-key-1');
    expect(second.privateKey).toBe('priv-key-1');
    expect(generateCount).toBe(1);
  });

  it('prefers VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY env vars when both are set', async () => {
    const dir = await makeTempDir();
    const generateKeys = vi.fn();

    const keys = await getOrCreateVapidKeys({
      dataDir: dir,
      env: {
        VAPID_PUBLIC_KEY: 'env-pub',
        VAPID_PRIVATE_KEY: 'env-priv',
        VAPID_SUBJECT: 'mailto:chef@example.com',
      },
      generateKeys,
    });

    expect(keys).toEqual({
      publicKey: 'env-pub',
      privateKey: 'env-priv',
      subject: 'mailto:chef@example.com',
    });
    expect(generateKeys).not.toHaveBeenCalled();
  });

  it('prunes dead subscriptions on HTTP 404 and 410 while preserving healthy ones', async () => {
    const subs: StoredPushSubscription[] = [
      { id: 'sub-ok', endpoint: 'https://push.example/ok', p256dh: 'p1', auth: 'a1' },
      { id: 'sub-404', endpoint: 'https://push.example/404', p256dh: 'p2', auth: 'a2' },
      { id: 'sub-410', endpoint: 'https://push.example/410', p256dh: 'p3', auth: 'a3' },
      { id: 'sub-500', endpoint: 'https://push.example/500', p256dh: 'p4', auth: 'a4' },
    ];

    const deletedIds: string[] = [];
    const sentEndpoints: string[] = [];

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      await sendPushToUser(
        'user-1',
        {
          title: 'Recipe Ready!',
          body: 'Tacos ready to review.',
          url: '/import?job=123',
          tag: 'extract-123',
        },
        {
          getKeys: async () => ({
            publicKey: 'test-pub',
            privateKey: 'test-priv',
            subject: 'mailto:cleanplate@localhost',
          }),
          listSubscriptions: async () => subs,
          deleteSubscription: async (id) => {
            deletedIds.push(id);
          },
          setVapidDetails: vi.fn(),
          sendNotification: async (sub) => {
            sentEndpoints.push(sub.endpoint);
            if (sub.endpoint.endsWith('/404')) {
              throw Object.assign(new Error('Not Found'), { statusCode: 404 });
            }
            if (sub.endpoint.endsWith('/410')) {
              throw Object.assign(new Error('Gone'), { statusCode: 410 });
            }
            if (sub.endpoint.endsWith('/500')) {
              throw Object.assign(new Error('Server Error'), { statusCode: 500 });
            }
          },
        },
      );
    } finally {
      warnSpy.mockRestore();
    }

    expect(sentEndpoints).toHaveLength(4);
    expect(deletedIds.sort()).toEqual(['sub-404', 'sub-410']);
  });

  it('produces deterministic 64-char SHA-256 hex endpoint hashes', () => {
    const h1 = hashEndpoint('https://fcm.googleapis.com/fcm/send/abc');
    const h2 = hashEndpoint('https://fcm.googleapis.com/fcm/send/abc');
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
  });
});
