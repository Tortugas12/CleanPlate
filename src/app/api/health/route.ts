import { NextResponse } from 'next/server';
import { pingDatabase } from '@/db';

export const dynamic = 'force-dynamic';

async function checkOllama(): Promise<{
  reachable: boolean;
  model: string;
  modelAvailable: boolean;
}> {
  const baseUrl = (process.env.OLLAMA_BASE_URL || 'http://cleanplate-ollama:11434').replace(
    /\/+$/,
    '',
  );
  const targetModel = process.env.OLLAMA_MODEL || 'qwen2.5:3b';

  try {
    const res = await fetch(`${baseUrl}/api/tags`, {
      signal: AbortSignal.timeout(3000),
      cache: 'no-store',
    });
    if (!res.ok) {
      return { reachable: false, model: targetModel, modelAvailable: false };
    }
    const data = (await res.json()) as {
      models?: Array<{ name?: string; model?: string }>;
    };
    const names = (data.models ?? [])
      .map((m) => m.name || m.model || '')
      .filter(Boolean);
    const modelAvailable = names.some(
      (n) => n === targetModel || n.startsWith(`${targetModel}:`),
    );
    return { reachable: true, model: targetModel, modelAvailable };
  } catch {
    return { reachable: false, model: targetModel, modelAvailable: false };
  }
}

export async function GET() {
  const [dbOk, ollama] = await Promise.all([pingDatabase(), checkOllama()]);

  return NextResponse.json(
    {
      status: dbOk ? 'ok' : 'degraded',
      database: dbOk ? 'connected' : 'unreachable',
      ollama,
      timestamp: new Date().toISOString(),
    },
    { status: dbOk ? 200 : 503 },
  );
}
