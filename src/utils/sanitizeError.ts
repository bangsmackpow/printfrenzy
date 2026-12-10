import { NextResponse } from 'next/server';
import { log } from '@/utils/logger';
import { generateTraceId } from '@/utils/trace';

/**
 * Logs an unexpected server error with a unique trace ID and stack snippet to Axiom,
 * returning a sanitized 500 JSON response without leaking internal D1/framework details.
 */
export async function sanitizeError(
  e: unknown,
  label: string,
  context: Record<string, unknown> = {}
): Promise<NextResponse> {
  const traceId = generateTraceId();
  const error = e instanceof Error ? e.message : String(e ?? 'Unknown error');
  const stack = e instanceof Error && e.stack ? e.stack.slice(0, 1200) : undefined;
  await log.error(label, { traceId, error, ...(stack ? { stack } : {}), ...context });
  return NextResponse.json({ error: 'Internal server error', traceId }, { status: 500 });
}
