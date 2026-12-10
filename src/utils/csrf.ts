import type { NextRequest } from 'next/server';

/**
 * Verifies same-origin for browser-initiated mutating requests using
 * `Sec-Fetch-Site` and `Origin` headers. Non-browser callers that omit both
 * headers are allowed when authenticated by other means (e.g. session/API key).
 */
export function verifySameOrigin(req: NextRequest): boolean {
  const fetchSite = req.headers.get('sec-fetch-site');
  if (fetchSite && fetchSite.toLowerCase() === 'cross-site') {
    return false;
  }

  const origin = req.headers.get('origin');
  if (!origin) {
    return true;
  }

  try {
    const originHost = new URL(origin).host.toLowerCase();
    const reqUrlHost = new URL(req.url).host.toLowerCase();
    const hostHeader = (req.headers.get('x-forwarded-host') || req.headers.get('host') || '')
      .split(',')[0]
      ?.trim()
      .toLowerCase();
    return originHost === reqUrlHost || (Boolean(hostHeader) && originHost === hostHeader);
  } catch {
    return false;
  }
}

/** Parses a JSON request body cleanly so invalid syntax maps to HTTP 400. */
export async function parseJsonBody<T = Record<string, unknown>>(
  req: NextRequest
): Promise<{ ok: true; data: T } | { ok: false }> {
  try {
    const data = (await req.json()) as T;
    return { ok: true, data };
  } catch {
    return { ok: false };
  }
}
