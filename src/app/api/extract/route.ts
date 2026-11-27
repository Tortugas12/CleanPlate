import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth } from '@/server/auth';
import { runExtractionPipeline } from '@/server/extract/pipeline';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const extractRequestSchema = z
  .object({
    url: z.string().trim().max(2000).optional(),
    rawText: z.string().trim().max(30000).optional(),
  })
  .refine(
    (d) => (d.url && d.url.length > 0) || (d.rawText && d.rawText.length > 0),
    { message: 'Provide a recipe link or paste recipe text' },
  );

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const body: unknown = await request.json();
    const parsed = extractRequestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid extraction request' },
        { status: 400 },
      );
    }

    const result = await runExtractionPipeline(parsed.data);
    return NextResponse.json(result);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Failed to extract recipe';
    const isClientError =
      message.includes('valid http') ||
      message.includes('not allowed') ||
      message.includes('private network') ||
      message.includes('Not enough recipe text');
    return NextResponse.json(
      { error: message },
      { status: isClientError ? 400 : 502 },
    );
  }
}
