import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { readBoundedBytes, safeFetch } from './http/safeFetch';

const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB

const IMAGE_MIME_TABLE = [
  { mime: 'image/jpeg', ext: '.jpg', aliases: ['image/jpg'] },
  { mime: 'image/png', ext: '.png', aliases: [] },
  { mime: 'image/webp', ext: '.webp', aliases: [] },
  { mime: 'image/avif', ext: '.avif', aliases: [] },
] as const;

const MIME_TO_EXT = new Map<string, string>();
const EXT_TO_MIME = new Map<string, string>();

for (const entry of IMAGE_MIME_TABLE) {
  MIME_TO_EXT.set(entry.mime, entry.ext);
  for (const alias of entry.aliases) {
    MIME_TO_EXT.set(alias, entry.ext);
  }
  EXT_TO_MIME.set(entry.ext, entry.mime);
}

export function getUploadsDir(): string {
  const dataDir = process.env.DATA_DIR || '/data';
  return path.resolve(dataDir, 'uploads');
}

/**
 * Downloads a remote recipe thumbnail once into /data/uploads so saved recipes
 * remain fast, offline-friendly, and self-contained on Unraid.
 */
export async function cacheRemoteImage(
  remoteUrl: string | null | undefined,
): Promise<string | null> {
  if (!remoteUrl || !remoteUrl.trim()) return null;

  const trimmedUrl = remoteUrl.trim();
  try {
    const { response: res } = await safeFetch(trimmedUrl, {
      timeoutMs: 10_000,
      headers: {
        Accept: 'image/avif,image/webp,image/png,image/jpeg,*/*',
      },
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      console.warn(
        `[images] Failed to download remote image (${res.status}): ${trimmedUrl}`,
      );
      return null;
    }

    const rawType = (res.headers.get('content-type') || '')
      .split(';')[0]
      ?.trim()
      .toLowerCase();
    const ext = rawType ? MIME_TO_EXT.get(rawType) : undefined;
    if (!ext) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }

    const bytes = await readBoundedBytes(res, MAX_IMAGE_BYTES);
    if (!bytes) {
      console.warn(
        `[images] Remote image empty or exceeds ${MAX_IMAGE_BYTES} bytes: ${trimmedUrl}`,
      );
      return null;
    }

    const uploadsDir = getUploadsDir();
    await fs.mkdir(uploadsDir, { recursive: true });

    const filename = `${crypto.randomUUID()}${ext}`;
    await fs.writeFile(path.join(uploadsDir, filename), Buffer.from(bytes));
    return filename;
  } catch (err) {
    console.warn(
      `[images] Error caching remote image (${trimmedUrl}):`,
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }
}

export function getMimeTypeForFilename(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  return EXT_TO_MIME.get(ext) ?? 'image/jpeg';
}

/**
 * Deletes a locally cached upload image if no recipes reference it in the database.
 */
export async function deleteLocalImageIfUnused(
  filename: string | null | undefined,
  options?: {
    uploadsDir?: string;
    countReferencesFn?: (safeName: string) => Promise<number>;
  },
): Promise<boolean> {
  if (!filename || !filename.trim()) return false;
  const safeName = path.basename(filename.trim());
  if (!safeName || safeName === '.' || safeName === '..') return false;

  try {
    let refCount: number;
    if (options?.countReferencesFn) {
      refCount = await options.countReferencesFn(safeName);
    } else {
      const [{ eq, sql }, { db }, { recipes }] = await Promise.all([
        import('drizzle-orm'),
        import('@/db'),
        import('@/db/schema'),
      ]);
      const rows = await db
        .select({ count: sql<number>`count(*)` })
        .from(recipes)
        .where(eq(recipes.imagePath, safeName));
      refCount = Number(rows[0]?.count ?? 0);
    }

    if (refCount > 0) return false;

    const targetPath = path.join(options?.uploadsDir ?? getUploadsDir(), safeName);
    await fs.unlink(targetPath);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'ENOENT') {
      console.warn(
        `[images] Failed to delete unused image (${safeName}):`,
        err instanceof Error ? err.message : String(err),
      );
    }
    return false;
  }
}
