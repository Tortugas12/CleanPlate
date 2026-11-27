import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { users } from '@/db/schema';
import { requireAuth } from '@/server/auth';

export const dynamic = 'force-dynamic';

export async function GET() {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const members = await db
    .select({
      id: users.id,
      displayName: users.displayName,
      email: users.email,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.householdId, auth.user.householdId));

  return NextResponse.json({
    household: {
      id: auth.user.householdId,
      name: auth.user.householdName,
      inviteCode: auth.user.inviteCode,
      members,
    },
  });
}
