"use client";

import { useEffect, useState, useRef, useMemo } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { logClient } from '@/utils/clientLogger';
import { formatLocalDateTime } from '@/utils/dateUtils';

interface Shipment {
  id: string;
  order_number: string;
  customer_name: string;
  street: string;
  city: string;
  state: string;
  zip: string;
  tracking_number: string;
  label_url: string;
  created_at: string;
}

interface Rate {
  object_id: string;
  provider: string;
  servicelevel: { name: string; token: string };
  amount: string;
  currency: string;
  duration_terms: string;
}

const DEFAULT_FORM = {
  order_number: '',
  customer_name: '',
  street: '',
  city: '',
  state: '',
  zip: '',
  weight: '7',
  length: '12',
  width: '11',
  height: '2',
};

function generateManualRef(): string {
  const d = new Date();
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
  const bytes = new Uint8Array(2);
  crypto.getRandomValues(bytes);
  const rand = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  return `MANUAL-${ymd}-${rand}`;
}

function isPrimaryRate(r: Rate, allRates: Rate[]): boolean {
  const isGA =
    r.servicelevel.token.includes('usps_ground') ||
    (r.provider.toLowerCase() === 'usps' && r.servicelevel.name.toLowerCase().includes('ground'));
  const gaRate = allRates.find(
    (r2) =>
      r2.servicelevel.token.includes('usps_ground') ||
      (r2.provider.toLowerCase() === 'usps' && r2.servicelevel.name.toLowerCase().includes('ground'))
  );
  if (!gaRate) return true;
  return isGA || parseFloat(r.amount) < parseFloat(gaRate.amount || '999');
}

export default function ShippingPage() {
  const { status: authStatus } = useSession();
  const router = useRouter();
  const [shipments, setShipments] = useState<Shipment[]>([]);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState('');
  const [reloadTick, setReloadTick] = useState(0);
  const [searchTerm, setSearchTerm] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Create label form state
  const [showForm, setShowForm] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [formError, setFormError] = useState('');
  const [rates, setRates] = useState<Rate[]>([]);
  const [selectedRateId, setSelectedRateId] = useState('');
  const [showAllRates, setShowAllRates] = useState(false);
  const [confirmPurchase, setConfirmPurchase] = useState(false);
  const [formData, setFormData] = useState(DEFAULT_FORM);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [validationWarnings, setValidationWarnings] = useState<string[]>([]);
  const [correctedAddress, setCorrectedAddress] = useState<{
    street: string;
    city: string;
    state: string;
    zip: string;
  } | null>(null);
  const [createdBanner, setCreatedBanner] = useState<{
    tracking_number: string;
    label_url: string;
    order_number: string;
    customer_name: string;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (authStatus === 'unauthenticated') {
      router.push('/login');
      return;
    }
    if (authStatus !== 'authenticated') return;

    let ignore = false;
    async function loadShipments() {
      try {
        const res = await fetch('/api/shipping');
        if (ignore) return;
        if (res.ok) {
          const data = await res.json();
          setShipments(Array.isArray(data) ? data : []);
          setFetchError('');
        } else {
          setFetchError('Failed to load shipment history. Please retry.');
        }
      } catch (err) {
        if (!ignore) {
          logClient.error('shipping_fetch_failed', {
            error: err instanceof Error ? err.message : String(err),
          });
          setFetchError('Network error while loading shipments.');
        }
      } finally {
        if (!ignore) setLoading(false);
      }
    }

    void loadShipments();
    return () => {
      ignore = true;
    };
  }, [authStatus, router, reloadTick]);

  const updateFormField = (patch: Partial<typeof DEFAULT_FORM>) => {
    setFormData((prev) => ({ ...prev, ...patch }));
    if (
      rates.length > 0 ||
      selectedRateId ||
      confirmPurchase ||
      correctedAddress ||
      validationWarnings.length > 0 ||
      validationErrors.length > 0 ||
      formError
    ) {
      setRates([]);
      setSelectedRateId('');
      setShowAllRates(false);
      setConfirmPurchase(false);
      setCorrectedAddress(null);
      setValidationWarnings([]);
      setValidationErrors([]);
      setFormError('');
    }
  };

  const validateForm = (): string[] => {
    const errors: string[] = [];
    const { order_number, customer_name, street, city, state, zip, weight, length, width, height } = formData;

    if (!order_number.trim()) errors.push('Order / Reference # is required');
    if (!customer_name.trim()) errors.push('Recipient name is required');
    else if (customer_name.trim().length < 2) errors.push('Recipient name is too short');

    if (!street.trim()) errors.push('Street address is required');
    else if (street.trim().length < 3) errors.push('Street address seems too short');

    if (!city.trim()) errors.push('City is required');
    else if (city.trim().length < 2) errors.push('City name seems too short');

    if (!state.trim()) errors.push('State is required');
    else if (!/^[A-Z]{2}$/.test(state.trim().toUpperCase())) errors.push('State must be a 2-letter code (e.g., IA)');

    if (!zip.trim()) errors.push('ZIP code is required');
    else if (!/^\d{5}(-\d{4})?$/.test(zip.trim())) errors.push('ZIP must be 5 digits or ZIP+4 (e.g., 50801)');

    for (const [label, raw] of [
      ['Weight (oz)', weight],
      ['Length (in)', length],
      ['Width (in)', width],
      ['Height (in)', height],
    ] as const) {
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0.1 || n > 2000) {
        errors.push(`${label} must be between 0.1 and 2000`);
      }
    }

    return errors;
  };

  const copyLabelUrl = async (url: string, id: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(id);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedId(null), 1500);
    } catch (err) {
      logClient.error('shipping_copy_label_failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleGetRates = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    setRates([]);
    setSelectedRateId('');
    setConfirmPurchase(false);
    setValidationErrors([]);
    setValidationWarnings([]);
    setCorrectedAddress(null);

    const errors = validateForm();
    if (errors.length > 0) {
      setValidationErrors(errors);
      return;
    }

    setIsGenerating(true);
    try {
      const res = await fetch('/api/shipping/rates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...formData,
          order_number: formData.order_number.trim(),
          customer_name: formData.customer_name.trim(),
          state: formData.state.trim().toUpperCase(),
          zip: formData.zip.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        if (Array.isArray(data.validation_warnings) && data.validation_warnings.length > 0) {
          setValidationWarnings(data.validation_warnings);
        }
        if (data.corrected_address) {
          setCorrectedAddress(data.corrected_address);
          setFormData((prev) => ({ ...prev, ...data.corrected_address }));
        }
        const sorted = ((data.rates || []) as Rate[]).sort(
          (a, b) => parseFloat(a.amount) - parseFloat(b.amount)
        );
        if (sorted.length > 0) {
          setRates(sorted);
          const gaRate = sorted.find(
            (r) =>
              r.servicelevel.token === 'usps_ground_advantage' ||
              r.servicelevel.name.toLowerCase().includes('ground advantage')
          );
          setSelectedRateId(gaRate ? gaRate.object_id : sorted[0].object_id);
          setShowAllRates(false);
        } else {
          setFormError('No carrier shipping rates found for this address and parcel size.');
        }
      } else {
        setFormError(
          data.details ? `${data.error || 'Address Error'}: ${data.details}` : data.error || 'Failed to fetch rates'
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error fetching rates';
      logClient.error('shipping_rates_failed', { error: msg });
      setFormError(msg);
    } finally {
      setIsGenerating(false);
    }
  };

  const handlePurchaseRate = async () => {
    if (!selectedRateId) return;
    if (!confirmPurchase) {
      setConfirmPurchase(true);
      return;
    }

    setIsGenerating(true);
    setFormError('');
    try {
      const res = await fetch('/api/shipping/purchase', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...formData,
          order_number: formData.order_number.trim(),
          customer_name: formData.customer_name.trim(),
          state: formData.state.trim().toUpperCase(),
          zip: formData.zip.trim(),
          rate_id: selectedRateId,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setCreatedBanner({
          tracking_number: data.tracking_number || '',
          label_url: data.label_url || '',
          order_number: formData.order_number.trim(),
          customer_name: formData.customer_name.trim(),
        });
        setFormData(DEFAULT_FORM);
        setRates([]);
        setSelectedRateId('');
        setConfirmPurchase(false);
        setCorrectedAddress(null);
        setValidationWarnings([]);
        setShowForm(false);
        setLoading(true);
        setReloadTick((t) => t + 1);
      } else {
        logClient.error('shipping_purchase_failed', {
          orderNumber: formData.order_number,
          error: data.error,
          details: data.details,
        });
        const detailMsg = data.details?.messages?.[0]?.text || data.details?.message || '';
        setFormError((data.error || 'Failed to purchase label') + (detailMsg ? `: ${detailMsg}` : ''));
        setConfirmPurchase(false);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error purchasing label';
      logClient.error('shipping_purchase_error', { orderNumber: formData.order_number, error: msg });
      setFormError(msg);
      setConfirmPurchase(false);
    } finally {
      setIsGenerating(false);
    }
  };

  const toggleExtraRates = () => {
    if (showAllRates) {
      const collapsed = rates.filter((r) => isPrimaryRate(r, rates));
      if (!collapsed.some((r) => r.object_id === selectedRateId) && collapsed[0]) {
        setSelectedRateId(collapsed[0].object_id);
      }
      setConfirmPurchase(false);
      setShowAllRates(false);
    } else {
      setShowAllRates(true);
    }
  };

  const visibleRates = rates.filter((r) => (showAllRates ? true : isPrimaryRate(r, rates)));
  const selectedRate = rates.find((r) => r.object_id === selectedRateId);

  const filteredShipments = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return shipments;
    return shipments.filter(
      (s) =>
        s.order_number?.toLowerCase().includes(q) ||
        s.customer_name?.toLowerCase().includes(q) ||
        s.tracking_number?.toLowerCase().includes(q) ||
        s.city?.toLowerCase().includes(q) ||
        s.zip?.toLowerCase().includes(q)
    );
  }, [shipments, searchTerm]);

  if (authStatus === 'loading' || loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen bg-slate-50 dark:bg-slate-950 gap-4">
        <div className="h-12 w-12 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
        <p className="font-black text-[10px] uppercase tracking-widest text-slate-400">Loading Shipping Desk</p>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-8 max-w-[1600px] mx-auto min-h-screen">
      <header className="flex flex-wrap justify-between items-end gap-6 mb-10">
        <div>
          <div className="flex items-center gap-3 mb-2">
            <div className="h-3 w-3 bg-blue-600 rounded-full" />
            <p className="text-[10px] font-black uppercase tracking-[0.2em] text-slate-500 dark:text-slate-400">
              USPS Dispatch & History
            </p>
          </div>
          <h1 className="text-4xl sm:text-6xl font-black text-slate-900 dark:text-white tracking-tighter italic uppercase">
            Shipping Tool
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Filter shipments..."
            aria-label="Filter shipments"
            className="px-4 py-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl text-xs font-bold text-slate-700 dark:text-slate-100 placeholder:text-slate-400 outline-none focus:ring-2 focus:ring-blue-500"
          />
          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
            className="flex items-center gap-2 px-6 py-3.5 bg-slate-900 dark:bg-blue-600 text-white rounded-2xl font-black uppercase text-[10px] tracking-widest hover:bg-blue-600 dark:hover:bg-blue-500 transition-all shadow-lg shadow-slate-200 dark:shadow-none"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d={showForm ? 'M6 18L18 6M6 6l12 12' : 'M12 4v16m8-8H4'}
              />
            </svg>
            {showForm ? 'Close Form' : 'Create Label'}
          </button>
        </div>
      </header>

      {createdBanner && (
        <div className="mb-8 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 p-6 rounded-[2rem] flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-[10px] font-black uppercase tracking-widest text-emerald-600 dark:text-emerald-400 mb-1">
              Label Created — {createdBanner.order_number} · {createdBanner.customer_name}
            </p>
            <p className="font-black text-slate-900 dark:text-white text-lg italic uppercase break-all">
              {createdBanner.tracking_number}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            {createdBanner.label_url && (
              <>
                <button
                  type="button"
                  onClick={() => copyLabelUrl(createdBanner.label_url, 'banner')}
                  className="px-4 py-2.5 bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-700 rounded-xl text-[10px] font-black uppercase tracking-widest text-slate-700 dark:text-slate-200 hover:border-blue-400"
                >
                  {copiedId === 'banner' ? 'Copied!' : 'Copy Label URL'}
                </button>
                <a
                  href={createdBanner.label_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-6 py-2.5 bg-slate-900 dark:bg-blue-600 text-white rounded-xl text-[10px] font-black uppercase tracking-widest hover:bg-blue-600"
                >
                  Print Label
                </a>
              </>
            )}
            <button
              type="button"
              onClick={() => setCreatedBanner(null)}
              aria-label="Dismiss new label banner"
              className="text-emerald-600 dark:text-emerald-400 font-black px-2 text-lg"
            >
              ×
            </button>
          </div>
        </div>
      )}

      {fetchError && (
        <div className="mb-8 bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-200 px-5 py-4 rounded-2xl flex items-center justify-between gap-4">
          <p className="text-xs font-bold">{fetchError}</p>
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              setReloadTick((t) => t + 1);
            }}
            className="text-[10px] font-black uppercase tracking-widest underline"
          >
            Retry
          </button>
        </div>
      )}

      {showForm && (
        <form
          onSubmit={handleGetRates}
          className="mb-10 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 sm:p-8 rounded-[2.5rem] shadow-xl shadow-slate-200/50 dark:shadow-none"
        >
          <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
            <div>
              <p className="text-[10px] font-black uppercase tracking-widest text-blue-600 dark:text-blue-400">
                Standalone Label Generator
              </p>
              <h2 className="text-2xl font-black text-slate-900 dark:text-white uppercase italic">
                New Shipping Label
              </h2>
            </div>
            <button
              type="button"
              onClick={() => updateFormField({ order_number: generateManualRef() })}
              className="px-4 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-blue-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-xl text-[10px] font-black uppercase tracking-widest transition-colors"
            >
              Auto-Gen Ref #
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-4">
            <input
              type="text"
              aria-label="Order or Reference Number"
              placeholder="Order / Ref # (e.g. MANUAL-001)"
              value={formData.order_number}
              onChange={(e) => updateFormField({ order_number: e.target.value })}
              className="bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-xl px-4 py-3 text-sm font-bold text-slate-700 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500 uppercase"
            />
            <input
              type="text"
              aria-label="Recipient Name"
              placeholder="Recipient Full Name"
              value={formData.customer_name}
              onChange={(e) => updateFormField({ customer_name: e.target.value })}
              className="bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-xl px-4 py-3 text-sm font-bold text-slate-700 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500 uppercase"
            />
            <input
              type="text"
              aria-label="Street Address"
              placeholder="Street Address"
              value={formData.street}
              onChange={(e) => updateFormField({ street: e.target.value })}
              className="lg:col-span-2 bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-xl px-4 py-3 text-sm font-bold text-slate-700 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500 uppercase"
            />
            <input
              type="text"
              aria-label="City"
              placeholder="City"
              value={formData.city}
              onChange={(e) => updateFormField({ city: e.target.value })}
              className="bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-xl px-4 py-3 text-sm font-bold text-slate-700 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500 uppercase"
            />
            <div className="flex gap-2">
              <input
                type="text"
                aria-label="State"
                placeholder="ST"
                maxLength={2}
                value={formData.state}
                onChange={(e) => updateFormField({ state: e.target.value })}
                className="w-20 bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-xl px-4 py-3 text-sm font-bold text-slate-700 dark:text-slate-100 text-center outline-none focus:ring-2 focus:ring-blue-500 uppercase"
              />
              <input
                type="text"
                aria-label="ZIP Code"
                placeholder="ZIP"
                value={formData.zip}
                onChange={(e) => updateFormField({ zip: e.target.value })}
                className="flex-1 bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-xl px-4 py-3 text-sm font-bold text-slate-700 dark:text-slate-100 text-center font-mono outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 pt-4 border-t border-slate-100 dark:border-slate-800 mb-5">
            <div className="space-y-1">
              <p className="text-[9px] font-black uppercase text-slate-400 ml-1">Weight (oz)</p>
              <input
                type="number"
                aria-label="Weight (oz)"
                min="0.1"
                step="0.1"
                value={formData.weight}
                onChange={(e) => updateFormField({ weight: e.target.value })}
                className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-xl px-4 py-3 text-sm font-bold text-slate-700 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div className="space-y-1">
              <p className="text-[9px] font-black uppercase text-slate-400 ml-1">L (in)</p>
              <input
                type="number"
                aria-label="Length (in)"
                min="0.1"
                step="0.1"
                value={formData.length}
                onChange={(e) => updateFormField({ length: e.target.value })}
                className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-xl px-4 py-3 text-sm font-bold text-slate-700 dark:text-slate-100 font-mono outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div className="space-y-1">
              <p className="text-[9px] font-black uppercase text-slate-400 ml-1">W (in)</p>
              <input
                type="number"
                aria-label="Width (in)"
                min="0.1"
                step="0.1"
                value={formData.width}
                onChange={(e) => updateFormField({ width: e.target.value })}
                className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-xl px-4 py-3 text-sm font-bold text-slate-700 dark:text-slate-100 font-mono outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div className="space-y-1">
              <p className="text-[9px] font-black uppercase text-slate-400 ml-1">H (in)</p>
              <input
                type="number"
                aria-label="Height (in)"
                min="0.1"
                step="0.1"
                value={formData.height}
                onChange={(e) => updateFormField({ height: e.target.value })}
                className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-xl px-4 py-3 text-sm font-bold text-slate-700 dark:text-slate-100 font-mono outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>

          {validationErrors.length > 0 && (
            <div className="mb-4 p-4 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-xs font-bold space-y-1">
              {validationErrors.map((err, idx) => (
                <div key={idx}>{err}</div>
              ))}
            </div>
          )}

          {(correctedAddress || validationWarnings.length > 0) && (
            <div className="mb-4 space-y-2">
              {correctedAddress && (
                <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300 text-xs font-bold">
                  <span className="font-black uppercase tracking-wider mr-2">USPS Standardized Address Applied:</span>
                  <span className="uppercase">
                    {correctedAddress.street}, {correctedAddress.city}, {correctedAddress.state} {correctedAddress.zip}
                  </span>
                </div>
              )}
              {validationWarnings.length > 0 && (
                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 text-amber-800 dark:text-amber-300 text-[11px] font-bold">
                  {validationWarnings.map((w, idx) => (
                    <div key={idx}>{w}</div>
                  ))}
                </div>
              )}
            </div>
          )}

          {formError && (
            <p className="text-red-600 dark:text-red-400 text-xs font-black uppercase mb-4">{formError}</p>
          )}

          {rates.length > 0 ? (
            <div className="space-y-3 bg-slate-50 dark:bg-slate-800/70 p-4 rounded-2xl border border-slate-100 dark:border-slate-800">
              <p className="text-[10px] font-black uppercase text-blue-600 dark:text-blue-400 tracking-widest mb-2 ml-1">
                Available Shipping Methods
              </p>
              {visibleRates.map((rate) => (
                <label
                  key={rate.object_id}
                  className={`flex items-center justify-between p-4 rounded-xl border-2 transition-all cursor-pointer ${
                    selectedRateId === rate.object_id
                      ? 'bg-white dark:bg-slate-900 border-blue-600 shadow-sm'
                      : 'bg-transparent border-transparent hover:border-slate-200 dark:hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <input
                      type="radio"
                      name="standalone-rate"
                      checked={selectedRateId === rate.object_id}
                      onChange={() => {
                        setSelectedRateId(rate.object_id);
                        setConfirmPurchase(false);
                      }}
                      className="w-4 h-4 text-blue-600"
                    />
                    <div>
                      <p className="font-black text-xs text-slate-900 dark:text-slate-100 uppercase italic leading-none mb-1">
                        <span className="text-blue-600 dark:text-blue-400 mr-2">{rate.provider}</span>
                        {rate.servicelevel.name}
                      </p>
                      <p className="text-[9px] font-bold text-slate-400 uppercase">{rate.duration_terms}</p>
                    </div>
                  </div>
                  <p className="font-black text-slate-900 dark:text-slate-100 text-base">${rate.amount}</p>
                </label>
              ))}

              {rates.length > 1 && (
                <button
                  type="button"
                  onClick={toggleExtraRates}
                  className="w-full py-2 text-[9px] font-black uppercase tracking-widest text-slate-400 hover:text-blue-600 transition-colors"
                >
                  {showAllRates ? 'Hide more options' : 'Show more carrier options'}
                </button>
              )}

              <button
                type="button"
                onClick={handlePurchaseRate}
                disabled={isGenerating || !selectedRateId}
                className={`w-full mt-2 text-white px-4 py-4 rounded-xl text-[10px] font-black uppercase tracking-widest disabled:opacity-50 transition-all flex items-center justify-center gap-2 ${
                  confirmPurchase ? 'bg-red-600 hover:bg-red-700' : 'bg-blue-600 hover:bg-slate-900'
                }`}
              >
                {isGenerating
                  ? 'Purchasing...'
                  : confirmPurchase && selectedRate
                    ? `Click Again to Charge $${selectedRate.amount} (${selectedRate.provider})`
                    : selectedRate
                      ? `Purchase ${selectedRate.provider} ${selectedRate.servicelevel.name} ($${selectedRate.amount})`
                      : 'Confirm & Purchase Label'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setRates([]);
                  setSelectedRateId('');
                  setConfirmPurchase(false);
                }}
                className="w-full text-center py-2 text-[9px] font-black uppercase text-slate-400 hover:text-red-500 transition-colors"
              >
                Cancel Rates
              </button>
            </div>
          ) : (
            <button
              type="submit"
              disabled={isGenerating}
              className="w-full bg-slate-900 dark:bg-blue-600 text-white px-6 py-4 rounded-xl text-[10px] font-black uppercase tracking-widest hover:bg-blue-600 dark:hover:bg-blue-500 disabled:opacity-50 transition-all"
            >
              {isGenerating ? 'Validating Address & Fetching Rates...' : 'Compare Carrier Rates'}
            </button>
          )}
        </form>
      )}

      {filteredShipments.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border-2 border-dashed border-slate-200 dark:border-slate-700 rounded-[3rem] p-16 text-center">
          <h3 className="text-2xl font-black text-slate-900 dark:text-white uppercase italic">No Shipments Found</h3>
          <p className="text-slate-500 dark:text-slate-400 font-bold mt-2 text-sm">
            {searchTerm ? `No shipments match "${searchTerm}".` : 'Purchased shipping labels will appear here.'}
          </p>
        </div>
      ) : (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-[2.5rem] shadow-xl shadow-slate-200/40 dark:shadow-none overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 dark:border-slate-800 text-[10px] font-black uppercase tracking-widest text-slate-400">
                  <th className="p-6">Order / Date</th>
                  <th className="p-6">Recipient & Address</th>
                  <th className="p-6">Tracking Number</th>
                  <th className="p-6 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredShipments.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors">
                    <td className="p-6 align-top">
                      <p className="font-black text-blue-600 dark:text-blue-400 text-sm uppercase italic">
                        {s.order_number}
                      </p>
                      <p className="text-[11px] font-bold text-slate-400 mt-1">
                        {formatLocalDateTime(s.created_at) || s.created_at}
                      </p>
                    </td>
                    <td className="p-6 align-top">
                      <p className="text-sm font-black text-slate-900 dark:text-white uppercase mb-1">
                        {s.customer_name}
                      </p>
                      <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase leading-relaxed">
                        {s.street}
                        <br />
                        {s.city}, {s.state} {s.zip}
                      </p>
                    </td>
                    <td className="p-6 align-top">
                      <div className="inline-flex items-center gap-2 bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-300 px-4 py-2 rounded-xl border border-blue-100 dark:border-blue-800/60">
                        <span className="text-xs font-black tracking-tight uppercase">{s.tracking_number}</span>
                      </div>
                      {s.label_url && (
                        <div className="mt-2">
                          <button
                            type="button"
                            onClick={() => copyLabelUrl(s.label_url, s.id)}
                            className="text-[9px] font-bold text-slate-500 dark:text-slate-400 hover:text-blue-600 transition-colors flex items-center gap-1"
                            title="Copy label URL"
                          >
                            {copiedId === s.id ? (
                              <span className="text-emerald-600 dark:text-emerald-400">Copied!</span>
                            ) : (
                              <span>Copy Label URL</span>
                            )}
                          </button>
                        </div>
                      )}
                    </td>
                    <td className="p-6 align-top text-right">
                      <div className="flex flex-wrap gap-2 justify-end">
                        <a
                          href={`https://tools.usps.com/go/TrackConfirmAction?tLabels=${encodeURIComponent(s.tracking_number)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="p-3 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-300 hover:text-blue-600 rounded-2xl transition-all"
                          title="Track Package"
                          aria-label={`Track package ${s.tracking_number}`}
                        >
                          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth={2}
                              d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z"
                            />
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth={2}
                              d="M15 11a3 3 0 11-6 0 3 3 0 016 0z"
                            />
                          </svg>
                        </a>
                        {s.label_url && (
                          <a
                            href={s.label_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="bg-slate-900 dark:bg-blue-600 text-white px-6 py-3 rounded-2xl text-[10px] font-black uppercase tracking-widest hover:bg-blue-600 dark:hover:bg-blue-500 transition-all"
                          >
                            Print Label
                          </a>
                        )}
                        {s.order_number && !s.order_number.startsWith('MANUAL') && (
                          <Link
                            href={`/orders/details?order_number=${encodeURIComponent(s.order_number)}`}
                            className="p-3 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-300 hover:text-blue-600 rounded-2xl transition-all"
                            title="View Associated Order"
                            aria-label={`View order ${s.order_number}`}
                          >
                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={2}
                                d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
                              />
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={2}
                                d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"
                              />
                            </svg>
                          </Link>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
