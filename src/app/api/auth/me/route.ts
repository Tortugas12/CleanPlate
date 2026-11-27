import { NextResponse } from 'next/server';
import { getSessionUser } from '@/server/auth';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ user: null }, { status: 401 });
    }
    return NextResponse.json({ user });
  } catch (err) {
    console.error('[auth/me] error:', err);
    return NextResponse.json(
      { error: 'Unable to verify session' },
      { status: 500 },
    );
  }
}
