import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { db } from '@/db';
import { extractionJobs } from '@/db/schema';
import { requireAuth } from '@/server/auth';
import {
  cancelOrDismissJob,
  parseJobResult,
  toJobSummary,
} from '@/server/extract/jobRunner';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const { id } = await context.params;
  const rows = await db
    .select()
    .from(extractionJobs)
    .where(
      and(
        eq(extractionJobs.id, id),
        eq(extractionJobs.householdId, auth.user.householdId),
      ),
    )
    .limit(1);

  const row = rows[0];
  if (!row) {
    return NextResponse.json({ error: 'Extraction job not found' }, { status: 404 });
  }

  return NextResponse.json({
    job: toJobSummary(row),
    result: parseJobResult(row.resultJson),
  });
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const { id } = await context.params;
  const result = await cancelOrDismissJob(id, auth.user.householdId);
  if (!result) {
    return NextResponse.json({ error: 'Extraction job not found' }, { status: 404 });
  }

  return NextResponse.json({ ok: true, action: result.action });
}
