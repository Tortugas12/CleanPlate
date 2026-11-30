import { NextResponse } from 'next/server';
import { requireAuth } from '@/server/auth';
import { getOrCreateVapidKeys } from '@/server/push';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const keys = await getOrCreateVapidKeys();
  return NextResponse.json({ publicKey: keys.publicKey });
}
