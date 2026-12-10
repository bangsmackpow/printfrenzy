"use client";

type ClientLogLevel = 'info' | 'warn' | 'error';

interface ClientLogEvent {
  level: ClientLogLevel;
  message: string;
  data?: Record<string, unknown>;
}

const FLUSH_MS = 800;
const MAX_BUFFER = 20;
const GLOBAL_CAP_MAX = 10;
const GLOBAL_CAP_WINDOW_MS = 60_000;

const buffer: ClientLogEvent[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let initialized = false;
let globalEventTimestamps: number[] = [];

function canCaptureGlobalEvent(): boolean {
  const now = Date.now();
  globalEventTimestamps = globalEventTimestamps.filter((ts) => now - ts < GLOBAL_CAP_WINDOW_MS);
  if (globalEventTimestamps.length >= GLOBAL_CAP_MAX) return false;
  globalEventTimestamps.push(now);
  return true;
}

function enqueue(level: ClientLogLevel, message: string, data?: Record<string, unknown>) {
  // SSR guard: this module also runs on the server during pre-render.
  if (typeof window === 'undefined') return;

  const enriched: Record<string, unknown> = {
    pathname: window.location.pathname,
    ...(data ?? {}),
  };

  // Mirror to the browser console for local debugging.
  if (level === 'error') console.error(message, enriched);
  else if (level === 'warn') console.warn(message, enriched);
  else console.log(message, enriched);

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

  const events = buffer.splice(0, buffer.length);
  try {
    await fetch('/api/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events }),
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
    if (!canCaptureGlobalEvent()) return;
    enqueue('error', 'window_uncaught_error', {
      error: event.message || 'Script error',
      filename: event.filename || undefined,
      lineno: event.lineno || undefined,
      colno: event.colno || undefined,
      stack: event.error instanceof Error && event.error.stack ? event.error.stack.slice(0, 500) : undefined,
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    if (!canCaptureGlobalEvent()) return;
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
}

export const logClient = {
  info: (message: string, data?: Record<string, unknown>) => enqueue('info', message, data),
  warn: (message: string, data?: Record<string, unknown>) => enqueue('warn', message, data),
  error: (message: string, data?: Record<string, unknown>) => enqueue('error', message, data),
};