/**
 * Normalizes SQLite UTC timestamps (`YYYY-MM-DD HH:MM:SS`) as UTC before parsing
 * so browsers do not interpret them as local time or reject them as invalid.
 */
export function parseUtcTimestamp(ts?: string | null): Date | null {
  if (!ts) return null;
  const trimmed = ts.trim();
  if (!trimmed) return null;
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(trimmed)
    ? `${trimmed.replace(' ', 'T')}Z`
    : trimmed;
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatLocalDateTime(
  ts: string | null | undefined,
  options: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  },
  locale: string | string[] | undefined = 'en-US'
): string {
  const d = parseUtcTimestamp(ts);
  if (!d) return '';
  return d.toLocaleString(locale, options);
}
