"use client";

import { useEffect, useState, useRef, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { getPrinterQualityImage } from '@/utils/wixUtils';
import { logClient } from '@/utils/clientLogger';
import Image from 'next/image';
import { useSession } from 'next-auth/react';
import { PriorityControl } from '@/components/PriorityControl';
import { DeleteConfirmModal, DeleteTarget } from '@/components/DeleteConfirmModal';
import { ColorVariantBadge } from '@/components/ColorVariantBadge';
import { isPdfUrl } from '@/utils/variantUtils';

interface Order {
  id: string;
  order_number: string;
  customer_name: string;
  product_name: string;
  variant: string;
  image_url: string;
  image_url2?: string | null;
  image_url3?: string | null;
  image_url4?: string | null;
  status: OrderStatus;
  quantity: number;
  created_at: string;
  notes?: string;
  print_name?: string;
  is_priority?: number;
  priority_by?: string;
  priority_at?: string;
  priority_note?: string;
  batch_is_priority?: number;
  batch_priority_by?: string;
  batch_priority_at?: string;
  batch_priority_note?: string;
}

type OrderStatus = 'RECEIVED' | 'ORDERING' | 'PRINTING' | 'STAGING' | 'PRODUCTION' | 'COMPLETED' | 'ARCHIVED';

const NEXT_STAGE_MAP: Record<OrderStatus, OrderStatus | null> = {
  RECEIVED: 'ORDERING',
  ORDERING: 'PRINTING',
  PRINTING: 'STAGING',
  STAGING: 'PRODUCTION',
  PRODUCTION: 'COMPLETED',
  COMPLETED: 'ARCHIVED',
  ARCHIVED: null,
};

interface Rate {
  object_id: string;
  provider: string;
  servicelevel: { name: string; token: string };
  amount: string;
  currency: string;
  duration_terms: string;
}

function ShippingBlock({
  orderNumber,
  customerName,
  initialShipment = null,
}: {
  orderNumber: string;
  customerName: string;
  initialShipment?: { tracking_number?: string; label_url?: string } | null;
}) {
  const [loading, setLoading] = useState(false);
  const [address, setAddress] = useState({
    street: '',
    city: '',
    state: '',
    zip: '',
    weight: '7',
    length: '12',
    width: '11',
    height: '2',
  });
  const [purchasedShipment, setPurchasedShipment] = useState<{ tracking_number?: string; label_url?: string } | null>(null);
  const shipment = purchasedShipment ?? initialShipment;
  const [error, setError] = useState("");
  const [validationWarnings, setValidationWarnings] = useState<string[]>([]);
  const [correctedAddress, setCorrectedAddress] = useState<{ street: string; city: string; state: string; zip: string } | null>(null);
  const [rates, setRates] = useState<Rate[]>([]);
  const [selectedRateId, setSelectedRateId] = useState<string>("");
  const [showAllRates, setShowAllRates] = useState(false);
  const [confirmPurchase, setConfirmPurchase] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const updateAddressField = (patch: Partial<typeof address>) => {
    setAddress(prev => ({ ...prev, ...patch }));
    if (rates.length > 0 || selectedRateId || confirmPurchase) {
      setRates([]);
      setSelectedRateId("");
      setShowAllRates(false);
      setConfirmPurchase(false);
      setCorrectedAddress(null);
      setValidationWarnings([]);
    }
  };

  const copyLabelUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1500);
    } catch (err) {
      logClient.error('details_copy_label_failed', { error: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleGetRates = async () => {
    setError("");
    setValidationWarnings([]);
    setCorrectedAddress(null);
    setConfirmPurchase(false);

    const stateClean = address.state.trim().toUpperCase();
    const zipClean = address.zip.trim();
    if (!/^[A-Z]{2}$/.test(stateClean)) {
      setError("Enter a valid 2-letter US state code (e.g., IA).");
      return;
    }
    if (!/^\d{5}(-\d{4})?$/.test(zipClean)) {
      setError("Enter a valid 5-digit or ZIP+4 US postal code.");
      return;
    }

    setLoading(true);
    setRates([]);
    try {
      const res = await fetch('/api/shipping/rates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_number: orderNumber, customer_name: customerName, ...address, state: stateClean, zip: zipClean }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        if (Array.isArray(data.validation_warnings) && data.validation_warnings.length > 0) {
          setValidationWarnings(data.validation_warnings);
        }
        if (data.corrected_address) {
          setCorrectedAddress(data.corrected_address);
          setAddress(prev => ({ ...prev, ...data.corrected_address }));
        }
        if (data.rates && data.rates.length > 0) {
          const sorted = (data.rates || []).sort((a: Rate, b: Rate) => parseFloat(a.amount) - parseFloat(b.amount));
          setRates(sorted);
          const gaRate = sorted.find((r: Rate) =>
            r.servicelevel.token === 'usps_ground_advantage' ||
            r.servicelevel.name.toLowerCase().includes("ground advantage")
          );
          if (gaRate) setSelectedRateId(gaRate.object_id);
          else if (sorted.length > 0) setSelectedRateId(sorted[0].object_id);
          setShowAllRates(false);
        } else {
          setError("No carrier shipping rates found for this address and parcel size.");
        }
      } else {
        setError(data.details ? `${data.error || 'Address Error'}: ${data.details}` : (data.error || "Failed to fetch rates"));
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Network error fetching rates';
      logClient.error('details_rates_failed', { orderNumber, error: msg });
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  const handlePurchaseRate = async () => {
    if (!selectedRateId) return;
    if (!confirmPurchase) {
      setConfirmPurchase(true);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await fetch('/api/shipping/purchase', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_number: orderNumber, customer_name: customerName, ...address, rate_id: selectedRateId }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setPurchasedShipment(data);
        setRates([]);
        setConfirmPurchase(false);
      } else {
        logClient.error('details_purchase_failed', { orderNumber, error: data.error, details: data.details });
        const detailMsg = data.details?.messages?.[0]?.text || data.details?.message || "";
        setError((data.error || "Failed to purchase label") + (detailMsg ? `: ${detailMsg}` : ""));
        setConfirmPurchase(false);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Network error purchasing label';
      logClient.error('details_purchase_error', { orderNumber, error: msg });
      setError(msg);
      setConfirmPurchase(false);
    } finally {
      setLoading(false);
    }
  };

  if (shipment?.tracking_number) {
    return (
      <div className="bg-green-50 dark:bg-emerald-950/30 border border-green-200 dark:border-emerald-800/60 p-6 rounded-[2rem] flex flex-wrap items-center justify-between gap-4 mt-4 shadow-sm">
        <div className="min-w-0">
          <p className="text-[10px] font-black uppercase text-green-600 dark:text-emerald-400 tracking-widest mb-1">Shipping Label Generated</p>
          <div className="flex items-center gap-2">
            <p className="font-black text-slate-900 dark:text-slate-100 text-lg italic uppercase break-all">{shipment.tracking_number}</p>
            <a
              href={`https://tools.usps.com/go/TrackConfirmAction?tLabels=${shipment.tracking_number}`}
              target="_blank"
              rel="noopener noreferrer"
              className="p-2 bg-white dark:bg-slate-900 border border-green-100 dark:border-emerald-800 text-green-600 dark:text-emerald-400 rounded-lg hover:bg-green-100 dark:hover:bg-emerald-900/40 transition-all shrink-0"
              title="Track Shipment"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
            </a>
          </div>
          <button
            onClick={() => shipment.label_url && copyLabelUrl(shipment.label_url)}
            className="mt-2 text-[9px] font-bold text-slate-500 dark:text-slate-400 hover:text-blue-600 transition-colors flex items-center gap-1"
            title="Copy label URL"
          >
            {copied ? (
              <>
                <svg className="w-3 h-3 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>
                <span className="text-green-600">Copied!</span>
              </>
            ) : (
              <>
                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" /></svg>
                Copy Label URL
              </>
            )}
          </button>
        </div>
        <a href={shipment.label_url} target="_blank" rel="noopener noreferrer" className="bg-slate-900 dark:bg-blue-600 text-white px-6 py-3 rounded-2xl text-[10px] font-black uppercase tracking-widest hover:bg-blue-600 dark:hover:bg-blue-500 transition-all shadow-lg shadow-blue-100 dark:shadow-none shrink-0">Print Label</a>
      </div>
    );
  }

  const visibleRates = rates.filter((r) => {
    if (showAllRates) return true;
    const isGA = r.servicelevel.token.includes('usps_ground') || (r.provider.toLowerCase() === 'usps' && r.servicelevel.name.toLowerCase().includes("ground"));
    const gaRate = rates.find(r2 => r2.servicelevel.token.includes('usps_ground') || (r2.provider.toLowerCase() === 'usps' && r2.servicelevel.name.toLowerCase().includes("ground")));
    if (!gaRate) return true;
    return isGA || parseFloat(r.amount) < parseFloat(gaRate.amount || "999");
  });

  const selectedRate = rates.find((r) => r.object_id === selectedRateId);

  const toggleExtraRates = () => {
    if (showAllRates) {
      const collapsed = rates.filter((r) => {
        const isGA = r.servicelevel.token.includes('usps_ground') || (r.provider.toLowerCase() === 'usps' && r.servicelevel.name.toLowerCase().includes("ground"));
        const gaRate = rates.find(r2 => r2.servicelevel.token.includes('usps_ground') || (r2.provider.toLowerCase() === 'usps' && r2.servicelevel.name.toLowerCase().includes("ground")));
        if (!gaRate) return true;
        return isGA || parseFloat(r.amount) < parseFloat(gaRate.amount || "999");
      });
      if (!collapsed.some((r) => r.object_id === selectedRateId) && collapsed[0]) {
        setSelectedRateId(collapsed[0].object_id);
      }
      setConfirmPurchase(false);
      setShowAllRates(false);
    } else {
      setShowAllRates(true);
    }
  };

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 rounded-[2.5rem] shadow-xl shadow-slate-200/50 dark:shadow-none mt-4 overflow-hidden">
      <p className="text-[10px] font-black uppercase text-slate-400 tracking-widest mb-4 flex items-center gap-2">
        <svg className="w-3 h-3 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 8h14M5 8a2 2 0 110-4h14a2 2 0 110 4M5 8v10a2 2 0 002 2h10a2 2 0 002-2V8m-9 4h4" /></svg>
        Purchase Shipping Label
      </p>
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-4">
        <input type="text" aria-label="Street Address" placeholder="Street Address" className="md:col-span-2 bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-xl px-4 py-3 text-sm font-bold text-slate-700 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500 transition-all placeholder:text-slate-400 uppercase" value={address.street} onChange={e => updateAddressField({ street: e.target.value })} />
        <input type="text" aria-label="City" placeholder="City" className="bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-xl px-4 py-3 text-sm font-bold text-slate-700 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500 transition-all placeholder:text-slate-400 uppercase" value={address.city} onChange={e => updateAddressField({ city: e.target.value })} />
        <div className="flex gap-2">
          <input type="text" aria-label="State" placeholder="ST" className="w-16 bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-xl px-4 py-3 text-sm font-bold text-slate-700 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500 transition-all placeholder:text-slate-400 text-center uppercase" value={address.state} maxLength={2} onChange={e => updateAddressField({ state: e.target.value })} />
          <input type="text" aria-label="ZIP Code" placeholder="ZIP" className="flex-1 bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-xl px-4 py-3 text-sm font-bold text-slate-700 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500 transition-all placeholder:text-slate-400 text-center font-mono" value={address.zip} onChange={e => updateAddressField({ zip: e.target.value })} />
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-4 pt-4 border-t border-slate-50 dark:border-slate-800">
        <div className="space-y-1">
          <p className="text-[9px] font-black uppercase text-slate-400 ml-1">Weight (oz)</p>
          <input type="number" aria-label="Weight (oz)" min="0.1" step="0.1" placeholder="OZ" className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-xl px-4 py-3 text-sm font-bold text-slate-700 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500 transition-all placeholder:text-slate-400" value={address.weight} onChange={e => updateAddressField({ weight: e.target.value })} />
        </div>
        <div className="space-y-1">
          <p className="text-[9px] font-black uppercase text-slate-400 ml-1">L (in)</p>
          <input type="number" aria-label="Length (in)" min="0.1" step="0.1" placeholder="L" className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-xl px-4 py-3 text-sm font-bold text-slate-700 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500 transition-all font-mono placeholder:text-slate-400" value={address.length} onChange={e => updateAddressField({ length: e.target.value })} />
        </div>
        <div className="space-y-1">
          <p className="text-[9px] font-black uppercase text-slate-400 ml-1">W (in)</p>
          <input type="number" aria-label="Width (in)" min="0.1" step="0.1" placeholder="W" className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-xl px-4 py-3 text-sm font-bold text-slate-700 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500 transition-all font-mono placeholder:text-slate-400" value={address.width} onChange={e => updateAddressField({ width: e.target.value })} />
        </div>
        <div className="space-y-1">
          <p className="text-[9px] font-black uppercase text-slate-400 ml-1">H (in)</p>
          <input type="number" aria-label="Height (in)" min="0.1" step="0.1" placeholder="H" className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-xl px-4 py-3 text-sm font-bold text-slate-700 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500 transition-all font-mono placeholder:text-slate-400" value={address.height} onChange={e => updateAddressField({ height: e.target.value })} />
        </div>
      </div>

      {(correctedAddress || validationWarnings.length > 0) && (
        <div className="mb-4 space-y-2">
          {correctedAddress && (
            <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300 text-xs font-bold">
              <span className="font-black uppercase tracking-wider mr-2">USPS Standardized Address Applied:</span>
              <span className="uppercase">{correctedAddress.street}, {correctedAddress.city}, {correctedAddress.state} {correctedAddress.zip}</span>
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

      {rates.length > 0 && (
        <div className="mt-6 space-y-3 bg-slate-50 dark:bg-slate-800/70 p-4 rounded-2xl border border-slate-100 dark:border-slate-800">
          <p className="text-[10px] font-black uppercase text-blue-600 dark:text-blue-400 tracking-widest mb-3 ml-1">Available Shipping Methods</p>
          {visibleRates.map(rate => (
            <label key={rate.object_id} className={`flex items-center justify-between p-4 rounded-xl border-2 transition-all cursor-pointer ${selectedRateId === rate.object_id ? 'bg-white dark:bg-slate-900 border-blue-600 shadow-sm' : 'bg-transparent border-transparent hover:border-slate-200 dark:hover:border-slate-700'}`}>
              <div className="flex items-center gap-3">
                <input
                  type="radio"
                  name={`order-rate-${orderNumber}-${customerName}`}
                  checked={selectedRateId === rate.object_id}
                  onChange={() => { setSelectedRateId(rate.object_id); setConfirmPurchase(false); }}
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
            <button type="button" onClick={toggleExtraRates} className="w-full py-2 text-[9px] font-black uppercase tracking-widest text-slate-400 hover:text-blue-600 transition-colors">
              {showAllRates ? 'Hide more options' : 'Show more carrier options'}
            </button>
          )}

          <button
            onClick={handlePurchaseRate}
            disabled={loading || !selectedRateId}
            className={`w-full mt-2 text-white px-4 py-4 rounded-xl text-[10px] font-black uppercase tracking-widest disabled:opacity-50 transition-all flex items-center justify-center gap-2 shadow-lg shadow-blue-100 dark:shadow-none ${
              confirmPurchase ? 'bg-red-600 hover:bg-red-700' : 'bg-blue-600 hover:bg-slate-900'
            }`}
          >
            {loading
              ? <span className="animate-spin text-lg">⚙️</span>
              : confirmPurchase && selectedRate
                ? `Click Again to Charge $${selectedRate.amount} (${selectedRate.provider})`
                : selectedRate
                  ? `Purchase ${selectedRate.provider} ${selectedRate.servicelevel.name} ($${selectedRate.amount})`
                  : 'Confirm & Purchase Label'}
          </button>
          <button
            type="button"
            onClick={() => { setRates([]); setConfirmPurchase(false); }}
            className="w-full text-center py-2 text-[9px] font-black uppercase text-slate-400 hover:text-red-500 transition-colors"
          >
            Cancel
          </button>
        </div>
      )}

      {error && <p className="text-red-600 dark:text-red-400 text-[10px] font-black uppercase mt-3 px-2">{error}</p>}

      {!rates.length && (
        <button
          onClick={handleGetRates}
          disabled={loading || !address.street || !address.city || !address.state || !address.zip || !address.weight}
          className="w-full bg-slate-900 dark:bg-blue-600 text-white px-4 py-4 rounded-xl text-[10px] font-black uppercase tracking-widest hover:bg-blue-600 dark:hover:bg-blue-500 disabled:opacity-50 disabled:hover:bg-slate-900 transition-all flex items-center justify-center gap-2 mt-2"
        >
          {loading ? <span className="animate-pulse">Comparing Rates...</span> : 'Compare Carrier Rates'}
        </button>
      )}
    </div>
  );
}

function DetailContent({ orderNumber }: { orderNumber: string | null }) {
  const { data: session } = useSession();
  const isAdmin = (session?.user as { role?: string })?.role === 'ADMIN' || (session?.user as { role?: string })?.role === 'MANAGER';
  const [items, setItems] = useState<Order[]>([]);
  const [loading, setLoading] = useState(() => Boolean(orderNumber));
  const [fetchError, setFetchError] = useState("");
  const [statusError, setStatusError] = useState("");
  const router = useRouter();
  const [batchNote, setBatchNote] = useState("");
  const [confirmGlobalSave, setConfirmGlobalSave] = useState(false);
  const [globalNoteFeedback, setGlobalNoteFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [activeImageByItem, setActiveImageByItem] = useState<Record<string, number>>({});
  const [shipmentsByCustomer, setShipmentsByCustomer] = useState<Record<string, { tracking_number?: string; label_url?: string }>>({});
  const [drafts, setDrafts] = useState<Record<string, { print_name?: string; notes?: string }>>({});
  const [itemSaveFeedback, setItemSaveFeedback] = useState<Record<string, { ok: boolean; msg: string }>>({});
  const itemTimerMapRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const updateStatus = async (orderId: string, currentStatus: OrderStatus, targetStatus?: OrderStatus) => {
    const newStatus = targetStatus || NEXT_STAGE_MAP[currentStatus];
    if (!newStatus || newStatus === currentStatus) return;

    setStatusError("");
    try {
      const res = await fetch(`/api/orders/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: orderId, status: newStatus }),
      });

      if (res.ok) {
        setItems(prev => prev.map(item => item.id === orderId ? { ...item, status: newStatus } : item));
      } else {
        const data = await res.json().catch(() => ({}));
        setStatusError(`Failed to update status: ${data.error || 'Unknown error'}`);
      }
    } catch (err) {
      logClient.error('details_status_update_failed', { orderId, newStatus, error: err instanceof Error ? err.message : String(err) });
      setStatusError('Network error while updating item status.');
    }
  };

  useEffect(() => {
    let ignore = false;

    async function startFetching() {
      if (!orderNumber) {
        return;
      }
      try {
        const [res, shipRes] = await Promise.all([
          fetch(`/api/orders/details?order_number=${encodeURIComponent(orderNumber)}`),
          fetch(`/api/shipping/status?order_number=${encodeURIComponent(orderNumber)}`),
        ]);
        if (!ignore) {
          if (res.ok) {
            const data = await res.json();
            const list = Array.isArray(data) ? data : [];
            setItems(list);
            setBatchNote(list.length > 0 && list[0].notes ? list[0].notes : "");
          } else {
            setFetchError("Could not load batch details.");
          }
          if (shipRes.ok) {
            const shipData = await shipRes.json().catch(() => ({}));
            if (shipData.shipmentsByCustomer && typeof shipData.shipmentsByCustomer === 'object') {
              setShipmentsByCustomer(shipData.shipmentsByCustomer);
            }
          }
        }
      } catch (err) {
        if (!ignore) setFetchError("Network error loading batch details.");
        logClient.error('details_fetch_failed', { orderNumber, error: err instanceof Error ? err.message : String(err) });
      } finally {
        if (!ignore) setLoading(false);
      }
    }
    void startFetching();
    const timers = itemTimerMapRef.current;
    return () => {
      ignore = true;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, [orderNumber]);

  const saveBatchNote = async () => {
    if (!confirmGlobalSave) {
      setConfirmGlobalSave(true);
      return;
    }
    setGlobalNoteFeedback(null);
    try {
      const res = await fetch('/api/orders/update-notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_number: orderNumber, notes: batchNote }),
      });
      if (res.ok) {
        setItems(prev => prev.map(it => ({ ...it, notes: batchNote })));
        setDrafts(prev => {
          const next = { ...prev };
          for (const key of Object.keys(next)) {
            next[key] = { ...next[key], notes: undefined };
          }
          return next;
        });
        setConfirmGlobalSave(false);
        setGlobalNoteFeedback({ type: 'ok', msg: 'Applied note to every item in this batch.' });
      } else {
        const errData = await res.json().catch(() => ({}));
        setGlobalNoteFeedback({ type: 'err', msg: errData.error || 'Failed to save global note.' });
        logClient.error('details_note_save_failed', { orderNumber });
      }
    } catch (err) {
      setGlobalNoteFeedback({ type: 'err', msg: 'Network error saving global note.' });
      logClient.error('details_note_save_error', { orderNumber, error: err instanceof Error ? err.message : String(err) });
    }
  };

  const persistItemField = async (row: Order, field: 'print_name' | 'notes', value: string) => {
    const original = (row[field] ?? "") as string;
    if (value === original) return;
    try {
      const res = await fetch('/api/orders/update-item', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: row.id, [field]: value }),
      });
      if (res.ok) {
        setItems(prev => prev.map(it => it.id === row.id ? { ...it, [field]: value } : it));
        setDrafts(prev => ({
          ...prev,
          [row.id]: { ...prev[row.id], [field]: undefined },
        }));
        setItemSaveFeedback(prev => ({ ...prev, [row.id]: { ok: true, msg: 'Saved' } }));
        const existingTimer = itemTimerMapRef.current.get(row.id);
        if (existingTimer) clearTimeout(existingTimer);
        itemTimerMapRef.current.set(row.id, setTimeout(() => {
          setItemSaveFeedback(prev => {
            const copy = { ...prev };
            delete copy[row.id];
            return copy;
          });
          itemTimerMapRef.current.delete(row.id);
        }, 1800));
      } else {
        const errData = await res.json().catch(() => ({}));
        setItemSaveFeedback(prev => ({ ...prev, [row.id]: { ok: false, msg: errData.error || 'Save failed' } }));
      }
    } catch (err) {
      setItemSaveFeedback(prev => ({ ...prev, [row.id]: { ok: false, msg: 'Network error' } }));
      logClient.error('details_item_save_error', { id: row.id, field, error: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleItemPriorityChange = (id: string, update: { is_priority: boolean; priority_note: string }) => {
    const actor = session?.user?.email || undefined;
    const now = new Date().toISOString();
    setItems(prev => prev.map(it => it.id === id ? {
      ...it,
      is_priority: update.is_priority ? 1 : 0,
      priority_note: update.priority_note,
      priority_by: update.is_priority ? actor : undefined,
      priority_at: update.is_priority ? now : undefined,
    } : it));
  };

  const handleBatchPriorityChange = (update: { is_priority: boolean; priority_note: string }) => {
    const actor = session?.user?.email || undefined;
    const now = new Date().toISOString();
    setItems(prev => prev.map(it => ({
      ...it,
      batch_is_priority: update.is_priority ? 1 : 0,
      batch_priority_note: update.priority_note,
      batch_priority_by: update.is_priority ? actor : undefined,
      batch_priority_at: update.is_priority ? now : undefined,
    })));
  };

  const executeDelete = async (): Promise<string | null> => {
    if (!deleteTarget || deleteTarget.mode !== 'item') return null;
    const targetId = deleteTarget.item.id;
    try {
      const res = await fetch(`/api/orders/delete?id=${encodeURIComponent(targetId)}`, { method: 'DELETE' });
      if (res.ok) {
        setItems(prev => prev.filter(item => item.id !== targetId));
        setDeleteTarget(null);
        return null;
      }
      const data = await res.json().catch(() => ({}));
      return data.error || 'Delete failed';
    } catch (err) {
      logClient.error('details_delete_failed', { id: targetId, error: err instanceof Error ? err.message : String(err) });
      return 'Network error while deleting. Please try again.';
    }
  };

  if (!orderNumber) return <div className="p-20 text-center font-black text-slate-700 dark:text-slate-300">No Batch Specified</div>;

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 p-8 md:p-16">
        <div className="max-w-6xl mx-auto space-y-8 animate-pulse">
          <div className="h-12 w-72 bg-slate-200 dark:bg-slate-800 rounded-2xl" />
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-10">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-96 bg-white dark:bg-slate-900 rounded-[2.5rem] border border-slate-200 dark:border-slate-800" />
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (fetchError || items.length === 0) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 p-8 md:p-16 flex items-center justify-center">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-10 text-center max-w-md space-y-4">
          <h1 className="text-2xl font-black uppercase italic text-slate-900 dark:text-slate-100">
            {fetchError ? 'Error Loading Batch' : 'Batch Not Found'}
          </h1>
          <p className="text-xs font-bold text-slate-500 dark:text-slate-400">
            {fetchError || `No items currently exist for batch "${orderNumber}".`}
          </p>
          <Link href="/dashboard" className="inline-block px-6 py-3 bg-blue-600 text-white rounded-2xl text-[10px] font-black uppercase tracking-widest hover:bg-blue-500 transition-all">
            Back to Queue
          </Link>
        </div>
      </div>
    );
  }

  const groupedByCustomer = items.reduce((acc, item) => {
    if (!acc[item.customer_name]) acc[item.customer_name] = [];
    acc[item.customer_name].push(item);
    return acc;
  }, {} as Record<string, Order[]>);

  for (const key of Object.keys(groupedByCustomer)) {
    groupedByCustomer[key].sort((a, b) => (b.is_priority ? 1 : 0) - (a.is_priority ? 1 : 0));
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 p-8 md:p-16">
      <div className="max-w-6xl mx-auto">
        <header className="flex flex-col md:flex-row justify-between items-start md:items-end gap-8 mb-16">
          <div>
            <div className="flex items-center gap-3 mb-3">
              <button onClick={() => router.back()} aria-label="Go back" className="h-10 w-10 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl flex items-center justify-center text-slate-400 hover:text-blue-600 transition-all shadow-sm">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
              </button>
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Order Management System</p>
            </div>
            <h1 className="text-4xl md:text-6xl font-black text-blue-600 dark:text-blue-400 tracking-tighter italic uppercase">Batch: {orderNumber}</h1>
          </div>

          <div className="flex flex-col gap-4 flex-grow max-w-md w-full">
            <PriorityControl
              scope="batch"
              orderNumber={orderNumber || undefined}
              active={items[0]?.batch_is_priority}
              by={items[0]?.batch_priority_by}
              at={items[0]?.batch_priority_at}
              note={items[0]?.batch_priority_note}
              label="Batch Priority"
              placeholder="Why is this entire batch priority? Add context for the team..."
              onChange={handleBatchPriorityChange}
            />
            <div className="bg-white dark:bg-slate-900 p-6 rounded-[2rem] border border-slate-200 dark:border-slate-800 shadow-xl shadow-slate-200/50 dark:shadow-none">
              <label className="text-[10px] font-black text-slate-400 uppercase tracking-[0.2em] mb-3 block">Global Batch Note (Overwrites All Items)</label>
              <textarea
                value={batchNote}
                onChange={(e) => {
                  setBatchNote(e.target.value);
                  setConfirmGlobalSave(false);
                  setGlobalNoteFeedback(null);
                }}
                placeholder="Special requests that apply to EVERYTHING in this batch..."
                className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-xl p-4 text-sm font-bold text-slate-700 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 outline-none transition-all h-24 resize-none"
              />
              <div className="flex items-center justify-between gap-2 mt-2">
                <p className="text-[8px] font-bold text-slate-400 uppercase italic">Careful: Applying this replaces all {items.length} individual part notes</p>
                <div className="flex items-center gap-1.5 shrink-0">
                  {confirmGlobalSave && (
                    <button type="button" onClick={() => setConfirmGlobalSave(false)} className="px-2.5 py-1 bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300 rounded-lg text-[9px] font-black uppercase tracking-widest">
                      Cancel
                    </button>
                  )}
                  <button type="button" onClick={saveBatchNote} className={`px-3 py-1 text-white rounded-lg text-[9px] font-black uppercase tracking-widest transition-all ${confirmGlobalSave ? 'bg-red-700 hover:bg-red-800 animate-pulse' : 'bg-red-500 hover:bg-slate-900'}`}>
                    {confirmGlobalSave ? `Confirm Overwrite (${items.length})` : 'Save Global'}
                  </button>
                </div>
              </div>
              {globalNoteFeedback && (
                <p className={`mt-2 text-[10px] font-black uppercase tracking-wider ${globalNoteFeedback.type === 'ok' ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                  {globalNoteFeedback.msg}
                </p>
              )}
            </div>
          </div>
        </header>

        {statusError && (
          <div className="mb-8 p-4 rounded-2xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 flex items-center justify-between gap-4 text-xs font-black uppercase text-red-700 dark:text-red-300">
            <span>{statusError}</span>
            <button onClick={() => setStatusError("")} className="text-[10px] underline">Dismiss</button>
          </div>
        )}

        <div className="space-y-16">
          {Object.entries(groupedByCustomer).map(([customer, rows]) => {
            const batchCustomerKey = `${orderNumber || 'unknown'}-${customer}`;
            return (
              <div key={batchCustomerKey} className="space-y-8">
                <div className="flex items-center gap-4">
                  <div className="h-1 w-12 bg-blue-600 rounded-full"></div>
                  <h2 className="text-2xl font-black text-slate-900 dark:text-slate-100 tracking-tight italic uppercase">{customer}</h2>
                  <div className="flex-grow h-[1px] bg-slate-200 dark:bg-slate-800"></div>
                  <span className="bg-slate-900 dark:bg-slate-800 text-white px-3 py-1 rounded-lg text-xs font-black uppercase tracking-widest">
                    {rows.length} {rows.length === 1 ? 'part' : 'parts'}
                  </span>
                </div>

                <div className="flex justify-end mb-4">
                  <button
                    onClick={() => router.push(`/orders/print?order_number=${encodeURIComponent(orderNumber || '')}&customer=${encodeURIComponent(customer)}`)}
                    className="px-6 py-3 bg-slate-900 dark:bg-blue-600 text-white rounded-2xl font-black uppercase text-[10px] tracking-widest hover:bg-blue-600 dark:hover:bg-blue-500 transition-all flex items-center gap-3 shadow-lg shadow-blue-100 dark:shadow-none"
                  >
                    <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 00-2 2h2m2 4h10a2 2 0 002-2v-3a2 2 0 00-2-2H5a2 2 0 00-2 2v3a2 2 0 002 2zm0 0v-9a2 2 0 012-2h6a2 2 0 012 2v9m-8-3h4" /></svg>
                    Order Sheets
                  </button>
                </div>

                <ShippingBlock
                  key={`ship-${batchCustomerKey}`}
                  orderNumber={orderNumber || 'Unknown'}
                  customerName={customer}
                  initialShipment={shipmentsByCustomer[customer] ?? null}
                />

                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-10">
                  {rows.map((row) => {
                    const rowImages = [row.image_url, row.image_url2, row.image_url3, row.image_url4]
                      .filter((u): u is string => typeof u === 'string' && u.trim().length > 0 && u !== 'null' && u !== 'undefined');
                    const activeIdx = Math.min(activeImageByItem[row.id] ?? 0, Math.max(0, rowImages.length - 1));
                    const activeUrl = rowImages[activeIdx] || row.image_url || '';
                    const feedback = itemSaveFeedback[row.id];
                    const nextStage = NEXT_STAGE_MAP[row.status];

                    return (
                      <div key={row.id} className="bg-white dark:bg-slate-900 rounded-[2.5rem] p-8 shadow-xl shadow-slate-200/50 dark:shadow-none border border-slate-100 dark:border-slate-800 hover:shadow-2xl transition-all border-b-[6px] border-b-blue-600 flex flex-col">
                        <div className="aspect-square relative rounded-[1.5rem] overflow-hidden bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 group">
                          {activeUrl && isPdfUrl(activeUrl) ? (
                            <div className="w-full h-full flex flex-col items-center justify-center gap-2 p-6 text-center">
                              <span className="px-3 py-1.5 bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 rounded-xl text-xs font-black uppercase tracking-widest">PDF Artwork</span>
                              <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400">Open full file to inspect vector art</p>
                            </div>
                          ) : activeUrl ? (
                            <Image
                              src={getPrinterQualityImage(activeUrl, true)}
                              alt={row.product_name}
                              fill
                              className="object-contain p-4 group-hover:scale-105 transition-transform duration-500"
                              unoptimized
                            />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-xs font-black uppercase text-slate-400">No Artwork</div>
                          )}
                          {activeUrl && (
                            <a
                              href={getPrinterQualityImage(activeUrl, true)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="absolute bottom-3 right-3 px-3 py-1.5 rounded-full bg-slate-900/85 text-white text-[10px] font-black uppercase tracking-wider shadow-lg hover:bg-blue-600 transition-colors"
                            >
                              Full Res ↗
                            </a>
                          )}
                        </div>

                        {rowImages.length > 1 && (
                          <div className="flex gap-2 mt-3">
                            {rowImages.map((imgUrl, idx) => (
                              <button
                                key={idx}
                                type="button"
                                onClick={() => setActiveImageByItem(prev => ({ ...prev, [row.id]: idx }))}
                                className={`relative w-12 h-12 rounded-xl overflow-hidden border-2 transition-all ${idx === activeIdx ? 'border-blue-600 ring-2 ring-blue-500/20' : 'border-slate-200 dark:border-slate-700 opacity-60 hover:opacity-100'}`}
                                title={`Artwork ${idx + 1}`}
                              >
                                {isPdfUrl(imgUrl) ? (
                                  <div className="w-full h-full flex items-center justify-center bg-slate-100 dark:bg-slate-800 text-[9px] font-black text-red-600">PDF</div>
                                ) : (
                                  <Image src={getPrinterQualityImage(imgUrl)} alt="" fill className="object-cover" unoptimized />
                                )}
                              </button>
                            ))}
                          </div>
                        )}

                        <div className="mt-8 flex-grow">
                          <ColorVariantBadge variant={row.variant} showWarning className="mb-3" />
                          <p className="text-[10px] font-black uppercase text-blue-600 dark:text-blue-400 tracking-widest mb-2">{row.variant || 'Standard Option'}</p>
                          <h3 className="text-xl font-black text-slate-900 dark:text-slate-100 leading-tight uppercase italic">{row.product_name}</h3>

                          <div className="mt-6 flex items-center gap-4">
                            <div className="h-12 w-12 bg-slate-900 dark:bg-blue-600 rounded-2xl flex items-center justify-center text-white font-black italic">
                              x{row.quantity}
                            </div>
                            <div className={`flex-grow py-3 px-6 rounded-2xl text-[10px] font-black uppercase tracking-widest text-center border-2 ${
                              row.status === 'COMPLETED'
                                ? 'bg-green-50 dark:bg-emerald-950/40 border-green-100 dark:border-emerald-800 text-green-600 dark:text-emerald-400'
                                : 'bg-slate-50 dark:bg-slate-800 border-slate-100 dark:border-slate-700 text-slate-500 dark:text-slate-300'
                            }`}>
                              {row.status}
                            </div>
                          </div>

                          {/* Print Name & Notes */}
                          <div className="mt-6">
                            <PriorityControl
                              scope="item"
                              id={row.id}
                              active={row.is_priority}
                              by={row.priority_by}
                              at={row.priority_at}
                              note={row.priority_note}
                              label="Item Priority"
                              placeholder="Why is this part priority? Add context..."
                              onChange={(u) => handleItemPriorityChange(row.id, u)}
                              className="mb-5"
                            />
                            <div className="flex items-center justify-between mb-2">
                              <label className="text-[9px] font-black text-slate-400 uppercase tracking-widest ml-1">Personalization / Prints Name</label>
                              {feedback && (
                                <span className={`text-[9px] font-black uppercase tracking-wider ${feedback.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                                  {feedback.msg}
                                </span>
                              )}
                            </div>
                            <textarea
                              value={drafts[row.id]?.print_name ?? row.print_name ?? ""}
                              onChange={(e) => setDrafts(prev => ({ ...prev, [row.id]: { ...prev[row.id], print_name: e.target.value } }))}
                              onBlur={(e) => persistItemField(row, 'print_name', e.target.value)}
                              placeholder="Type name here..."
                              rows={2}
                              className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-xl px-4 py-3 text-sm font-bold text-slate-700 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 outline-none transition-all uppercase italic mb-4"
                            />

                            <label className="text-[9px] font-black text-slate-400 uppercase tracking-widest ml-1 mb-2 block">Production Notes</label>
                            <textarea
                              value={drafts[row.id]?.notes ?? row.notes ?? ""}
                              onChange={(e) => setDrafts(prev => ({ ...prev, [row.id]: { ...prev[row.id], notes: e.target.value } }))}
                              onBlur={(e) => persistItemField(row, 'notes', e.target.value)}
                              placeholder="Internal notes for this part..."
                              rows={2}
                              className="w-full bg-amber-50/30 dark:bg-amber-950/20 border border-amber-100/50 dark:border-amber-800/40 rounded-xl px-4 py-3 text-sm font-bold text-slate-700 dark:text-slate-100 focus:ring-2 focus:ring-amber-500 outline-none transition-all"
                            />
                          </div>
                        </div>

                        <div className="mt-8 pt-8 border-t border-slate-100 dark:border-slate-800 flex gap-2">
                          <button
                            onClick={() => router.push(`/orders/${row.id}/edit`)}
                            className="px-6 py-4 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-blue-600 dark:text-blue-400 rounded-2xl font-black uppercase text-[10px] tracking-widest hover:border-blue-200 hover:bg-blue-50 dark:hover:bg-slate-700 transition-all flex items-center gap-2"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" /></svg>
                            Modify
                          </button>
                          <button
                            onClick={() => updateStatus(row.id, row.status)}
                            disabled={!nextStage}
                            className="flex-grow py-4 bg-slate-900 dark:bg-blue-600 text-white rounded-2xl font-black uppercase text-[10px] tracking-widest hover:bg-blue-600 dark:hover:bg-blue-500 transition-all shadow-lg shadow-blue-100 dark:shadow-none disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            {nextStage ? `Forward → ${nextStage}` : 'Archived'}
                          </button>
                          {isAdmin && (
                            <button
                              onClick={() => setDeleteTarget({ mode: 'item', item: row })}
                              aria-label={`Remove ${row.product_name}`}
                              title="Remove only this item"
                              className="p-4 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-red-400 rounded-2xl hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 hover:border-red-200 transition-all"
                            >
                              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h14" /></svg>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      {deleteTarget && (
        <DeleteConfirmModal
          target={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          onConfirm={executeDelete}
        />
      )}
    </div>
  );
}

function DetailContentWrapper() {
  const searchParams = useSearchParams();
  const orderNumber = searchParams.get('order_number');
  return <DetailContent key={orderNumber ?? '__none__'} orderNumber={orderNumber} />;
}

export default function OrderDetailPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center text-slate-700 dark:text-slate-200">Loading...</div>}>
      <DetailContentWrapper />
    </Suspense>
  );
}
