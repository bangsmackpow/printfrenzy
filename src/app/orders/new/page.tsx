"use client";

import { useState, useRef } from 'react';
import { useRouter } from 'next/navigation';
import Image from 'next/image';
import { AutoGrowTextarea } from '@/components/AutoGrowTextarea';
import { logClient } from '@/utils/clientLogger';
import { R2_PUBLIC_URL } from '@/utils/config';
import { getPrinterQualityImage } from '@/utils/wixUtils';
import { isPdfUrl } from '@/utils/variantUtils';

const PLACEHOLDER_URL = `${R2_PUBLIC_URL}/placeholder.svg`;

function isPreviewableUrl(url: string): boolean {
  const trimmed = url.trim();
  return /^(https?:\/\/|wix:image:\/\/)/i.test(trimmed);
}

export default function NewOrderPage() {
  const router = useRouter();
  const [formData, setFormData] = useState({
    order_number: '',
    customer_name: '',
    product_name: '',
    variant: '',
    image_url: '',
    image_url2: '',
    image_url3: '',
    image_url4: '',
    quantity: 1 as number | string,
    print_name: '',
    notes: '',
    is_priority: false,
    priority_note: ''
  });
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState<Record<number, boolean>>({});
  const [formError, setFormError] = useState('');
  const fileRefs = useRef<(HTMLInputElement | null)[]>([]);

  const handleFileUpload = async (slot: number, e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (!selectedFile) return;

    setFormError('');
    setUploading(prev => ({ ...prev, [slot]: true }));
    const body = new FormData();
    body.append("file", selectedFile);

    try {
        const res = await fetch("/api/upload", { method: "POST", body });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.publicUrl) {
            setFormData(prev => ({ ...prev, [`image_url${slot === 1 ? '' : slot}`]: data.publicUrl }));
        } else {
            setFormError(data.error || `Failed to upload Image ${slot}. Please verify file type and size.`);
        }
    } catch (err) {
        setFormError(`Network error uploading Image ${slot}.`);
        logClient.error('order_new_upload_failed', { slot, error: err instanceof Error ? err.message : String(err) });
    } finally {
        setUploading(prev => ({ ...prev, [slot]: false }));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    setLoading(true);

    const parsedQty = Math.max(1, parseInt(String(formData.quantity), 10) || 1);
    const dataToSubmit = {
        ...formData,
        quantity: parsedQty,
        image_url: formData.image_url || PLACEHOLDER_URL
    };

    try {
      const res = await fetch('/api/orders/manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(dataToSubmit),
      });

      if (res.ok) {
        router.push('/dashboard');
      } else {
        const data = await res.json().catch(() => ({}));
        setFormError(data.error || 'Failed to create order');
      }
    } catch (err) {
      logClient.error('order_new_submit_failed', { error: err instanceof Error ? err.message : String(err) });
      setFormError('A network error occurred while creating the order.');
    } finally {
      setLoading(false);
    }
  };

  const imageSlots = [
    { key: 'image_url' as const, label: 'Image 1' },
    { key: 'image_url2' as const, label: 'Image 2' },
    { key: 'image_url3' as const, label: 'Image 3' },
    { key: 'image_url4' as const, label: 'Image 4' },
  ];

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 p-8 md:p-16 flex items-center justify-center">
      <div className="max-w-xl w-full">
        <header className="text-center mb-12">
            <p className="text-[10px] font-black uppercase tracking-[0.3em] text-blue-600 dark:text-blue-400 mb-2">Internal Production</p>
            <h1 className="text-5xl font-black text-slate-900 dark:text-slate-100 tracking-tighter italic uppercase">Manual Job</h1>
        </header>

        <form onSubmit={handleSubmit} className="bg-white dark:bg-slate-900 p-10 rounded-[3rem] shadow-2xl shadow-slate-200/50 dark:shadow-none border border-slate-100 dark:border-slate-800 space-y-8">
          {formError && (
            <div className="p-4 rounded-2xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-xs font-black uppercase tracking-wider">
              {formError}
            </div>
          )}

          <div className="grid grid-cols-2 gap-6">
            <div className="space-y-2">
                <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Batch / Order #</label>
                <input
                    type="text"
                    required
                    value={formData.order_number}
                    onChange={(e) => setFormData({ ...formData, order_number: e.target.value })}
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-2xl px-5 py-4 font-bold text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500 transition-all uppercase"
                    placeholder="e.g. 50505"
                />
            </div>
            <div className="space-y-2">
                <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Quantity</label>
                <input
                    type="number"
                    required
                    min="1"
                    value={formData.quantity}
                    onChange={(e) => setFormData({ ...formData, quantity: e.target.value === '' ? '' : (parseInt(e.target.value, 10) || 1) })}
                    onBlur={() => setFormData(prev => ({ ...prev, quantity: Math.max(1, parseInt(String(prev.quantity), 10) || 1) }))}
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-2xl px-5 py-4 font-bold text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500 transition-all text-center"
                />
            </div>
          </div>

          <div className="space-y-2">
            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Customer Name</label>
            <input
              type="text"
              required
              value={formData.customer_name}
              onChange={(e) => setFormData({ ...formData, customer_name: e.target.value })}
              className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-2xl px-5 py-4 font-bold text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500 transition-all uppercase"
              placeholder="e.g. JOHN SMITH"
            />
          </div>

          <div className="space-y-2">
            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Product Description</label>
            <input
              type="text"
              required
              value={formData.product_name}
              onChange={(e) => setFormData({ ...formData, product_name: e.target.value })}
              className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-2xl px-5 py-4 font-bold text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500 transition-all uppercase"
              placeholder="e.g. GILDAN 5000 - BLACK"
            />
          </div>

          <div className="space-y-2">
            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Size / Variant</label>
            <AutoGrowTextarea
              value={formData.variant}
              onChange={(e) => setFormData({ ...formData, variant: e.target.value })}
              className="w-full min-h-[3.5rem] bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-2xl px-5 py-4 font-bold text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500 transition-all uppercase"
              placeholder="e.g. ADULT XL"
            />
          </div>

          <div className="space-y-2">
            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Personalization / Prints Name</label>
            <AutoGrowTextarea
              value={formData.print_name}
              onChange={(e) => setFormData({ ...formData, print_name: e.target.value })}
              className="w-full min-h-[4.5rem] bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-2xl px-5 py-4 font-bold text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500 transition-all uppercase italic"
              placeholder="ENTER NAMES HERE..."
            />
          </div>

          <div className="space-y-2">
            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Production Notes</label>
            <AutoGrowTextarea
              value={formData.notes}
              onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
              className="w-full min-h-[3.5rem] bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-2xl px-5 py-4 font-bold text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500 transition-all"
              placeholder="Internal notes..."
            />
          </div>

          <div className={`space-y-3 rounded-2xl border-2 p-5 transition-all ${formData.is_priority ? 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800' : 'bg-slate-50 dark:bg-slate-800 border-slate-100 dark:border-slate-700'}`}>
            <label className="flex items-center gap-3 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={formData.is_priority}
                onChange={(e) => setFormData({ ...formData, is_priority: e.target.checked })}
                className="h-5 w-5 rounded accent-amber-500"
              />
              <span className="text-[10px] font-black uppercase tracking-widest text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <svg className={`h-4 w-4 ${formData.is_priority ? 'text-amber-600' : 'text-slate-400'}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" /><line x1="4" y1="22" x2="4" y2="15" strokeLinecap="round" strokeWidth={2.5} /></svg>
                Priority Item
              </span>
            </label>
            {formData.is_priority && (
              <AutoGrowTextarea
                value={formData.priority_note}
                onChange={(e) => setFormData({ ...formData, priority_note: e.target.value })}
                className="w-full min-h-[3rem] bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800 rounded-xl px-4 py-3 text-sm font-bold text-slate-700 dark:text-slate-100 outline-none focus:ring-2 focus:ring-amber-400 transition-all"
                placeholder="Why is this item priority?"
              />
            )}
          </div>

          <div className="space-y-4 pt-4 border-t border-slate-50 dark:border-slate-800">
            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Production Artwork (Up to 4 Images / PDFs)</label>
            
            <div className="grid grid-cols-2 gap-4">
              {imageSlots.map((slot, idx) => {
                const url = formData[slot.key];
                const isUploading = uploading[idx + 1];
                return (
                  <div key={slot.key} className="space-y-2">
                    <div className="relative group/upload h-28 bg-slate-50 dark:bg-slate-800 rounded-2xl border-2 border-dashed border-slate-200 dark:border-slate-700 hover:border-blue-400 hover:bg-blue-50/30 dark:hover:bg-blue-950/20 transition-all flex flex-col items-center justify-center cursor-pointer overflow-hidden">
                      <input
                        ref={(el) => { fileRefs.current[idx] = el; }}
                        type="file"
                        onChange={(e) => handleFileUpload(idx + 1, e)}
                        className="absolute inset-0 opacity-0 cursor-pointer z-10"
                        accept="image/*,application/pdf,.avif,.heic,.heif,.svg,.bmp,.tiff"
                      />
                      {url ? (
                        <>
                          {isPdfUrl(url) ? (
                            <div className="text-center p-2">
                              <span className="px-2.5 py-1 bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 rounded-lg text-[10px] font-black uppercase">PDF Ready</span>
                            </div>
                          ) : isPreviewableUrl(url) ? (
                            <Image src={getPrinterQualityImage(url)} alt={slot.label} fill className="object-contain p-2" unoptimized />
                          ) : (
                            <span className="text-[9px] font-bold text-slate-400 px-2 text-center">Invalid URL</span>
                          )}
                          <button
                            type="button"
                            aria-label={`Remove ${slot.label}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (fileRefs.current[idx]) fileRefs.current[idx]!.value = '';
                              setFormData(prev => ({ ...prev, [slot.key]: '' }));
                            }}
                            className="absolute top-1 right-1 h-6 w-6 bg-red-500 text-white rounded-full flex items-center justify-center text-xs font-black opacity-90 sm:opacity-0 sm:group-hover/upload:opacity-100 transition-opacity z-20"
                          >
                            ×
                          </button>
                        </>
                      ) : (
                        <>
                          <svg className="w-6 h-6 text-slate-300 dark:text-slate-600 group-hover/upload:text-blue-500 transition-colors" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
                          <p className="text-[8px] font-black text-slate-400 mt-1 uppercase">{slot.label}</p>
                        </>
                      )}
                      {isUploading && <div className="absolute inset-0 bg-white/80 dark:bg-slate-900/80 flex items-center justify-center"><div className="h-4 w-4 border-2 border-blue-600 border-t-transparent rounded-full animate-spin"></div></div>}
                    </div>
                    <input
                      type="url"
                      value={url}
                      onChange={(e) => setFormData(prev => ({ ...prev, [slot.key]: e.target.value }))}
                      className="w-full bg-slate-100/50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-lg px-3 py-2 font-bold text-slate-600 dark:text-slate-300 outline-none focus:ring-2 focus:ring-blue-500 transition-all text-[9px]"
                      placeholder="URL..."
                    />
                  </div>
                );
              })}
            </div>
          </div>

          <button
            type="submit"
            disabled={loading || Object.values(uploading).some(Boolean)}
            className="w-full py-5 bg-slate-900 dark:bg-blue-600 text-white rounded-[2rem] font-black uppercase tracking-widest hover:bg-blue-600 dark:hover:bg-blue-500 active:scale-[0.98] transition-all shadow-xl shadow-blue-100 dark:shadow-none disabled:opacity-50 mt-4"
          >
            {loading ? 'Submitting to Queue...' : 'Inject into Production'}
          </button>
        </form>
      </div>
    </div>
  );
}
