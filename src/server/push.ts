import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import * as webpush from 'web-push';
import { db } from '@/db';
import { pushSubscriptions } from '@/db/schema';

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export interface PushNotificationPayload {
  title: string;
  body: string;
  url: string;
  tag?: string;
}

export interface StoredPushSubscription {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface VapidKeyOptions {
  dataDir?: string;
  env?: Record<string, string | undefined>;
  generateKeys?: () => { publicKey: string; privateKey: string };
}

export interface PushSendDeps {
  getKeys?: () => Promise<VapidKeys>;
  listSubscriptions?: (userId: string) => Promise<StoredPushSubscription[]>;
  deleteSubscription?: (id: string) => Promise<void>;
  setVapidDetails?: (
    subject: string,
    publicKey: string,
    privateKey: string,
  ) => void;
  sendNotification?: (
    subscription: webpush.PushSubscription,
    payload: string,
  ) => Promise<unknown>;
}

const globalForPush = globalThis as unknown as {
  cleanplateVapidCache?: Map<string, VapidKeys>;
};

function getVapidCache(): Map<string, VapidKeys> {
  if (!globalForPush.cleanplateVapidCache) {
    globalForPush.cleanplateVapidCache = new Map();
  }
  return globalForPush.cleanplateVapidCache;
}

export function resetVapidKeyCacheForTests(): void {
  globalForPush.cleanplateVapidCache?.clear();
}

export function getDataDir(env: Record<string, string | undefined> = process.env): string {
  const configured = env.DATA_DIR?.trim();
  return configured && configured.length > 0 ? configured : '/data';
}

export function hashEndpoint(endpoint: string): string {
  return crypto.createHash('sha256').update(endpoint).digest('hex');
}

export async function getOrCreateVapidKeys(
  options?: VapidKeyOptions,
): Promise<VapidKeys> {
  const env = options?.env ?? process.env;
  const subject = env.VAPID_SUBJECT?.trim() || 'mailto:cleanplate@localhost';
  const envPublic = env.VAPID_PUBLIC_KEY?.trim();
  const envPrivate = env.VAPID_PRIVATE_KEY?.trim();

  if (envPublic && envPrivate) {
    return {
      publicKey: envPublic,
      privateKey: envPrivate,
      subject,
    };
  }

  const dataDir = options?.dataDir ?? getDataDir(env);
  const vapidPath = path.join(/*turbopackIgnore: true*/ dataDir, 'vapid.json');
  const cache = getVapidCache();
  const cached = cache.get(vapidPath);
  if (cached) {
    return { ...cached, subject };
  }

  try {
    const raw = await fs.readFile(vapidPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<VapidKeys>;
    if (
      typeof parsed.publicKey === 'string' &&
      parsed.publicKey.length > 0 &&
      typeof parsed.privateKey === 'string' &&
      parsed.privateKey.length > 0
    ) {
      const loaded: VapidKeys = {
        publicKey: parsed.publicKey,
        privateKey: parsed.privateKey,
        subject: parsed.subject || subject,
      };
      cache.set(vapidPath, loaded);
      return { ...loaded, subject };
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code && code !== 'ENOENT') {
      console.warn(
        `[push] Failed reading ${vapidPath}, will attempt to regenerate:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  const generated = (options?.generateKeys ?? webpush.generateVAPIDKeys)();
  const keys: VapidKeys = {
    publicKey: generated.publicKey,
    privateKey: generated.privateKey,
    subject,
  };

  await fs.mkdir(path.dirname(vapidPath), { recursive: true });
  const tmpPath = `${vapidPath}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(
    tmpPath,
    JSON.stringify(
      {
        publicKey: keys.publicKey,
        privateKey: keys.privateKey,
        subject: keys.subject,
      },
      null,
      2,
    ),
    { encoding: 'utf8', mode: 0o600 },
  );
  await fs.rename(tmpPath, vapidPath);

  cache.set(vapidPath, keys);
  return keys;
}

function extractStatusCode(err: unknown): number | undefined {
  if (typeof err === 'object' && err !== null && 'statusCode' in err) {
    const code = (err as { statusCode?: unknown }).statusCode;
    return typeof code === 'number' ? code : undefined;
  }
  return undefined;
}

export async function sendPushToUser(
  userId: string,
  payload: PushNotificationPayload,
  deps?: PushSendDeps,
): Promise<void> {
  const listSubscriptions =
    deps?.listSubscriptions ??
    (async (uid: string): Promise<StoredPushSubscription[]> => {
      return db
        .select({
          id: pushSubscriptions.id,
          endpoint: pushSubscriptions.endpoint,
          p256dh: pushSubscriptions.p256dh,
          auth: pushSubscriptions.auth,
        })
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.userId, uid));
    });

  const deleteSubscription =
    deps?.deleteSubscription ??
    (async (id: string) => {
      await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, id));
    });

  let subscriptions: StoredPushSubscription[];
  try {
    subscriptions = await listSubscriptions(userId);
  } catch (err) {
    console.warn(
      '[push] Failed to load push subscriptions:',
      err instanceof Error ? err.message : String(err),
    );
    return;
  }

  if (subscriptions.length === 0) {
    return;
  }

  let keys: VapidKeys;
  try {
    keys = await (deps?.getKeys ?? getOrCreateVapidKeys)();
  } catch (err) {
    console.warn(
      '[push] Failed to load VAPID keys:',
      err instanceof Error ? err.message : String(err),
    );
    return;
  }

  const setVapidDetails =
    deps?.setVapidDetails ??
    ((s: string, pub: string, priv: string) => {
      webpush.setVapidDetails(s, pub, priv);
    });

  const sendNotification =
    deps?.sendNotification ??
    ((sub: webpush.PushSubscription, body: string) =>
      webpush.sendNotification(sub, body));

  try {
    setVapidDetails(keys.subject, keys.publicKey, keys.privateKey);
  } catch (err) {
    console.warn(
      '[push] Failed to configure VAPID details:',
      err instanceof Error ? err.message : String(err),
    );
    return;
  }

  const serializedPayload = JSON.stringify(payload);

  const results = await Promise.allSettled(
    subscriptions.map(async (sub) => {
      try {
        await sendNotification(
          {
            endpoint: sub.endpoint,
            keys: {
              p256dh: sub.p256dh,
              auth: sub.auth,
            },
          },
          serializedPayload,
        );
      } catch (err) {
        const statusCode = extractStatusCode(err);
        if (statusCode === 404 || statusCode === 410) {
          await deleteSubscription(sub.id).catch((delErr: unknown) => {
            console.warn(
              `[push] Failed to prune dead subscription ${sub.id}:`,
              delErr instanceof Error ? delErr.message : String(delErr),
            );
          });
          return;
        }
        console.warn(
          `[push] Non-fatal error sending notification to subscription ${sub.id} (status=${statusCode ?? 'unknown'}):`,
          err instanceof Error ? err.message : String(err),
        );
      }
    }),
  );

  for (const r of results) {
    if (r.status === 'rejected') {
      console.warn('[push] Unexpected push delivery rejection:', r.reason);
    }
  }
}
