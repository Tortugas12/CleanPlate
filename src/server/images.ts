import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { assertSafePublicUrl } from './extract/pipeline';

const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB

const CONTENT_TYPE_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/avif': '.avif',
};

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

  try {
    const safeUrl = await assertSafePublicUrl(remoteUrl.trim());
    const res = await fetch(safeUrl.toString(), {
      signal: AbortSignal.timeout(10_000),
      headers: {
        'User-Agent': 'CleanPlate/1.0',
      },
    });
    if (!res.ok) return null;

    const rawType = (res.headers.get('content-type') || '')
      .split(';')[0]
      ?.trim()
      .toLowerCase();
    const ext = rawType ? CONTENT_TYPE_EXT[rawType] : undefined;
    if (!ext) return null;

    const arrayBuffer = await res.arrayBuffer();
    if (arrayBuffer.byteLength === 0 || arrayBuffer.byteLength > MAX_IMAGE_BYTES) {
      return null;
    }

    const uploadsDir = getUploadsDir();
    await fs.mkdir(uploadsDir, { recursive: true });

    const filename = `${crypto.randomUUID()}${ext}`;
    await fs.writeFile(path.join(uploadsDir, filename), Buffer.from(arrayBuffer));
    return filename;
  } catch {
    return null;
  }
}

export function getMimeTypeForFilename(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.avif') return 'image/avif';
  return 'image/jpeg';
}
