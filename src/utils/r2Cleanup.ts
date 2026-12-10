import { R2_PUBLIC_URL } from "@/utils/config";

function extractUploadKey(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.includes('placeholder.svg')) return null;

  try {
    const parsed = new URL(trimmed);
    const configuredHost = new URL(R2_PUBLIC_URL).host.toLowerCase();
    const host = parsed.host.toLowerCase();
    if (host !== configuredHost && !host.endsWith('.r2.dev')) {
      return null;
    }
    const key = parsed.pathname.replace(/^\/+/, '');
    return key.startsWith('uploads/') && key.length > 'uploads/'.length ? key : null;
  } catch {
    return null;
  }
}

/**
 * Deletes R2 objects under `uploads/` that are no longer referenced by any row
 * in `orders` (`image_url` through `image_url4`). Best-effort; never throws.
 */
export async function deleteUnreferencedR2Urls(
  db: D1Database,
  bucket: R2Bucket | null | undefined,
  urls: (string | null | undefined)[]
): Promise<void> {
  if (!bucket || urls.length === 0) return;

  const candidates = new Map<string, string>();
  for (const u of urls) {
    if (typeof u !== 'string') continue;
    const key = extractUploadKey(u);
    if (key && !candidates.has(u.trim())) {
      candidates.set(u.trim(), key);
    }
  }
  if (candidates.size === 0) return;

  const keysToDelete: string[] = [];
  for (const [url, key] of candidates.entries()) {
    try {
      const ref = await db
        .prepare(
          "SELECT 1 FROM orders WHERE image_url = ? OR image_url2 = ? OR image_url3 = ? OR image_url4 = ? LIMIT 1"
        )
        .bind(url, url, url, url)
        .first();
      if (!ref) {
        keysToDelete.push(key);
      }
    } catch {
      // Skip deleting if reference check fails
    }
  }

  if (keysToDelete.length === 0) return;

  try {
    await bucket.delete(keysToDelete);
  } catch {
    // Best-effort cleanup; ignore R2 failures
  }
}
