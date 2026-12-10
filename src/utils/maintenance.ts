export interface MaintenanceEnv {
  DB?: D1Database;
  BUCKET?: R2Bucket;
  AXIOM_DATASET?: string;
  AXIOM_TOKEN?: string;
  ENVIRONMENT?: string;
  CF_VERSION_METADATA?: { id?: string; tag?: string };
}

const ORPHAN_GRACE_MS = 48 * 60 * 60 * 1000;
const MAX_R2_LIST_PAGES = 5;

function extractAnyUploadKey(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.includes('placeholder.svg')) return null;

  try {
    const pathname = new URL(trimmed).pathname.replace(/^\/+/, '');
    if (pathname.startsWith('uploads/') && pathname.length > 'uploads/'.length) {
      return pathname;
    }
  } catch {
    // Fall back to substring match for relative/non-standard URLs
  }

  const match = trimmed.match(/uploads\/[^\s?#]+/);
  return match ? match[0] : null;
}

async function emitMaintenanceEvent(env: MaintenanceEnv, event: Record<string, unknown>): Promise<void> {
  const dataset = env.AXIOM_DATASET;
  const token = env.AXIOM_TOKEN;
  const payload = {
    ...event,
    _time: new Date().toISOString(),
    project: 'printfrenzy',
    runtime: 'cloudflare-workers-cron',
    env: env.ENVIRONMENT || 'production',
    ...(env.CF_VERSION_METADATA?.id ? { commit: env.CF_VERSION_METADATA.id.slice(0, 8) } : {}),
  };

  if (!dataset || !token) {
    console.log('[INFO] scheduled_maintenance_completed', payload);
    return;
  }

  try {
    const res = await fetch(`https://api.axiom.co/v1/datasets/${encodeURIComponent(dataset)}/ingest`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([payload]),
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      console.error('Maintenance Axiom ingest failed:', res.status, errBody.slice(0, 300));
    } else {
      await res.body?.cancel().catch(() => {});
    }
  } catch (err) {
    console.error('Failed to send maintenance telemetry:', err instanceof Error ? err.message : String(err));
  }
}

export async function runScheduledMaintenance(
  controller: { cron?: string; scheduledTime?: number },
  env: MaintenanceEnv
): Promise<void> {
  const startedAt = Date.now();
  const db = env.DB;
  const bucket = env.BUCKET;

  const counts = {
    rateLimitsDeleted: 0,
    shipmentLocksDeleted: 0,
    appLocksDeleted: 0,
    webhookEventsDeleted: 0,
    notificationsDeleted: 0,
    r2OrphansDeleted: 0,
    r2SweepSkipped: false,
  };

  if (db) {
    const rateCutoff = Math.floor(Date.now() / 1000) - 86_400;
    const cleanups: Array<{ key: keyof typeof counts; stmt: D1PreparedStatement }> = [
      { key: 'rateLimitsDeleted', stmt: db.prepare("DELETE FROM rate_limits WHERE timestamp < ?").bind(rateCutoff) },
      { key: 'shipmentLocksDeleted', stmt: db.prepare("DELETE FROM shipment_locks WHERE created_at < datetime('now', '-10 minutes')") },
      { key: 'appLocksDeleted', stmt: db.prepare("DELETE FROM app_locks WHERE created_at < datetime('now', '-10 minutes')") },
      { key: 'webhookEventsDeleted', stmt: db.prepare("DELETE FROM webhook_events WHERE received_at < datetime('now', '-30 days')") },
      {
        key: 'notificationsDeleted',
        stmt: db.prepare("DELETE FROM notifications WHERE (read = 1 AND timestamp < datetime('now', '-30 days')) OR timestamp < datetime('now', '-90 days')"),
      },
    ];

    for (const task of cleanups) {
      try {
        const res = await task.stmt.run();
        counts[task.key] = Number(res.meta?.changes ?? 0) as never;
      } catch {
        // Keep maintenance best-effort so one table issue does not skip remaining cleanups
      }
    }
  }

  // Fail-safe R2 orphan sweep: only runs if D1 orders query succeeds cleanly.
  if (db && bucket) {
    let referencedKeys: Set<string> | null = null;
    try {
      const rows = await db
        .prepare("SELECT image_url, image_url2, image_url3, image_url4 FROM orders")
        .all<{ image_url: string | null; image_url2: string | null; image_url3: string | null; image_url4: string | null }>();
      referencedKeys = new Set<string>();
      for (const r of rows.results || []) {
        for (const u of [r.image_url, r.image_url2, r.image_url3, r.image_url4]) {
          if (typeof u === 'string' && u) {
            const key = extractAnyUploadKey(u);
            if (key) referencedKeys.add(key);
          }
        }
      }
    } catch {
      counts.r2SweepSkipped = true;
    }

    if (referencedKeys !== null) {
      const cutoffMs = Date.now() - ORPHAN_GRACE_MS;
      const orphansToDelete: string[] = [];
      let cursor: string | undefined;

      try {
        for (let page = 0; page < MAX_R2_LIST_PAGES; page++) {
          const listing = await bucket.list({ prefix: 'uploads/', limit: 500, ...(cursor ? { cursor } : {}) });
          for (const obj of listing.objects || []) {
            if (!obj.key || referencedKeys.has(obj.key)) continue;
            if (obj.uploaded instanceof Date && obj.uploaded.getTime() < cutoffMs) {
              orphansToDelete.push(obj.key);
            }
          }
          if (!listing.truncated || !listing.cursor) break;
          cursor = listing.cursor;
        }

        for (let i = 0; i < orphansToDelete.length; i += 100) {
          const chunk = orphansToDelete.slice(i, i + 100);
          await bucket.delete(chunk);
          counts.r2OrphansDeleted += chunk.length;
        }
      } catch {
        counts.r2SweepSkipped = true;
      }
    }
  }

  await emitMaintenanceEvent(env, {
    level: 'info',
    message: 'scheduled_maintenance_completed',
    cron: controller?.cron || '0 4 * * *',
    durationMs: Date.now() - startedAt,
    ...counts,
  });
}
