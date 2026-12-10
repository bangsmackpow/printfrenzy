import { getCloudflareContext } from '@opennextjs/cloudflare';

export interface CloudflareBindings {
  DB: D1Database;
  BUCKET: R2Bucket;
  CF_VERSION_METADATA?: {
    id?: string;
    tag?: string;
    timestamp?: string;
  };
  [key: string]: unknown;
}

/**
 * Resolves the active Cloudflare Workers environment bindings via OpenNext's
 * async context helper (works across Node.js Server Components, Route Handlers,
 * and Next.js proxy/middleware).
 */
export async function getCloudflareEnv(): Promise<CloudflareBindings> {
  const { env } = await getCloudflareContext({ async: true });
  return env as unknown as CloudflareBindings;
}

/** Returns the D1 database binding (`DB`). */
export async function getDB(): Promise<D1Database> {
  const env = await getCloudflareEnv();
  return env.DB;
}

/** Returns the R2 bucket binding (`BUCKET`). */
export async function getBucket(): Promise<R2Bucket> {
  const env = await getCloudflareEnv();
  return env.BUCKET;
}
