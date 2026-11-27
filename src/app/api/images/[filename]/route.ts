import fs from 'node:fs/promises';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { getMimeTypeForFilename, getUploadsDir } from '@/server/images';

export const dynamic = 'force-dynamic';

const SAFE_FILENAME_RE = /^[a-zA-Z0-9._-]+$/;

export async function GET(
  _request: Request,
  context: { params: Promise<{ filename: string }> },
) {
  const { filename } = await context.params;
  if (
    !filename ||
    !SAFE_FILENAME_RE.test(filename) ||
    filename.includes('..') ||
    filename.includes('/')
  ) {
    return NextResponse.json({ error: 'Invalid filename' }, { status: 400 });
  }

  const uploadsDir = getUploadsDir();
  const fullPath = path.join(uploadsDir, path.basename(filename));

  try {
    const data = await fs.readFile(fullPath);
    return new NextResponse(data, {
      status: 200,
      headers: {
        'Content-Type': getMimeTypeForFilename(filename),
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    });
  } catch {
    return NextResponse.json({ error: 'Image not found' }, { status: 404 });
  }
}
