import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import { pushSubscriptions } from '@/db/schema';
import { requireAuth } from '@/server/auth';
import { hashEndpoint } from '@/server/push';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const subscribeSchema = z.object({
  endpoint: z.string().url().max(2000),
  keys: z.object({
    p256dh: z.string().min(1).max(255),
    auth: z.string().min(1).max(255),
  }),
});

const unsubscribeSchema = z.object({
  endpoint: z.string().min(1).max(2000),
});

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const body: unknown = await request.json().catch(() => null);
  const parsed = subscribeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid push subscription' },
      { status: 400 },
    );
  }

  const endpointHash = hashEndpoint(parsed.data.endpoint);
  const userAgent = request.headers.get('user-agent')?.slice(0, 255) ?? null;

  await db
    .insert(pushSubscriptions)
    .values({
      id: crypto.randomUUID(),
      householdId: auth.user.householdId,
      userId: auth.user.id,
      endpoint: parsed.data.endpoint,
      endpointHash,
      p256dh: parsed.data.keys.p256dh,
      auth: parsed.data.keys.auth,
      userAgent,
    })
    .onDuplicateKeyUpdate({
      set: {
        householdId: auth.user.householdId,
        userId: auth.user.id,
        endpoint: parsed.data.endpoint,
        p256dh: parsed.data.keys.p256dh,
        auth: parsed.data.keys.auth,
        userAgent,
      },
    });

  return NextResponse.json({ ok: true }, { status: 201 });
}

export async function DELETE(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const body: unknown = await request.json().catch(() => null);
  const parsed = unsubscribeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid unsubscribe request' },
      { status: 400 },
    );
  }

  const endpointHash = hashEndpoint(parsed.data.endpoint);

  await db
    .delete(pushSubscriptions)
    .where(
      and(
        eq(pushSubscriptions.endpointHash, endpointHash),
        eq(pushSubscriptions.userId, auth.user.id),
      ),
    );

  return NextResponse.json({ ok: true });
}
