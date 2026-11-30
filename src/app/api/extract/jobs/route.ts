import { NextResponse } from 'next/server';
import { and, eq, gte, inArray, or } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import { extractionJobs, recipes } from '@/db/schema';
import { requireAuth } from '@/server/auth';
import { normalizeRecipeUrl } from '@/server/discover/search';
import {
  enqueueExtractionJob,
  kickJobRunner,
  toJobSummary,
  type ExtractionJobSummary,
} from '@/server/extract/jobRunner';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const FORTY_EIGHT_HOURS_MS = 48 * 60 * 60 * 1000;

const enqueueSchema = z
  .object({
    url: z.string().trim().max(2000).optional(),
    rawText: z.string().trim().max(30000).optional(),
  })
  .refine(
    (data) =>
      (typeof data.url === 'string' && data.url.length > 0) ||
      (typeof data.rawText === 'string' && data.rawText.length > 0),
    { message: 'Provide either a recipe URL or recipe text' },
  );

export async function GET() {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  void kickJobRunner();

  const cutoff = new Date(Date.now() - FORTY_EIGHT_HOURS_MS);
  const rows = await db
    .select()
    .from(extractionJobs)
    .where(
      and(
        eq(extractionJobs.householdId, auth.user.householdId),
        or(
          inArray(extractionJobs.status, ['running', 'queued']),
          gte(extractionJobs.completedAt, cutoff),
          gte(extractionJobs.updatedAt, cutoff),
        ),
      ),
    );

  const running = rows
    .filter((r) => r.status === 'running')
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

  const queued = rows
    .filter((r) => r.status === 'queued')
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

  const terminal = rows
    .filter((r) => r.status !== 'running' && r.status !== 'queued')
    .sort((a, b) => {
      const aTime = (a.completedAt ?? a.updatedAt).getTime();
      const bTime = (b.completedAt ?? b.updatedAt).getTime();
      return bTime - aTime;
    });

  const jobs: ExtractionJobSummary[] = [
    ...running.map((r) => toJobSummary(r)),
    ...queued.map((r, index) => toJobSummary(r, index + 1)),
    ...terminal.map((r) => toJobSummary(r)),
  ];

  return NextResponse.json({ jobs });
}

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const body: unknown = await request.json().catch(() => null);
  const parsed = enqueueSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid extraction request' },
      { status: 400 },
    );
  }

  const hasRawText = Boolean(parsed.data.rawText && parsed.data.rawText.length > 0);
  const sourceType = hasRawText ? 'text' : 'url';

  let duplicateRecipe: { id: string; title: string } | null = null;
  if (sourceType === 'url' && parsed.data.url) {
    const targetNormalized = normalizeRecipeUrl(parsed.data.url);
    if (targetNormalized) {
      const existingRows = await db
        .select({
          id: recipes.id,
          title: recipes.title,
          sourceUrl: recipes.sourceUrl,
        })
        .from(recipes)
        .where(eq(recipes.householdId, auth.user.householdId));

      for (const row of existingRows) {
        if (!row.sourceUrl) continue;
        if (normalizeRecipeUrl(row.sourceUrl) === targetNormalized) {
          duplicateRecipe = { id: row.id, title: row.title };
          break;
        }
      }
    }
  }

  const job = await enqueueExtractionJob({
    householdId: auth.user.householdId,
    userId: auth.user.id,
    sourceType,
    payload: {
      ...(parsed.data.url ? { url: parsed.data.url } : {}),
      ...(parsed.data.rawText ? { rawText: parsed.data.rawText } : {}),
    },
  });

  return NextResponse.json({ job, duplicateRecipe }, { status: 202 });
}
