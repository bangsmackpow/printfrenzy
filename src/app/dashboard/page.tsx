"use client";

import { useEffect, useState, Suspense, useCallback, useMemo, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { getPrinterQualityImage } from '@/utils/wixUtils';
import { isPdfUrl } from '@/utils/variantUtils';
import { logClient } from '@/utils/clientLogger';
import { useSession, signOut } from "next-auth/react";
import Image from 'next/image';
import { ToastNotifications } from '@/components/ToastNotifications';
import { ImageLightbox } from '@/components/ImageLightbox';
import { ItemDetailModal } from '@/components/ItemDetailModal';
import { PriorityBadge } from '@/components/PriorityBadge';
import { DeleteConfirmModal, DeleteTarget } from '@/components/DeleteConfirmModal';
import { ColorVariantBadge } from '@/components/ColorVariantBadge';
import { AutoRefreshControl } from '@/components/AutoRefreshControl';

type OrderStatus = 'RECEIVED' | 'ORDERING' | 'PRINTING' | 'STAGING' | 'PRODUCTION' | 'COMPLETED' | 'ARCHIVED';

export interface Order {
  id: string;
  order_number: string;
  customer_name: string;
  product_name: string;
  variant: string;
  image_url: string;
  image_url2?: string;
  image_url3?: string;
  image_url4?: string;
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

const STAGES: OrderStatus[] = ['RECEIVED', 'ORDERING', 'PRINTING', 'STAGING', 'PRODUCTION', 'COMPLETED', 'ARCHIVED'];
const ACTIVE_STAGES: ReadonlySet<OrderStatus | 'ALL'> = new Set(['RECEIVED', 'ORDERING', 'PRINTING', 'STAGING', 'PRODUCTION']);
const BATCH_PAGE_SIZE = 25;

function DashboardContent() {
  const { data: session, status: authStatus } = useSession();
  const router = useRouter();
  const [items, setItems] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [filter, setFilter] = useState<OrderStatus | 'ALL'>('RECEIVED');
  const [visibleBatches, setVisibleBatches] = useState(BATCH_PAGE_SIZE);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [lightboxState, setLightboxState] = useState<{ images: string[]; initialIndex: number } | null>(null);
  const [detailItem, setDetailItem] = useState<Order | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [showSubscriptions, setShowSubscriptions] = useState(false);
  const [subscriptions, setSubscriptions] = useState<string[]>([]);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const fetchSeqRef = useRef(0);
  const mutationStampRef = useRef(0);
  const filterRef = useRef<OrderStatus | 'ALL'>('RECEIVED');
  const loadedScopeRef = useRef<'active' | 'all'>('active');

  const toggleSubscription = async (stage: OrderStatus) => {
    const isSubscribed = subscriptions.includes(stage);
    try {
      const res = await fetch('/api/notifications/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stage, subscribe: !isSubscribed }),
      });
      if (res.ok) {
        setSubscriptions(prev =>
          isSubscribed ? prev.filter(s => s !== stage) : [...prev, stage]
        );
      } else {
        setActionError('Failed to update notification subscription.');
      }
    } catch (err) {
      logClient.error('dashboard_toggle_subscription_failed', { stage, error: err instanceof Error ? err.message : String(err) });
      setActionError('Network error updating notification subscription.');
    }
  };

  const fetchItems = useCallback(async (silent = false, scopeOverride?: 'active' | 'all') => {
    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;
    const seq = ++fetchSeqRef.current;
    const startedMutationStamp = mutationStampRef.current;
    const targetScope = scopeOverride ?? (ACTIVE_STAGES.has(filterRef.current) ? 'active' : 'all');

    if (!silent) setLoading(true);
    try {
      const endpoint = targetScope === 'active' ? '/api/orders?scope=active' : '/api/orders';
      const res = await fetch(endpoint, { signal: controller.signal });
      if (seq !== fetchSeqRef.current) return;
      if (res.ok) {
        const data = await res.json();
        // Discard stale background refresh if a mutation happened while the GET was in flight.
        if (silent && mutationStampRef.current !== startedMutationStamp) return;
        loadedScopeRef.current = targetScope;
        setItems(data);
        setActionError(null);
      } else if (res.status === 401) {
        setActionError('Your session expired. Please sign in again.');
      } else if (!silent) {
        setActionError('Failed to load production queue. Please retry.');
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      logClient.error('dashboard_fetch_failed', { error: err instanceof Error ? err.message : String(err) });
      if (!silent) setActionError('Network error while loading production queue.');
    } finally {
      if (!silent && seq === fetchSeqRef.current) setLoading(false);
    }
  }, []);

  const handleStageSelect = useCallback((nextFilter: OrderStatus | 'ALL') => {
    filterRef.current = nextFilter;
    setFilter(nextFilter);
    setSelectedIds([]);
    setVisibleBatches(BATCH_PAGE_SIZE);
    if (!ACTIVE_STAGES.has(nextFilter) && loadedScopeRef.current !== 'all') {
      void fetchItems(false, 'all');
    }
  }, [fetchItems]);

  const handleNotificationClick = useCallback((notification: { to_stage: string }) => {
    if (STAGES.includes(notification.to_stage as OrderStatus)) {
      handleStageSelect(notification.to_stage as OrderStatus);
    }
  }, [handleStageSelect]);

  const handleSync = async () => {
    setSyncing(true);
    setActionError(null);
    setSyncMessage(null);
    try {
      const res = await fetch('/api/orders/sync', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setSyncMessage(`Wix Sync complete — Added: ${data.added ?? 0}, Skipped: ${data.skipped ?? 0}`);
        void fetchItems(true);
      } else {
        setActionError("Wix Sync failed: " + (data.error || "Unknown error"));
      }
    } catch (err) {
      logClient.error('dashboard_sync_failed', { error: err instanceof Error ? err.message : String(err) });
      setActionError("Wix Sync failed to execute.");
    } finally {
      setSyncing(false);
    }
  };

  useEffect(() => {
    if (authStatus === 'unauthenticated') {
      router.push('/login');
      return;
    }
    if (authStatus !== 'authenticated') return;

    let ignore = false;
    (async () => {
      try {
        const initialScope = ACTIVE_STAGES.has(filterRef.current) ? 'active' : 'all';
        const [ordersRes, subsRes] = await Promise.all([
          fetch(initialScope === 'active' ? '/api/orders?scope=active' : '/api/orders'),
          fetch('/api/notifications/subscribe'),
        ]);
        if (!ignore) {
          if (ordersRes.ok) {
            loadedScopeRef.current = initialScope;
            setItems(await ordersRes.json());
            setActionError(null);
          } else {
            setActionError('Failed to load production queue. Please retry.');
          }
          if (subsRes.ok) {
            const sData = await subsRes.json();
            if (Array.isArray(sData)) {
              setSubscriptions(sData.map((s: { stage: string }) => s.stage));
            }
          }
        }
      } catch (err) {
        logClient.error('dashboard_initial_fetch_failed', { error: err instanceof Error ? err.message : String(err) });
        if (!ignore) setActionError('Network error while loading production queue.');
      } finally {
        if (!ignore) setLoading(false);
      }
    })();
    return () => {
      ignore = true;
      fetchAbortRef.current?.abort();
    };
  }, [authStatus, router]);

  const setItemBusy = (id: string, busy: boolean) => {
    setBusyIds(prev => {
      const next = new Set(prev);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const updateStatus = async (orderId: string, currentStatus: OrderStatus, newStatus: OrderStatus) => {
    if (currentStatus === newStatus || busyIds.has(orderId)) return;
    setActionError(null);
    setItemBusy(orderId, true);
    mutationStampRef.current += 1;
    try {
      const res = await fetch(`/api/orders/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: orderId, status: newStatus }),
      });

      if (res.ok) {
        mutationStampRef.current += 1;
        setItems(prev => prev.map(item => item.id === orderId ? { ...item, status: newStatus } : item));
      } else {
        const data = await res.json().catch(() => ({}));
        setActionError(data.error || 'Failed to update item status');
      }
    } catch (err) {
      logClient.error('dashboard_status_update_failed', { orderId, newStatus, error: err instanceof Error ? err.message : String(err) });
      setActionError('Network error while updating item status');
    } finally {
      setItemBusy(orderId, false);
    }
  };

  const bulkUpdateStatus = async (newStatus: OrderStatus) => {
    if (selectedIds.length === 0 || bulkBusy) return;
    setActionError(null);
    setBulkBusy(true);
    mutationStampRef.current += 1;
    const idsSnapshot = [...selectedIds];
    try {
      const res = await fetch(`/api/orders/bulk-status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderIds: idsSnapshot, status: newStatus }),
      });

      if (res.ok) {
        mutationStampRef.current += 1;
        const idSet = new Set(idsSnapshot);
        setItems(prev => prev.map(item => idSet.has(item.id) ? { ...item, status: newStatus } : item));
        setSelectedIds([]);
      } else {
        const data = await res.json().catch(() => ({}));
        setActionError(data.error || 'Bulk status update failed');
      }
    } catch (err) {
      logClient.error('dashboard_bulk_status_update_failed', { newStatus, count: idsSnapshot.length, error: err instanceof Error ? err.message : String(err) });
      setActionError('Network error during bulk status update');
    } finally {
      setBulkBusy(false);
    }
  };

  const toggleItemPriority = async (id: string, next: boolean) => {
    if (busyIds.has(id)) return;
    setActionError(null);
    setItemBusy(id, true);
    mutationStampRef.current += 1;
    try {
      const res = await fetch('/api/orders/priority', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: 'item', id, is_priority: next }),
      });
      if (res.ok) {
        mutationStampRef.current += 1;
        const actor = session?.user?.email || undefined;
        const now = new Date().toISOString();
        setItems(prev => prev.map(item => item.id === id ? {
          ...item,
          is_priority: next ? 1 : 0,
          priority_by: next ? actor : undefined,
          priority_at: next ? now : undefined,
        } : item));
      } else {
        const data = await res.json().catch(() => ({}));
        setActionError(data.error || 'Failed to update item priority');
      }
    } catch (err) {
      logClient.error('dashboard_item_priority_failed', { id, next, error: err instanceof Error ? err.message : String(err) });
      setActionError('Network error while updating item priority');
    } finally {
      setItemBusy(id, false);
    }
  };

  const toggleBatchPriority = async (orderNumber: string, next: boolean) => {
    if (busyIds.has(`batch:${orderNumber}`)) return;
    setActionError(null);
    setItemBusy(`batch:${orderNumber}`, true);
    mutationStampRef.current += 1;
    try {
      const res = await fetch('/api/orders/priority', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: 'batch', order_number: orderNumber, is_priority: next }),
      });
      if (res.ok) {
        mutationStampRef.current += 1;
        const actor = session?.user?.email || undefined;
        const now = new Date().toISOString();
        setItems(prev => prev.map(item => item.order_number === orderNumber ? {
          ...item,
          batch_is_priority: next ? 1 : 0,
          batch_priority_by: next ? actor : undefined,
          batch_priority_at: next ? now : undefined,
        } : item));
      } else {
        const data = await res.json().catch(() => ({}));
        setActionError(data.error || 'Failed to update batch priority');
      }
    } catch (err) {
      logClient.error('dashboard_batch_priority_failed', { orderNumber, next, error: err instanceof Error ? err.message : String(err) });
      setActionError('Network error while updating batch priority');
    } finally {
      setItemBusy(`batch:${orderNumber}`, false);
    }
  };

  const executeDelete = async (): Promise<string | null> => {
    if (!deleteTarget) return null;
    try {
      if (deleteTarget.mode === 'batch') {
        const res = await fetch(
          `/api/orders/delete?order_number=${encodeURIComponent(deleteTarget.orderNumber)}`,
          { method: 'DELETE' }
        );
        if (res.ok) {
          const removedIds = new Set(
            items.filter(i => i.order_number === deleteTarget.orderNumber).map(i => i.id)
          );
          setItems(prev => prev.filter(item => item.order_number !== deleteTarget.orderNumber));
          setSelectedIds(prev => prev.filter(id => !removedIds.has(id)));
          setDetailItem(prev => (prev && prev.order_number === deleteTarget.orderNumber ? null : prev));
          setDeleteTarget(null);
          return null;
        }
        const data = await res.json().catch(() => ({}));
        return data.error || 'Delete failed';
      }

      const targetId = deleteTarget.item.id;
      const res = await fetch(
        `/api/orders/delete?id=${encodeURIComponent(targetId)}`,
        { method: 'DELETE' }
      );
      if (res.ok) {
        setItems(prev => prev.filter(item => item.id !== targetId));
        setSelectedIds(prev => prev.filter(id => id !== targetId));
        setDetailItem(prev => (prev && prev.id === targetId ? null : prev));
        setDeleteTarget(null);
        return null;
      }
      const data = await res.json().catch(() => ({}));
      return data.error || 'Delete failed';
    } catch (err) {
      logClient.error(
        deleteTarget.mode === 'batch' ? 'dashboard_delete_batch_failed' : 'dashboard_delete_item_failed',
        {
          orderNumber: deleteTarget.mode === 'batch' ? deleteTarget.orderNumber : deleteTarget.item.order_number,
          id: deleteTarget.mode === 'item' ? deleteTarget.item.id : undefined,
          error: err instanceof Error ? err.message : String(err),
        }
      );
      return 'Network error while deleting. Please try again.';
    }
  };

  const batchStatsByOrderNum = useMemo(() => {
    const map: Record<string, { total: number; stages: Record<string, number> }> = {};
    for (const item of items) {
      if (!map[item.order_number]) {
        map[item.order_number] = { total: 0, stages: {} };
      }
      map[item.order_number].total += 1;
      map[item.order_number].stages[item.status] = (map[item.order_number].stages[item.status] || 0) + 1;
    }
    return map;
  }, [items]);

  const userRole = (session?.user as { role?: string })?.role;
  const isAdmin = userRole === 'ADMIN';
  const canDeleteItem = userRole === 'ADMIN' || userRole === 'MANAGER';

  const orderedGroups = useMemo(() => {
    const filteredItems = filter === 'ALL' ? items : items.filter(i => i.status === filter);
    const grouped = filteredItems.reduce((acc, item) => {
      if (!acc[item.order_number]) acc[item.order_number] = [];
      acc[item.order_number].push(item);
      return acc;
    }, {} as Record<string, Order[]>);

    const isBatchPriority = (rows: Order[]) => rows.some(r => r.is_priority || r.batch_is_priority);
    return Object.entries(grouped)
      .map(([orderNum, rows], index) => ({
        orderNum,
        rows: [...rows].sort((a, b) => (b.is_priority ? 1 : 0) - (a.is_priority ? 1 : 0)),
        index,
      }))
      .sort((a, b) => {
        const ap = isBatchPriority(a.rows) ? 1 : 0;
        const bp = isBatchPriority(b.rows) ? 1 : 0;
        if (ap !== bp) return bp - ap;
        return a.index - b.index;
      });
  }, [items, filter]);

  const handleSilentRefresh = useCallback(() => {
    void fetchItems(true);
  }, [fetchItems]);

  if (authStatus === 'loading' || loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen bg-slate-50 dark:bg-slate-950 gap-4">
        <div className="h-12 w-12 border-4 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
        <p className="font-black text-[10px] uppercase tracking-widest text-slate-400">Syncing Production Queue</p>
      </div>
    );
  }

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => prev.includes(id) ? prev.filter(i => i !== id) : [...prev, id]);
  };

  const toggleGroup = (ids: string[]) => {
    const allSelected = ids.every(id => selectedIds.includes(id));
    if (allSelected) {
      setSelectedIds(prev => prev.filter(id => !ids.includes(id)));
    } else {
      setSelectedIds(prev => Array.from(new Set([...prev, ...ids])));
    }
  };

  return (
    <div className={`p-4 sm:p-8 max-w-[1600px] mx-auto min-h-screen ${selectedIds.length > 0 ? 'pb-28' : ''}`}>
      <header className="flex flex-wrap justify-between items-end gap-6 mb-10">
        <div>
          <div className="flex items-center gap-3 mb-2">
            <div className="h-3 w-3 bg-blue-600 rounded-full animate-pulse"></div>
            <p className="text-[10px] font-black uppercase tracking-[0.2em] text-slate-500 dark:text-slate-400">Live Production System</p>
          </div>
          <h1 className="text-4xl sm:text-6xl font-black text-slate-900 dark:text-white tracking-tighter italic uppercase">Print Queue</h1>
        </div>
        
        <div className="flex flex-wrap gap-3 items-center max-w-full">
            <button 
                onClick={() => setShowSubscriptions(!showSubscriptions)}
                aria-label="Toggle stage notification subscriptions"
                className="relative p-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl text-slate-500 dark:text-slate-400 hover:text-blue-600 hover:border-blue-100 transition-all shadow-sm group"
            >
                <svg className="w-5 h-5 group-hover:scale-110 transition-transform" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" /></svg>
                {subscriptions.length > 0 && (
                    <span className="absolute -top-1 -right-1 h-4 w-4 bg-blue-600 rounded-full flex items-center justify-center text-[8px] font-black text-white">{subscriptions.length}</span>
                )}
            </button>
            <button 
                onClick={handleSync} 
                disabled={syncing}
                className="flex items-center gap-2 px-5 py-3 bg-blue-600 text-white rounded-2xl font-black uppercase text-[10px] tracking-widest hover:bg-slate-900 dark:hover:bg-blue-500 transition-all shadow-lg shadow-blue-100 dark:shadow-none disabled:opacity-50"
            >
                {syncing ? (
                    <>
                        <div className="h-3 w-3 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                        Syncing...
                    </>
                ) : (
                    <>
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.582m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                        Sync Wix
                    </>
                )}
            </button>
            <div className="bg-white dark:bg-slate-900 p-1.5 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-700 flex flex-wrap gap-1">
                {(['RECEIVED', 'ORDERING', 'PRINTING', 'STAGING', 'PRODUCTION', 'COMPLETED', 'ARCHIVED', 'ALL'] as const).map((s) => (
                    <button
                        key={s}
                        onClick={() => handleStageSelect(s)}
                        className={`px-4 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${
                            filter === s
                              ? 'bg-slate-900 dark:bg-blue-600 text-white shadow-lg'
                              : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                    >
                        {s === 'RECEIVED' ? 'New' : s}
                    </button>
                ))}
            </div>
            <AutoRefreshControl onRefresh={handleSilentRefresh} />
            <button
                onClick={() => signOut()}
                aria-label="Sign out"
                className="p-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl text-slate-400 hover:text-red-500 hover:border-red-100 transition-all shadow-sm group"
            >
                <svg className="w-5 h-5 group-hover:scale-110 transition-transform" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" /></svg>
            </button>
        </div>
      </header>

      {syncMessage && (
        <div className="mb-8 bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-200 px-5 py-3.5 rounded-2xl flex items-center justify-between gap-4">
          <p className="text-xs font-bold">{syncMessage}</p>
          <button onClick={() => setSyncMessage(null)} aria-label="Dismiss sync notice" className="text-emerald-500 hover:text-emerald-800 font-black">×</button>
        </div>
      )}

      {actionError && (
        <div className="mb-8 bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-200 px-5 py-3.5 rounded-2xl flex items-center justify-between gap-4">
          <p className="text-xs font-bold">{actionError}</p>
          <div className="flex items-center gap-3 shrink-0">
            <button onClick={() => fetchItems()} className="text-[10px] font-black uppercase tracking-widest underline">Retry</button>
            <button onClick={() => setActionError(null)} aria-label="Dismiss error" className="text-red-500 hover:text-red-800 font-black">×</button>
          </div>
        </div>
      )}

      {/* Subscription Panel */}
      {showSubscriptions && (
        <div className="mb-10 bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-700 p-6">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-lg font-black text-slate-900 dark:text-white uppercase italic">Notify Me When Orders Move To...</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 font-medium mt-1">You&apos;ll get a popup when someone moves an order to a subscribed stage.</p>
            </div>
            <button onClick={() => setShowSubscriptions(false)} aria-label="Close notifications panel" className="text-slate-400 hover:text-slate-600 dark:hover:text-white">
              <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>
          <div className="flex flex-wrap gap-3">
            {STAGES.map(stage => {
              const isSubscribed = subscriptions.includes(stage);
              return (
                <button
                  key={stage}
                  onClick={() => toggleSubscription(stage)}
                  className={`px-5 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all border-2 ${
                    isSubscribed
                      ? 'bg-blue-600 border-blue-600 text-white shadow-lg shadow-blue-100 dark:shadow-none'
                      : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:border-blue-200 hover:text-blue-600'
                  }`}
                >
                  {isSubscribed ? '🔔 ' : ''}{stage}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {selectedIds.length > 0 && (
        <div className="fixed bottom-6 left-4 right-4 md:left-[calc(50%+8rem)] md:right-auto md:-translate-x-1/2 z-50 bg-slate-900 text-white px-6 py-4 rounded-[2rem] shadow-2xl flex flex-wrap items-center justify-center gap-4 border border-white/10 backdrop-blur-xl">
          <div className="flex items-center gap-3 md:border-r md:border-white/10 md:pr-6">
            <span className="h-8 w-8 bg-blue-600 rounded-full flex items-center justify-center font-black text-xs">{selectedIds.length}</span>
            <p className="text-[10px] font-black uppercase tracking-widest">Selected</p>
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            {STAGES.map(status => (
              <button 
                key={status}
                disabled={bulkBusy}
                onClick={() => bulkUpdateStatus(status)}
                className="px-4 py-2 bg-white/5 hover:bg-white/15 rounded-xl text-[9px] font-black uppercase tracking-widest transition-all border border-white/5 disabled:opacity-40"
              >
                {status === 'RECEIVED' ? 'Move to New' : `Move to ${status}`}
              </button>
            ))}
          </div>
          <button onClick={() => setSelectedIds([])} className="text-[9px] font-black uppercase tracking-widest text-slate-400 hover:text-white ml-2">Cancel</button>
        </div>
      )}

      {orderedGroups.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border-2 border-dashed border-slate-200 dark:border-slate-700 rounded-[3rem] p-16 sm:p-32 text-center">
          <div className="h-24 w-24 bg-slate-50 dark:bg-slate-800 rounded-full flex items-center justify-center mx-auto mb-8">
            <svg className="h-10 w-10 text-slate-300 dark:text-slate-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 13V6a2 2 0 00-2-2H4a2 2 0 00-2 2v7m18 0a2 2 0 01-2 2H4a2 2 0 01-2-2m18 0l-2 2H4l-2-2m18-5l-8 8-4-4-6 6" /></svg>
          </div>
          <h3 className="text-2xl font-black text-slate-900 dark:text-white uppercase italic">Queue is Empty</h3>
          <p className="text-slate-500 dark:text-slate-400 font-bold mt-2">No items found for the current filter.</p>
          <div className="mt-8 flex flex-wrap justify-center gap-4">
              <Link href="/import" className="px-8 py-3 bg-slate-900 dark:bg-blue-600 text-white rounded-2xl font-black uppercase text-[10px] tracking-widest hover:bg-blue-600 transition-all">Import Wix Orders</Link>
              <Link href="/orders/new" className="px-8 py-3 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white rounded-2xl font-black uppercase text-[10px] tracking-widest hover:bg-slate-50 transition-all">Manual Order</Link>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-16">
          {orderedGroups.slice(0, visibleBatches).map(({ orderNum, rows: stageItems }) => {
            const groupIds = stageItems.map(i => i.id);
            const isGroupSelected = groupIds.every(id => selectedIds.includes(id));
            const batchPriority = !!stageItems[0]?.batch_is_priority;
            const batchPriorityBy = stageItems[0]?.batch_priority_by;
            const batchPriorityAt = stageItems[0]?.batch_priority_at;
            const batchPriorityNote = stageItems[0]?.batch_priority_note;
            const batchStats = batchStatsByOrderNum[orderNum] || { total: stageItems.length, stages: {} };
            
            return (
              <section key={orderNum} className="group/section">
                <div className="flex flex-wrap items-center gap-4 mb-8 px-2">
                  <button 
                    onClick={() => toggleGroup(groupIds)}
                    aria-label={`Select all items in batch ${orderNum}`}
                    className={`h-10 w-10 rounded-2xl flex items-center justify-center transition-all shrink-0 ${
                        isGroupSelected ? 'bg-blue-600 text-white' : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-300 hover:border-blue-200 hover:text-blue-400'
                    }`}
                  >
                    {isGroupSelected ? (
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" /></svg>
                    ) : (
                        <div className="h-2 w-2 rounded-full bg-current"></div>
                    )}
                  </button>
                  
                  <div className="flex flex-col min-w-0">
                    <p className="text-[10px] font-black uppercase text-slate-500 dark:text-slate-400 tracking-widest leading-none mb-1">Batch Identifier</p>
                    <h2 className="text-2xl sm:text-4xl font-black text-blue-600 dark:text-blue-400 tracking-tighter italic uppercase flex flex-wrap items-center gap-3">
                        Batch: {orderNum}
                        <span className="text-slate-300 dark:text-slate-700 font-normal">/</span>
                        <span className="text-blue-600 dark:text-blue-400 text-xl sm:text-2xl">
                          {stageItems.length < batchStats.total
                            ? `#${stageItems.length} Shown · ${batchStats.total} Total`
                            : `#${stageItems.length} ${stageItems.length === 1 ? 'Item' : 'Items'}`}
                        </span>
                    </h2>
                  </div>

                  <div className="flex-grow h-[1px] bg-slate-200 dark:bg-slate-800 group-hover/section:bg-blue-100 transition-colors hidden lg:block"></div>

                  <div className="flex flex-wrap gap-2">
                    <button
                        disabled={busyIds.has(`batch:${orderNum}`)}
                        onClick={() => toggleBatchPriority(orderNum, !batchPriority)}
                        title={batchPriority ? 'Remove priority from this entire batch' : 'Mark this entire batch as priority'}
                        className={`px-5 py-3 rounded-2xl font-black uppercase text-[10px] tracking-widest transition-all shadow-sm border flex items-center gap-2 ${
                            batchPriority
                              ? 'bg-amber-400 border-amber-400 text-amber-950 hover:bg-amber-300'
                              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:border-amber-200 hover:text-amber-600'
                        }`}
                    >
                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" /><line x1="4" y1="22" x2="4" y2="15" strokeLinecap="round" strokeWidth={2.5} /></svg>
                        {batchPriority ? 'Batch Priority' : 'Mark Priority'}
                    </button>
                    {batchPriority && (
                      <PriorityBadge
                        active
                        by={batchPriorityBy}
                        at={batchPriorityAt}
                        note={batchPriorityNote}
                        showText
                        onClick={() => router.push(`/orders/details?order_number=${encodeURIComponent(orderNum)}`)}
                        label="Priority"
                      />
                    )}
                    <button 
                        onClick={() => router.push(`/orders/details?order_number=${encodeURIComponent(orderNum)}`)}
                        className="px-6 py-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white rounded-2xl font-black uppercase text-[10px] tracking-widest hover:border-blue-200 hover:text-blue-600 transition-all shadow-sm"
                    >
                        View Full Details
                    </button>
                    {isAdmin && (
                        <button 
                            onClick={() => setDeleteTarget({
                              mode: 'batch',
                              orderNumber: orderNum,
                              totalCount: batchStats.total,
                              stageBreakdown: batchStats.stages,
                            })}
                            className="px-4 py-3 bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 text-red-600 dark:text-red-400 rounded-2xl hover:text-red-700 hover:border-red-300 hover:bg-red-100 transition-all shadow-sm font-black uppercase text-[9px] tracking-widest"
                            title={`Delete entire batch (${batchStats.total} items across all stages)`}
                        >
                            Delete Batch ({batchStats.total})
                        </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-8">
                  {stageItems.map((item) => (
                    <div 
                      key={item.id} 
                      className={`group relative bg-white dark:bg-slate-900 rounded-[2rem] border-2 transition-all duration-300 flex flex-col overflow-hidden ${
                        selectedIds.includes(item.id) 
                          ? 'border-blue-600 shadow-2xl shadow-blue-100 dark:shadow-none scale-[1.02]' 
                          : 'border-slate-100 dark:border-slate-800 hover:border-blue-200 dark:hover:border-blue-700 shadow-xl shadow-slate-200/50 dark:shadow-none'
                      }`}
                    >
                      {/* Checkbox Overlay (always reachable on touch/tablet) */}
                      <button 
                        onClick={() => toggleSelect(item.id)}
                        aria-label={`Select ${item.product_name}`}
                        className={`absolute top-4 left-4 z-10 h-8 w-8 rounded-xl flex items-center justify-center transition-all ${
                            selectedIds.includes(item.id)
                              ? 'bg-blue-600 text-white'
                              : 'bg-white/90 dark:bg-slate-800/90 backdrop-blur shadow-md text-slate-400 hover:text-blue-600'
                        }`}
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" /></svg>
                      </button>

                      {/* Image Container */}
                      <div className="aspect-square relative overflow-hidden bg-slate-50 dark:bg-slate-800 group-hover:bg-blue-50 dark:group-hover:bg-slate-800/80 transition-colors">
                        {(() => {
                          const allImages = [item.image_url, item.image_url2, item.image_url3, item.image_url4].filter((img): img is string => Boolean(img));
                          if (allImages.length <= 1) {
                            if (isPdfUrl(item.image_url)) {
                              return (
                                <a
                                  href={item.image_url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="w-full h-full flex flex-col items-center justify-center gap-2 text-blue-600 dark:text-blue-400 p-6"
                                >
                                  <svg className="w-12 h-12" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" /></svg>
                                  <span className="text-[10px] font-black uppercase tracking-widest">PDF Artwork ↗</span>
                                </a>
                              );
                            }
                            return (
                              <button
                                type="button"
                                className="w-full h-full cursor-pointer text-left"
                                onClick={() => {
                                  const nonPlaceholder = allImages.filter(img => !img.includes('placeholder.svg'));
                                  if (nonPlaceholder.length > 0) setLightboxState({ images: nonPlaceholder, initialIndex: 0 });
                                }}
                              >
                                <Image 
                                  src={getPrinterQualityImage(item.image_url)} 
                                  alt={item.product_name} 
                                  fill 
                                  loading="lazy"
                                  className="object-contain p-6 group-hover:scale-110 transition-transform duration-700 ease-out"
                                  unoptimized
                                />
                              </button>
                            );
                          }
                          return (
                            <div className="grid grid-cols-2 grid-rows-2 w-full h-full gap-px bg-slate-100 dark:bg-slate-700">
                              {allImages.slice(0, 4).map((img, idx) => (
                                <button
                                  type="button"
                                  key={idx}
                                  className="relative bg-slate-50 dark:bg-slate-800 cursor-pointer hover:bg-blue-50 transition-colors"
                                  onClick={() => setLightboxState({ images: allImages, initialIndex: idx })}
                                >
                                  {isPdfUrl(img) ? (
                                    <div className="w-full h-full flex items-center justify-center text-[10px] font-black uppercase text-blue-600">PDF</div>
                                  ) : (
                                    <Image 
                                      src={getPrinterQualityImage(img)} 
                                      alt={`${item.product_name} ${idx + 1}`} 
                                      fill 
                                      loading="lazy"
                                      className="object-contain p-1"
                                      unoptimized
                                    />
                                  )}
                                </button>
                              ))}
                            </div>
                          );
                        })()}
                        <div className="absolute inset-0 bg-gradient-to-t from-black/20 to-transparent opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none"></div>

                        {/* Priority marker (hover for who/why, click for note) */}
                        <div className="absolute top-4 right-4 z-10">
                          <PriorityBadge
                            active={item.is_priority}
                            by={item.priority_by}
                            at={item.priority_at}
                            note={item.priority_note}
                            onClick={() => setDetailItem(item)}
                          />
                        </div>

                        {/* Detail View FAB */}
                        <button
                          onClick={(e) => { e.stopPropagation(); setDetailItem(item); }}
                          className="absolute bottom-3 right-3 z-10 h-10 w-10 rounded-full bg-slate-900/80 backdrop-blur text-white shadow-lg flex items-center justify-center hover:bg-blue-600 hover:scale-110 transition-all"
                          title="View item details"
                          aria-label={`View details for ${item.product_name}`}
                        >
                          <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0zM10 7v3m0 0v3m0-3h3m-3 0H7" /></svg>
                        </button>
                      </div>

                      {/* Content */}
                      <div className="p-6 flex-grow flex flex-col">
                        <div className="mb-3">
                            <p className="text-[10px] font-black text-slate-500 dark:text-slate-400 uppercase tracking-widest mb-1 truncate">{item.customer_name}</p>
                            <h3 className="text-lg font-black text-slate-900 dark:text-white leading-tight uppercase italic truncate">{item.product_name}</h3>
                        </div>

                        <ColorVariantBadge variant={item.variant} compact className="mb-3" />

                        <div className="flex gap-2 mb-4">
                            <span className="bg-slate-900 dark:bg-slate-700 text-white px-3 py-1 rounded-lg text-[10px] font-black uppercase tracking-widest italic">
                                x{item.quantity}
                            </span>
                            <span className="bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 text-slate-700 dark:text-slate-300 px-3 py-1 rounded-lg text-[10px] font-black uppercase tracking-widest truncate">
                                {item.variant || 'Standard'}
                            </span>
                        </div>

                        <button
                          disabled={busyIds.has(item.id)}
                          onClick={(e) => { e.stopPropagation(); toggleItemPriority(item.id, !item.is_priority); }}
                          title={item.is_priority ? 'Remove priority from this item' : 'Mark this item as priority'}
                          className={`mb-3 w-full py-2 rounded-xl text-[9px] font-black uppercase tracking-widest transition-all border flex items-center justify-center gap-1.5 ${
                            item.is_priority
                              ? 'bg-amber-400 border-amber-400 text-amber-950'
                              : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:border-amber-200 hover:text-amber-600'
                          }`}
                        >
                          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" /><line x1="4" y1="22" x2="4" y2="15" strokeLinecap="round" strokeWidth={2.5} /></svg>
                          {item.is_priority ? 'Priority Item' : 'Mark Priority'}
                        </button>

                        {canDeleteItem && (
                          <button
                            onClick={(e) => { e.stopPropagation(); setDeleteTarget({ mode: 'item', item }); }}
                            className="mb-4 w-full py-2 bg-red-50/80 dark:bg-red-950/40 border border-red-200/80 dark:border-red-800 text-red-600 dark:text-red-400 rounded-xl text-[9px] font-black uppercase tracking-widest hover:bg-red-100 hover:border-red-300 transition-all flex items-center justify-center gap-1.5"
                            title="Remove only this item"
                          >
                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h14" /></svg>
                            Remove Item
                          </button>
                        )}

                        <div className="mt-auto space-y-2">
                            <div className="flex justify-between items-end mb-1 px-1">
                                <label className="text-[9px] font-black text-slate-500 dark:text-slate-400 uppercase tracking-widest">Quick Move</label>
                                <button 
                                    onClick={() => router.push(`/orders/${item.id}/edit`)}
                                    className="text-[9px] font-black text-blue-600 dark:text-blue-400 uppercase tracking-widest hover:text-slate-900 dark:hover:text-white transition-colors flex items-center gap-1"
                                >
                                    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" /></svg>
                                    Modify
                                </button>
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                                {STAGES.map((s) => (
                                    <button
                                        key={s}
                                        disabled={item.status === s || busyIds.has(item.id)}
                                        onClick={() => updateStatus(item.id, item.status, s)}
                                        className={`py-2 rounded-xl text-[8px] font-black uppercase tracking-[0.15em] transition-all border disabled:cursor-default ${
                                            item.status === s 
                                                ? 'bg-blue-600 border-blue-600 text-white shadow-lg shadow-blue-100 dark:shadow-none' 
                                                : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:border-blue-200 hover:text-blue-600 disabled:opacity-40'
                                        }`}
                                    >
                                        {s === 'RECEIVED' ? 'New' : s}
                                    </button>
                                ))}
                            </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            );
          })}
          {orderedGroups.length > visibleBatches && (
            <div className="flex flex-wrap items-center justify-center gap-3 pt-4">
              <button
                type="button"
                onClick={() => setVisibleBatches((n) => n + BATCH_PAGE_SIZE)}
                className="px-6 py-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white rounded-2xl font-black uppercase text-[10px] tracking-widest hover:border-blue-300 hover:text-blue-600 transition-all shadow-sm"
              >
                Show More Batches ({orderedGroups.length - visibleBatches} remaining)
              </button>
              <button
                type="button"
                onClick={() => setVisibleBatches(orderedGroups.length)}
                className="px-5 py-3 bg-slate-900 dark:bg-blue-600 text-white rounded-2xl font-black uppercase text-[10px] tracking-widest hover:bg-blue-600 transition-all shadow-sm"
              >
                Show All ({orderedGroups.length})
              </button>
            </div>
          )}
        </div>
      )}

      <ToastNotifications onNotificationClick={handleNotificationClick} />
      {lightboxState && (
        <ImageLightbox
          images={lightboxState.images}
          initialIndex={lightboxState.initialIndex}
          onClose={() => setLightboxState(null)}
        />
      )}
      {detailItem && (() => {
        const liveItem = items.find(i => i.id === detailItem.id);
        return liveItem ? (
          <ItemDetailModal
            key={liveItem.id}
            item={liveItem}
            onClose={() => setDetailItem(null)}
            onPriorityChange={(u) => {
              const actor = session?.user?.email || undefined;
              const now = new Date().toISOString();
              setItems(prev => prev.map(i => i.id === liveItem.id ? {
                ...i,
                is_priority: u.is_priority ? 1 : 0,
                priority_note: u.priority_note,
                priority_by: u.is_priority ? actor : undefined,
                priority_at: u.is_priority ? now : undefined,
              } : i));
            }}
          />
        ) : null;
      })()}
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

export default function DashboardPage() {
  return (
    <Suspense fallback={<div className="flex flex-col items-center justify-center min-h-screen gap-4">
        <div className="h-12 w-12 border-4 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
        <p className="font-black text-[10px] uppercase tracking-widest text-slate-400 italic">Accessing Printer Vault</p>
    </div>}>
      <DashboardContent />
    </Suspense>
  );
}
