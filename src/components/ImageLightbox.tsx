"use client";

import { useEffect, useState } from 'react';
import Image from 'next/image';
import { getPrinterQualityImage } from '@/utils/wixUtils';
import { R2_PUBLIC_URL } from '@/utils/config';
import { isPdfUrl } from '@/utils/variantUtils';

interface ImageLightboxProps {
  images: string[];
  initialIndex?: number;
  onClose: () => void;
}

export function ImageLightbox({ images, initialIndex = 0, onClose }: ImageLightboxProps) {
  const placeholderPrefix = `${R2_PUBLIC_URL.replace(/^https?:\/\//, '')}/placeholder.svg`;
  const validImages = images.filter(
    (img) => typeof img === 'string' && img.length > 0 && !img.includes(placeholderPrefix) && !img.includes('r2.dev/placeholder.svg')
  );

  const [currentIndex, setCurrentIndex] = useState(() =>
    Math.min(Math.max(0, initialIndex), Math.max(validImages.length - 1, 0))
  );

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight') setCurrentIndex((i) => Math.min(i + 1, Math.max(validImages.length - 1, 0)));
      if (e.key === 'ArrowLeft') setCurrentIndex((i) => Math.max(i - 1, 0));
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onClose, validImages.length]);

  if (validImages.length === 0) return null;
  const safeIndex = Math.min(currentIndex, validImages.length - 1);
  const currentUrl = validImages[safeIndex];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Artwork preview"
      className="fixed inset-0 z-[200] bg-black/90 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div className="relative max-w-5xl max-h-[90vh] w-full flex flex-col items-center" onClick={(e) => e.stopPropagation()}>
        <div className="relative w-full aspect-square max-h-[75vh] bg-black rounded-2xl overflow-hidden">
          <button
            onClick={onClose}
            aria-label="Close image preview"
            className="absolute top-3 right-3 z-20 h-10 w-10 rounded-full bg-black/70 hover:bg-black text-white/90 hover:text-white flex items-center justify-center transition-colors border border-white/15"
          >
            <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
          </button>

          {isPdfUrl(currentUrl) ? (
            <div className="w-full h-full flex flex-col items-center justify-center gap-4 text-white">
              <svg className="h-16 w-16 text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" /></svg>
              <a
                href={currentUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="px-6 py-3 rounded-xl bg-blue-600 text-white text-xs font-black uppercase tracking-widest hover:bg-blue-500"
              >
                Open PDF Artwork ↗
              </a>
            </div>
          ) : (
            <Image
              src={getPrinterQualityImage(currentUrl, true)}
              alt={`Image ${safeIndex + 1}`}
              fill
              className="object-contain"
              unoptimized
            />
          )}

          {validImages.length > 1 && (
            <>
              <button
                onClick={() => setCurrentIndex((i) => Math.max(i - 1, 0))}
                aria-label="Previous image"
                className="absolute left-3 top-1/2 -translate-y-1/2 h-11 w-11 bg-black/60 hover:bg-black/80 rounded-full flex items-center justify-center text-white transition-colors disabled:opacity-30"
                disabled={safeIndex === 0}
              >
                <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
              </button>
              <button
                onClick={() => setCurrentIndex((i) => Math.min(i + 1, validImages.length - 1))}
                aria-label="Next image"
                className="absolute right-3 top-1/2 -translate-y-1/2 h-11 w-11 bg-black/60 hover:bg-black/80 rounded-full flex items-center justify-center text-white transition-colors disabled:opacity-30"
                disabled={safeIndex === validImages.length - 1}
              >
                <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
              </button>
            </>
          )}
        </div>

        {validImages.length > 1 && (
          <div className="flex gap-2 mt-4">
            {validImages.map((img, idx) => (
              <button
                key={idx}
                onClick={() => setCurrentIndex(idx)}
                aria-label={`View thumbnail ${idx + 1}`}
                className={`h-16 w-16 rounded-xl overflow-hidden border-2 transition-all ${
                  idx === safeIndex ? 'border-blue-500 scale-110' : 'border-white/20 opacity-60 hover:opacity-100'
                }`}
              >
                {isPdfUrl(img) ? (
                  <div className="w-full h-full bg-slate-800 text-blue-400 flex items-center justify-center text-[10px] font-black">PDF</div>
                ) : (
                  <Image src={getPrinterQualityImage(img)} alt={`Thumb ${idx + 1}`} width={64} height={64} className="object-cover w-full h-full" unoptimized />
                )}
              </button>
            ))}
          </div>
        )}

        <p className="text-white/60 text-xs font-bold mt-3">
          {safeIndex + 1} / {validImages.length}
        </p>
      </div>
    </div>
  );
}
