import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from "@/utils/session";
import { log, LogEntry } from "@/utils/logger";
import { isRateLimited } from "@/utils/rateLimiter";
import { getDB } from "@/utils/cloudflare";
import { parseJsonBody, verifySameOrigin } from "@/utils/csrf";

const MAX_BODY_BYTES = 64 * 1024;
const MAX_EVENTS = 50;
const MAX_MESSAGE_LENGTH = 500;
const MAX_DATA_KEYS = 20;
const MAX_VALUE_LENGTH = 500;
const ALLOWED_LEVELS = ['info', 'warn', 'error'] as const;
const FORBIDDEN_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'client',
  'userEmail',
  'user',
  'level',
  'message',
  '_time',
  'project',
  'runtime',
  'env',
  'commit',
]);

export async function POST(req: NextRequest) {
  if (!verifySameOrigin(req)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const userEmail = user.email;

  const contentLength = Number(req.headers.get('content-length') || '0');
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Payload too large" }, { status: 413 });
  }

  try {
    const db = await getDB();
    if (db) {
      const limited = await isRateLimited(db, req, "telemetry", 30, 60, false, `user:${user.id}`);
      if (limited) {
        return NextResponse.json({ error: "Too many telemetry requests" }, { status: 429 });
      }
    }

    const parsed = await parseJsonBody<{ events?: unknown }>(req);
    if (!parsed.ok) return NextResponse.json({ error: "Invalid body" }, { status: 400 });

    const events = Array.isArray(parsed.data?.events) ? parsed.data.events : [];
    if (events.length === 0) return NextResponse.json({ error: "No events" }, { status: 400 });
    if (events.length > MAX_EVENTS) return NextResponse.json({ error: "Too many events" }, { status: 413 });

    const batch: LogEntry[] = [];
    for (const ev of events) {
      if (!ev || typeof ev !== 'object') continue;
      const record = ev as { level?: unknown; message?: unknown; data?: unknown };
      const level = ALLOWED_LEVELS.includes(record.level as typeof ALLOWED_LEVELS[number])
        ? record.level as typeof ALLOWED_LEVELS[number]
        : 'info';
      const message = typeof record.message === 'string'
        ? record.message.slice(0, MAX_MESSAGE_LENGTH)
        : 'Client telemetry event';

      const sanitized: Record<string, unknown> = {};
      if (record.data && typeof record.data === 'object' && !Array.isArray(record.data)) {
        const source = record.data as Record<string, unknown>;
        for (const key of Object.keys(source).slice(0, MAX_DATA_KEYS)) {
          if (FORBIDDEN_KEYS.has(key)) continue;
          const value = source[key];
          if (value === null || typeof value === 'number' || typeof value === 'boolean') {
            sanitized[key] = value;
          } else if (typeof value === 'string') {
            sanitized[key] = value.slice(0, MAX_VALUE_LENGTH);
          } else if (value !== undefined) {
            try {
              sanitized[key] = JSON.stringify(value).slice(0, MAX_VALUE_LENGTH);
            } catch {
              sanitized[key] = '[unserializable]';
            }
          }
        }
      }
      sanitized.client = true;
      sanitized.userEmail = userEmail;

      batch.push({ level, message, data: sanitized });
    }

    if (batch.length > 0) {
      await log.batch(batch);
    }

    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
