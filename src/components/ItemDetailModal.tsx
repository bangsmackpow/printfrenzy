"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { getPrinterQualityImage } from '@/utils/wixUtils';
import { isPdfUrl } from '@/utils/variantUtils';
import type { Order } from '@/app/dashboard/page';
import { PriorityControl } from '@/components/PriorityControl';
import { ColorVariantBadge } from '@/components/ColorVariantBadge';
import { formatLocalDateTime } from '@/utils/dateUtils';

interface ItemDetailModalProps {
  item: Order;
  onClose: () => void;
  onPriorityChange?: (update: { is_priority: boolean; priority_note: string }) => void;
}

const MIN_SCALE = 1;
const MAX_SCALE = 5;

const STATUS_COLORS: Record<string, string> = {
  RECEIVED: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  ORDERING: 'bg-amber-50 text-amber-600 border-amber-200 dark:bg-amber-900/40 dark:text-amber-300 dark:border-amber-800',
  PRINTING: 'bg-blue-50 text-blue-600 border-blue-200 dark:bg-blue-900/40 dark:text-blue-300 dark:border-blue-800',
  STAGING: 'bg-purple-50 text-purple-600 border-purple-200 dark:bg-purple-900/40 dark:text-purple-300 dark:border-purple-800',
  PRODUCTION: 'bg-indigo-50 text-indigo-600 border-indigo-200 dark:bg-indigo-900/40 dark:text-indigo-300 dark:border-indigo-800',
  COMPLETED: 'bg-emerald-50 text-emerald-600 border-emerald-200 dark:bg-emerald-900/40 dark:text-emerald-300 dark:border-emerald-800',
  ARCHIVED: 'bg-slate-50 text-slate-400 border-slate-100 dark:bg-slate-800 dark:text-slate-500 dark:border-slate-700',
};

function DetailRow({ label, value, multiline = false }: { label: string; value?: string | number | null; multiline?: boolean }) {
  const display = value === null || value === undefined || value === '' ? '—' : String(value);
  return (
    <div className="py-3 border-b border-slate-100 dark:border-slate-800 last:border-b-0">
      <p className="text-[9px] font-black uppercase tracking-widest text-slate-400 mb-1">{label}</p>
      <p className={`text-sm font-bold text-slate-900 dark:text-slate-100 ${multiline ? 'whitespace-pre-wrap leading-relaxed' : 'break-words'}`}>{display}</p>
    </div>
  );
}

export function ItemDetailModal({ item, onClose, onPriorityChange }: ItemDetailModalProps) {
  const images = [item.image_url, item.image_url2, item.image_url3, item.image_url4]
    .filter((img): img is string => typeof img === 'string' && img.length > 0 && !img.includes('r2.dev/placeholder.svg'));

  const [currentImage, setCurrentImage] = useState(0);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const scaleRef = useRef(1);
  const offsetRef = useRef({ x: 0, y: 0 });
  const dragState = useRef<{ startX: number; startY: number; baseX: number; baseY: number } | null>(null);
  const pinchState = useRef<{ initialDist: number; initialScale: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const applyTransform = useCallback((s: number, o: { x: number; y: number }) => {
    scaleRef.current = s;
    offsetRef.current = o;
    setScale(s);
    setOffset(o);
  }, []);

  const resetView = useCallback(() => applyTransform(1, { x: 0, y: 0 }), [applyTransform]);

  const zoomBy = useCallback((factor: number) => {
    const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scaleRef.current * factor));
    applyTransform(next, next === 1 ? { x: 0, y: 0 } : offsetRef.current);
  }, [applyTransform]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const activeEl = document.activeElement as HTMLElement | null;
      const tag = (activeEl?.tagName || '').toUpperCase();
      if (e.key === 'Escape') {
        if (tag === 'TEXTAREA' || tag === 'INPUT') {
          activeEl?.blur();
          return;
        }
        onClose();
        return;
      }
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (images.length === 0) return;

      if (e.key === 'ArrowRight') {
        setCurrentImage((i) => Math.min(i + 1, images.length - 1));
        resetView();
      }
      if (e.key === 'ArrowLeft') {
        setCurrentImage((i) => Math.max(i - 1, 0));
        resetView();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onClose, images.length, resetView]);

  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: MouseEvent) => {
      if (!dragState.current) return;
      const { startX, startY, baseX, baseY } = dragState.current;
      const next = { x: baseX + (e.clientX - startX), y: baseY + (e.clientY - startY) };
      offsetRef.current = next;
      setOffset(next);
    };
    const onUp = () => {
      dragState.current = null;
      setDragging(false);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [dragging]);

  const handleWheel = (e: React.WheelEvent) => {
    const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scaleRef.current * (e.deltaY < 0 ? 1.2 : 1 / 1.2)));
    applyTransform(next, next === 1 ? { x: 0, y: 0 } : offsetRef.current);
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (scaleRef.current <= 1) return;
    e.preventDefault();
    dragState.current = { startX: e.clientX, startY: e.clientY, baseX: offsetRef.current.x, baseY: offsetRef.current.y };
    setDragging(true);
  };

  const getTouchDistance = (t1: React.Touch, t2: React.Touch) =>
    Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

  const handleTouchStart = (e: React.TouchEvent) => {
    if (!activeUrl || isPdfUrl(activeUrl)) return;
    if (e.touches.length === 2) {
      dragState.current = null;
      pinchState.current = {
        initialDist: getTouchDistance(e.touches[0], e.touches[1]),
        initialScale: scaleRef.current,
      };
    } else if (e.touches.length === 1 && scaleRef.current > 1) {
      pinchState.current = null;
      dragState.current = {
        startX: e.touches[0].clientX,
        startY: e.touches[0].clientY,
        baseX: offsetRef.current.x,
        baseY: offsetRef.current.y,
      };
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchState.current && pinchState.current.initialDist > 0) {
      const dist = getTouchDistance(e.touches[0], e.touches[1]);
      const next = Math.min(
        MAX_SCALE,
        Math.max(MIN_SCALE, pinchState.current.initialScale * (dist / pinchState.current.initialDist))
      );
      applyTransform(next, next === 1 ? { x: 0, y: 0 } : offsetRef.current);
    } else if (e.touches.length === 1 && dragState.current && scaleRef.current > 1) {
      const { startX, startY, baseX, baseY } = dragState.current;
      applyTransform(scaleRef.current, {
        x: baseX + (e.touches[0].clientX - startX),
        y: baseY + (e.touches[0].clientY - startY),
      });
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (e.touches.length < 2) pinchState.current = null;
    if (e.touches.length === 0) dragState.current = null;
  };

  const badgeClass = STATUS_COLORS[item.status] || 'bg-slate-100 text-slate-600 border-slate-200';
  const createdDate = formatLocalDateTime(item.created_at, {
    month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
  });
  const activeUrl = images.length > 0 ? images[Math.min(currentImage, images.length - 1)] : null;
  const activeIsPdf = Boolean(activeUrl && isPdfUrl(activeUrl));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="item-detail-title"
      className="fixed inset-0 z-[200] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-6xl max-h-[92vh] overflow-hidden flex flex-col shadow-2xl border border-slate-200 dark:border-slate-800"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 sm:px-8 py-5 border-b border-slate-100 dark:border-slate-800 shrink-0">
          <div className="flex items-center gap-4 min-w-0">
            <h2 id="item-detail-title" className="text-2xl font-black text-slate-900 dark:text-white uppercase italic tracking-tight truncate">
              Order #{item.order_number}
            </h2>
            <span className={`shrink-0 px-3 py-1 rounded-lg text-[9px] font-black uppercase tracking-widest border ${badgeClass}`}>
              {item.status}
            </span>
          </div>
          <button
            onClick={onClose}
            aria-label="Close item details"
            className="shrink-0 h-10 w-10 rounded-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-400 hover:text-slate-900 dark:hover:text-white hover:border-slate-300 flex items-center justify-center transition-all"
          >
            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
          </button>
        </div>

        {/* Body */}
        <div className="grid grid-cols-1 grid-rows-[auto_minmax(0,1fr)] md:grid-cols-2 md:grid-rows-1 flex-1 min-h-0">
          {/* Image viewer */}
          <div className="flex flex-col bg-slate-900 min-h-[36vh] md:min-h-0">
            <div
              className="relative flex-1 overflow-hidden touch-none"
              style={{ cursor: activeUrl && !activeIsPdf ? (scale > 1 ? (dragging ? 'grabbing' : 'grab') : 'zoom-in') : 'default' }}
              onWheel={activeIsPdf ? undefined : handleWheel}
              onMouseDown={activeIsPdf ? undefined : handleMouseDown}
              onTouchStart={activeIsPdf ? undefined : handleTouchStart}
              onTouchMove={activeIsPdf ? undefined : handleTouchMove}
              onTouchEnd={activeIsPdf ? undefined : handleTouchEnd}
              onDoubleClick={activeIsPdf ? undefined : () => (scale > 1 ? resetView() : zoomBy(2))}
            >
              {activeUrl ? (
                isPdfUrl(activeUrl) ? (
                  <div className="w-full h-full flex flex-col items-center justify-center gap-3 text-white p-6">
                    <svg className="h-14 w-14 text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" /></svg>
                    <a
                      href={activeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-5 py-2.5 rounded-xl bg-blue-600 text-white text-xs font-black uppercase tracking-widest hover:bg-blue-500"
                    >
                      Open PDF Artwork ↗
                    </a>
                  </div>
                ) : (
                  <Image
                    src={getPrinterQualityImage(activeUrl, true)}
                    alt={`${item.product_name} ${currentImage + 1}`}
                    fill
                    className="object-contain select-none pointer-events-none transition-transform duration-75"
                    style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` }}
                    draggable={false}
                    unoptimized
                  />
                )
              ) : (
                <div className="w-full h-full flex items-center justify-center">
                  <p className="text-slate-500 text-xs font-black uppercase tracking-widest">No artwork attached</p>
                </div>
              )}
            </div>

            {/* Controls */}
            {images.length > 0 && (
              <div className="flex items-center justify-between px-4 py-3 shrink-0">
                <div className="flex gap-2">
                  {images.map((img, idx) => (
                    <button
                      key={idx}
                      onClick={() => { setCurrentImage(idx); resetView(); }}
                      aria-label={`Select artwork ${idx + 1}`}
                      className={`relative h-12 w-12 rounded-xl overflow-hidden border-2 transition-all ${
                        idx === currentImage ? 'border-blue-500 scale-105' : 'border-white/20 opacity-50 hover:opacity-100'
                      }`}
                    >
                      {isPdfUrl(img) ? (
                        <div className="w-full h-full bg-slate-800 text-blue-400 flex items-center justify-center text-[9px] font-black">PDF</div>
                      ) : (
                        <Image src={getPrinterQualityImage(img)} alt={`Thumb ${idx + 1}`} fill className="object-cover" unoptimized />
                      )}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1.5">
                  {!activeIsPdf && (
                    <>
                      <span className="text-[9px] font-black uppercase tracking-widest text-slate-400 tabular-nums mr-2">
                        {Math.round(scale * 100)}%
                      </span>
                      <button onClick={() => zoomBy(1 / 1.4)} aria-label="Zoom out" className="h-8 w-8 rounded-lg bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-colors" title="Zoom out">
                        <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 12H4" /></svg>
                      </button>
                      <button onClick={() => zoomBy(1.4)} aria-label="Zoom in" className="h-8 w-8 rounded-lg bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-colors" title="Zoom in">
                        <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>
                      </button>
                      <button onClick={resetView} className="h-8 px-3 rounded-lg bg-white/10 hover:bg-white/20 text-white text-[9px] font-black uppercase tracking-widest transition-colors" title="Reset zoom">
                        Reset
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Details */}
          <div className="p-6 sm:p-8 overflow-y-auto">
            <p className="text-[9px] font-black uppercase tracking-[0.2em] text-blue-600 dark:text-blue-400 mb-4">Item Details</p>
            <ColorVariantBadge variant={item.variant} showWarning className="mb-5" />
            <PriorityControl
              scope="item"
              id={item.id}
              active={item.is_priority}
              by={item.priority_by}
              at={item.priority_at}
              note={item.priority_note}
              onChange={onPriorityChange}
              className="mb-6"
            />
            <DetailRow label="Customer Name" value={item.customer_name} />
            <DetailRow label="Product" value={item.product_name} />
            <DetailRow label="Size / Variant" value={item.variant || 'Standard'} multiline />
            <DetailRow label="Quantity" value={item.quantity} />
            <DetailRow label="Personalization / Prints Name" value={item.print_name} multiline />
            <DetailRow label="Production Notes" value={item.notes} multiline />
            <DetailRow label="Stage" value={item.status} />
            <DetailRow label="Date Added" value={createdDate} />
          </div>
        </div>
      </div>
    </div>
  );
}
