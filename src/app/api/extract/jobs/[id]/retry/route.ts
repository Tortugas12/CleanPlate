import { NextResponse } from 'next/server';
import { requireAuth } from '@/server/auth';
import { retryExtractionJob } from '@/server/extract/jobRunner';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const { id } = await context.params;
  const outcome = await retryExtractionJob(id, auth.user.householdId);
  if (!outcome.ok) {
    return NextResponse.json({ error: outcome.error }, { status: outcome.status });
  }

  return NextResponse.json({ job: outcome.job }, { status: 202 });
}
