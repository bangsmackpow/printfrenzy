"use client";

type ClientLogLevel = 'info' | 'warn' | 'error';

interface ClientLogEvent {
  level: ClientLogLevel;
  message: string;
  data?: Record<string, unknown>;
}

const FLUSH_MS = 800;
const MAX_BUFFER = 20;
const CLIENT_CAP_MAX = 25;
const CLIENT_CAP_WINDOW_MS = 60_000;

const buffer: ClientLogEvent[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let initialized = false;
let clientEventTimestamps: number[] = [];

function canEmitClientEvent(): boolean {
  const now = Date.now();
  clientEventTimestamps = clientEventTimestamps.filter((ts) => now - ts < CLIENT_CAP_WINDOW_MS);
  if (clientEventTimestamps.length >= CLIENT_CAP_MAX) return false;
  clientEventTimestamps.push(now);
  return true;
}

function safeStringify(obj: unknown): string {
  const seen = new WeakSet<object>();
  return JSON.stringify(obj, (_key, val: unknown) => {
    if (typeof val === 'object' && val !== null) {
      if (seen.has(val)) return '[Circular]';
      seen.add(val);
    }
    if (typeof val === 'bigint') return val.toString();
    return val;
  });
}

function enqueue(level: ClientLogLevel, message: string, data?: Record<string, unknown>) {
  if (typeof window === 'undefined') return;

  const pathname = window.location.pathname;
  const enriched: Record<string, unknown> = {
    pathname,
    ...(data ?? {}),
  };

  if (level === 'error') console.error(message, enriched);
  else if (level === 'warn') console.warn(message, enriched);
  else console.log(message, enriched);

  // Skip queueing server telemetry on unauthenticated /login or when rate-capped.
  if (pathname === '/login' || !canEmitClientEvent()) return;

  buffer.push({ level, message, data: enriched });

  if (buffer.length >= MAX_BUFFER) {
    void flush();
  } else if (!flushTimer) {
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void flush();
    }, FLUSH_MS);
  }
}

async function flush() {
  if (typeof window === 'undefined') return;
  if (buffer.length === 0) return;
  if (window.location.pathname === '/login') {
    buffer.length = 0;
    return;
  }

  const events = buffer.splice(0, buffer.length);
  try {
    const payload = safeStringify({ events });
    await fetch('/api/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
    });
  } catch {
    // Telemetry must never break the UI.
  }
}

/**
 * Registers global uncaught window error and unhandled rejection listeners once.
 * Safe to call multiple times across mounts.
 */
export function initClientTelemetry() {
  if (typeof window === 'undefined' || initialized) return;
  initialized = true;

  window.addEventListener('error', (event) => {
    enqueue('error', 'window_uncaught_error', {
      error: event.message || 'Script error',
      filename: event.filename || undefined,
      lineno: event.lineno || undefined,
      colno: event.colno || undefined,
      stack: event.error instanceof Error && event.error.stack ? event.error.stack.slice(0, 500) : undefined,
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    const message = reason instanceof Error ? reason.message : String(reason ?? 'Unhandled promise rejection');
    const stack = reason instanceof Error && reason.stack ? reason.stack.slice(0, 500) : undefined;
    enqueue('error', 'window_unhandled_rejection', { error: message, stack });
  });
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flush();
  });
  window.addEventListener('pagehide', () => {
    void flush();
  });
}

export const logClient = {
  info: (message: string, data?: Record<string, unknown>) => enqueue('info', message, data),
  warn: (message: string, data?: Record<string, unknown>) => enqueue('warn', message, data),
  error: (message: string, data?: Record<string, unknown>) => enqueue('error', message, data),
};
