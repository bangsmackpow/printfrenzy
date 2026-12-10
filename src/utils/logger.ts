/**
 * Lightweight structured logger for Axiom integration on Cloudflare Pages / Edge Runtime.
 *
 * Uses Cloudflare's execution `waitUntil` when available so `info`, `warn`, and `error`
 * events flush reliably after responses return without adding latency to request handlers,
 * and falls back to `await fetch(..., { signal: AbortSignal.timeout(2500) })` otherwise.
 */

export type LogLevel = 'info' | 'warn' | 'error';

export interface LogEntry {
  level: LogLevel;
  message: string;
  data?: Record<string, unknown>;
}

const AXIOM_TIMEOUT_MS = 2500;
const MAX_META_LENGTH = 1500;
const SENSITIVE_KEY_RE = /password|secret|token|authorization|cookie|api[-_]?key/i;

const KNOWN_SCALAR_KEYS = new Set([
  'userEmail',
  'traceId',
  'route',
  'method',
  'status',
  'durationMs',
  'error',
  'stack',
  'orderNumber',
  'orderId',
  'customer',
  'client',
  'pathname',
  'ip',
  'userAgent',
  'count',
  'scope',
  'action',
  'slot',
  'zip',
  'pages',
  'skipped',
  'digest',
  'filename',
  'contentType',
  'size',
  'key',
  'eventType',
  'added',
  'publicUrl',
  'isPriority',
]);

type WaitUntilFn = (promise: Promise<unknown>) => void;

function getCfVersionId(): string | undefined {
  try {
    const g = globalThis as Record<PropertyKey, unknown>;
    const ctxHolder = (
      g[Symbol.for('__cloudflare-context__')] ||
      g[Symbol.for('__cloudflare-request-context__')]
    ) as { env?: { CF_VERSION_METADATA?: { id?: string } } } | undefined;
    const id = ctxHolder?.env?.CF_VERSION_METADATA?.id;
    return typeof id === 'string' && id.length > 0 ? id.slice(0, 8) : undefined;
  } catch {
    return undefined;
  }
}

function getWaitUntil(): WaitUntilFn | null {
  try {
    const g = globalThis as Record<PropertyKey, unknown>;
    const ctxHolder = (
      g[Symbol.for('__cloudflare-request-context__')] ||
      g[Symbol.for('__cloudflare-context__')]
    ) as { ctx?: { waitUntil?: WaitUntilFn } } | undefined;
    if (ctxHolder?.ctx && typeof ctxHolder.ctx.waitUntil === 'function') {
      return ctxHolder.ctx.waitUntil.bind(ctxHolder.ctx);
    }
  } catch {
    // Context symbol unavailable outside Edge worker execution
  }
  return null;
}

function redactValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (depth >= 4) return '[depth_limit]';
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => redactValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : redactValue(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

function normalizeEvent(entry: LogEntry): Record<string, unknown> {
  const { level, message, data = {} } = entry;
  const topLevel: Record<string, unknown> = {};
  const extraMeta: Record<string, unknown> = {};

  for (const [key, rawVal] of Object.entries(data)) {
    if (rawVal === undefined) continue;
    const redacted = SENSITIVE_KEY_RE.test(key) ? '[REDACTED]' : redactValue(rawVal);

    if (key === 'user') {
      if (typeof redacted === 'string' && !topLevel.userEmail && data.userEmail === undefined) {
        topLevel.userEmail = redacted;
      } else {
        extraMeta.user = redacted;
      }
      continue;
    }

    const isScalar =
      redacted === null ||
      typeof redacted === 'string' ||
      typeof redacted === 'number' ||
      typeof redacted === 'boolean';

    if (KNOWN_SCALAR_KEYS.has(key) && isScalar) {
      topLevel[key] = key === 'stack' && typeof redacted === 'string' ? redacted.slice(0, 1200) : redacted;
    } else {
      extraMeta[key] = redacted;
    }
  }

  let metaString: string | undefined;
  if (Object.keys(extraMeta).length > 0) {
    try {
      metaString = JSON.stringify(extraMeta).slice(0, MAX_META_LENGTH);
    } catch {
      metaString = '[unserializable]';
    }
  }

  const branch = process.env.WORKERS_CI_BRANCH || process.env.CF_PAGES_BRANCH;
  const env = process.env.ENVIRONMENT || (branch === 'master' ? 'production' : branch) || process.env.NODE_ENV || 'unknown';
  const rawCommit = process.env.WORKERS_CI_COMMIT_SHA || process.env.CF_PAGES_COMMIT_SHA;
  const commit = getCfVersionId() || (rawCommit ? rawCommit.slice(0, 8) : undefined);

  // Protected system fields are placed last so caller data can never overwrite them.
  return {
    ...topLevel,
    ...(metaString ? { meta: metaString } : {}),
    _time: new Date().toISOString(),
    level,
    message,
    project: 'printfrenzy',
    runtime: 'cloudflare-workers',
    env,
    ...(commit ? { commit } : {}),
  };
}

async function sendEvents(dataset: string, token: string, payload: Record<string, unknown>[]): Promise<void> {
  try {
    const res = await fetch(`https://api.axiom.co/v1/datasets/${encodeURIComponent(dataset)}/ingest`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(AXIOM_TIMEOUT_MS),
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      console.error('Axiom ingest failed:', res.status, errBody.slice(0, 300));
    } else {
      await res.body?.cancel().catch(() => {});
    }
  } catch (e) {
    // Logging must never break the request path.
    console.error('Failed to send logs to Axiom:', e instanceof Error ? e.message : String(e));
  }
}

async function dispatch(entries: LogEntry[]): Promise<void> {
  if (entries.length === 0) return;

  const dataset = process.env.AXIOM_DATASET;
  const token = process.env.AXIOM_TOKEN;
  const formatted = entries.map(normalizeEvent);

  if (!dataset || !token) {
    for (const ev of formatted) {
      if (ev.level === 'error') console.error(`[ERROR] ${ev.message}`, ev);
      else if (ev.level === 'warn') console.warn(`[WARN] ${ev.message}`, ev);
      else console.log(`[INFO] ${ev.message}`, ev);
    }
    return;
  }

  const sendPromise = sendEvents(dataset, token, formatted);
  const waitUntil = getWaitUntil();
  if (waitUntil) {
    waitUntil(sendPromise);
  } else {
    await sendPromise;
  }
}

export const log = {
  async info(message: string, data: Record<string, unknown> = {}) {
    await dispatch([{ level: 'info', message, data }]);
  },
  async warn(message: string, data: Record<string, unknown> = {}) {
    await dispatch([{ level: 'warn', message, data }]);
  },
  async error(message: string, data: Record<string, unknown> = {}) {
    await dispatch([{ level: 'error', message, data }]);
  },
  async batch(entries: LogEntry[]) {
    await dispatch(entries);
  },
};
