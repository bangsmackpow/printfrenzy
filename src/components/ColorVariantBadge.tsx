"use client";

import { parseVariantMeta, resolveColorSwatches } from '@/utils/variantUtils';

interface ColorVariantBadgeProps {
  variant?: string | null;
  compact?: boolean;
  showWarning?: boolean;
  className?: string;
}

export function ColorVariantBadge({
  variant,
  compact = false,
  showWarning = false,
  className = '',
}: ColorVariantBadgeProps) {
  const { color } = parseVariantMeta(variant);
  if (!color) return null;

  const swatches = resolveColorSwatches(color);
  const swatchStyle =
    swatches.length >= 2
      ? { background: `linear-gradient(135deg, ${swatches[0]} 50%, ${swatches[1]} 50%)` }
      : swatches.length === 1
      ? { backgroundColor: swatches[0] }
      : { backgroundColor: '#94a3b8' };

  return (
    <div className={`space-y-1 ${className}`}>
      <div
        className={`inline-flex items-center gap-2 rounded-xl border-2 border-slate-900/15 dark:border-slate-600 bg-slate-100 dark:bg-slate-800 print:!bg-slate-100 print:!border-slate-300 ${
          compact ? 'px-2.5 py-1' : 'px-3 py-1.5'
        }`}
      >
        <span
          aria-hidden="true"
          className={`${compact ? 'h-3.5 w-3.5' : 'h-4 w-4'} rounded-full border border-black/25 dark:border-white/40 print:!border-black/30 shrink-0 shadow-inner`}
          style={swatchStyle}
        />
        <span
          className={`${
            compact ? 'text-[10px]' : 'text-xs'
          } font-black uppercase tracking-wider text-slate-900 dark:text-white print:!text-slate-900`}
        >
          COLOR: {color}
        </span>
      </div>
      {showWarning && (
        <p className="text-[10px] font-bold text-amber-700 dark:text-amber-300 print:!text-amber-800 leading-snug">
          Pull blank by color text &mdash; mockup may show default catalog color
        </p>
      )}
    </div>
  );
}
