import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from "@/utils/session";
import { log, LogEntry } from "@/utils/logger";
import { isRateLimited } from "@/utils/rateLimiter";

export const runtime = 'edge';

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
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const userEmail = user.email;

  const db = (process.env as unknown as { DB: D1Database }).DB;
  if (db) {
    const limited = await isRateLimited(db, req, "telemetry", 30, 60);
    if (limited) {
      return NextResponse.json({ error: "Too many telemetry requests" }, { status: 429 });
    }
  }

  let body: { events?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }

  const events = Array.isArray(body?.events) ? body.events : [];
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
    // Always enforce trusted identity fields last so client data cannot spoof them
    sanitized.client = true;
    sanitized.userEmail = userEmail;

    batch.push({ level, message, data: sanitized });
  }

  if (batch.length > 0) {
    await log.batch(batch);
  }

  return NextResponse.json({ success: true });
}