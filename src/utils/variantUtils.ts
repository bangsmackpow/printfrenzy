export interface ParsedVariantMeta {
  color: string | null;
  size: string | null;
  rest: string;
}

const COLOR_HEX_MAP: Record<string, string> = {
  black: '#111827',
  white: '#ffffff',
  red: '#dc2626',
  cardinal: '#991b1b',
  'cardinal red': '#991b1b',
  navy: '#1e3a5f',
  'heather navy': '#2b4568',
  charcoal: '#374151',
  'heather charcoal': '#4b5563',
  'dark heather': '#374151',
  'sport grey': '#9ca3af',
  'sport gray': '#9ca3af',
  'heather grey': '#9ca3af',
  'heather gray': '#9ca3af',
  grey: '#9ca3af',
  gray: '#9ca3af',
  silver: '#cbd5e1',
  forest: '#166534',
  'forest green': '#166534',
  'dark green': '#14532d',
  green: '#16a34a',
  kelly: '#16a34a',
  mint: '#99c5b5',
  sage: '#99c5b5',
  purple: '#7e22ce',
  royal: '#2563eb',
  'royal blue': '#2563eb',
  blue: '#2563eb',
  'light blue': '#7cb3e8',
  'carolina blue': '#7cb3e8',
  maroon: '#7f1d1d',
  burgundy: '#7f1d1d',
  gold: '#eab308',
  yellow: '#eab308',
  orange: '#ea580c',
  pink: '#ec4899',
  sand: '#d6c7a9',
  tan: '#d6c7a9',
  khaki: '#c2b280',
  brown: '#78350f',
};

export function parseVariantMeta(variant?: string | null): ParsedVariantMeta {
  if (!variant) return { color: null, size: null, rest: '' };
  const parts = variant
    .split(/[,;|\n]+/)
    .map((p) => p.trim())
    .filter(Boolean);

  let color: string | null = null;
  let size: string | null = null;
  const remaining: string[] = [];

  for (const part of parts) {
    const colorMatch = part.match(/^colou?r\s*:\s*(.+)$/i);
    if (colorMatch && !color) {
      color = colorMatch[1].trim();
      continue;
    }
    const sizeMatch = part.match(/^size\s*:\s*(.+)$/i);
    if (sizeMatch && !size) {
      size = sizeMatch[1].trim();
      continue;
    }
    remaining.push(part);
  }

  return { color, size, rest: remaining.join(', ') };
}

const SORTED_COLOR_ENTRIES = Object.entries(COLOR_HEX_MAP).sort(
  ([a], [b]) => b.length - a.length
);

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function resolveColorSwatches(colorName: string): string[] {
  const segments = colorName
    .split('/')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const hexes: string[] = [];
  for (const seg of segments) {
    if (COLOR_HEX_MAP[seg]) {
      hexes.push(COLOR_HEX_MAP[seg]);
      continue;
    }
    // Longest-key-first with word boundaries prevents "blue" matching before "light blue"
    // or "tan" matching inside "Titanium" / "Standard".
    const found = SORTED_COLOR_ENTRIES.find(([key]) =>
      new RegExp(`\\b${escapeRegex(key)}\\b`, 'i').test(seg)
    );
    if (found) {
      hexes.push(found[1]);
    }
  }
  return hexes;
}

export function isPdfUrl(url?: string | null): boolean {
  if (!url) return false;
  return /\.pdf(?:[?#]|$)/i.test(url.trim());
}
