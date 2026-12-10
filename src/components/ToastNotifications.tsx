"use client";

import { useState, useEffect, useCallback, useRef } from 'react';
import { useSession } from "next-auth/react";
import { logClient } from '@/utils/clientLogger';

interface Notification {
  id: number;
  user_email: string;
  order_id: string;
  order_number: string;
  customer_name: string;
  product_name: string;
  from_stage: string;
  to_stage: string;
  moved_by: string;
  read: number;
  timestamp: string;
  type?: 'INFO' | 'ERROR';
  errorDetails?: Record<string, unknown>;
  traceId?: string;
}

interface ToastNotificationProps {
  onNotificationClick?: (notification: Notification) => void;
}

function toSqliteUtc(d: Date): string {
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

export function useNotifications() {
  const { data: session } = useSession();
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const lastPollRef = useRef<string | null>(null);
  const seenIdsRef = useRef<Set<number>>(new Set());

  const addError = useCallback((error: string, traceId?: string, details?: Record<string, unknown>) => {
    const id = Date.now();
    setNotifications(prev => [{
      id,
      user_email: '',
      order_id: '',
      order_number: 'ERROR',
      customer_name: 'Diagnostic',
      product_name: error,
      from_stage: '',
      to_stage: '',
      moved_by: 'System',
      read: 0,
      timestamp: new Date().toISOString(),
      type: 'ERROR',
      errorDetails: details,
      traceId
    }, ...prev]);
  }, []);

  const pollNotifications = useCallback(async () => {
    if (!session) return;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    try {
      const url = lastPollRef.current
        ? `/api/notifications/poll?since=${encodeURIComponent(lastPollRef.current)}`
        : '/api/notifications/poll';
      const res = await fetch(url);
      if (res.ok) {
        const data = (await res.json()) as Notification[];
        const fresh = data.filter((n) => !seenIdsRef.current.has(n.id));
        if (fresh.length > 0) {
          fresh.forEach((n) => seenIdsRef.current.add(n.id));
          setNotifications(prev => [...fresh.map((n) => ({ ...n, type: 'INFO' as const })), ...prev]);
        }
        lastPollRef.current = toSqliteUtc(new Date());
      }
    } catch (err) {
      logClient.error('notifications_poll_failed', { error: err instanceof Error ? err.message : String(err) });
    }
  }, [session]);

  useEffect(() => {
    if (!session) return;
    void pollNotifications();
    const interval = setInterval(() => {
      void pollNotifications();
    }, 10000);
    const onVis = () => {
      if (document.visibilityState === 'visible') void pollNotifications();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [session, pollNotifications]);

  const dismissNotification = useCallback((id: number) => {
    setNotifications(prev => {
      const target = prev.find(n => n.id === id);
      if (target?.type !== 'ERROR') {
        fetch('/api/notifications/read', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids: [id] }),
        }).catch((err) => {
          logClient.error('notifications_mark_read_failed', { id, error: err instanceof Error ? err.message : String(err) });
        });
      }
      return prev.filter(n => n.id !== id);
    });
  }, []);

  const dismissAll = useCallback(() => {
    setNotifications([]);
    fetch('/api/notifications/read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    }).catch((err) => {
      logClient.error('notifications_mark_all_read_failed', { error: err instanceof Error ? err.message : String(err) });
    });
  }, []);

  return { notifications, dismissNotification, dismissAll, pollNotifications, addError, copiedId, setCopiedId };
}

export function ToastNotifications({ onNotificationClick }: ToastNotificationProps) {
  const { notifications, dismissNotification, dismissAll, copiedId, setCopiedId } = useNotifications();

  useEffect(() => {
    const handleGlobalError = (e: Event) => {
      const custom = e as CustomEvent<unknown>;
      if (custom.detail) {
        // Reserved for global error event listeners
      }
    };
    window.addEventListener('pf-error', handleGlobalError);
    return () => window.removeEventListener('pf-error', handleGlobalError);
  }, []);

  if (notifications.length === 0) return null;

  const stageColors: Record<string, string> = {
    RECEIVED: 'bg-slate-600',
    ORDERING: 'bg-amber-500',
    PRINTING: 'bg-blue-600',
    STAGING: 'bg-purple-500',
    PRODUCTION: 'bg-orange-500',
    COMPLETED: 'bg-emerald-500',
    ARCHIVED: 'bg-slate-400',
  };

  const copyDiagnostic = async (notif: Notification) => {
    const data = JSON.stringify({
      traceId: notif.traceId,
      error: notif.product_name,
      details: notif.errorDetails,
      timestamp: notif.timestamp,
      url: window.location.href
    }, null, 2);
    try {
      await navigator.clipboard.writeText(data);
      setCopiedId(notif.id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch (err) {
      logClient.error('notifications_copy_diag_failed', { error: err instanceof Error ? err.message : String(err) });
    }
  };

  return (
    <div className="fixed top-4 right-4 z-[100] flex flex-col gap-3 max-w-md w-full pointer-events-none">
      <div className="flex justify-end pointer-events-auto mb-1">
        {notifications.length > 1 && (
          <button
            onClick={dismissAll}
            className="text-[10px] font-black uppercase tracking-widest text-slate-500 hover:text-slate-700 dark:text-slate-300 dark:hover:text-white bg-white/90 dark:bg-slate-800/90 backdrop-blur px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700"
          >
            Dismiss All
          </button>
        )}
      </div>
      {notifications.slice(0, 5).map((notif) => (
        <div
          key={notif.id}
          className={`pointer-events-auto rounded-2xl shadow-2xl border p-5 animate-in slide-in-from-right-full fade-in duration-300 cursor-pointer hover:shadow-3xl transition-shadow ${
            notif.type === 'ERROR'
              ? 'bg-red-50 dark:bg-red-950/90 border-red-200 dark:border-red-800'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700'
          }`}
          onClick={() => {
            if (notif.type !== 'ERROR') {
              dismissNotification(notif.id);
              onNotificationClick?.(notif);
            }
          }}
        >
          <div className="flex items-start gap-4">
            <div className={`h-10 w-10 rounded-xl ${notif.type === 'ERROR' ? 'bg-red-600' : (stageColors[notif.to_stage] || 'bg-slate-500')} flex items-center justify-center flex-shrink-0`}>
              {notif.type === 'ERROR' ? (
                <svg className="h-5 w-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>
              ) : (
                <svg className="h-5 w-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7l5 5m0 0l-5 5m5-5H6" /></svg>
              )}
            </div>
            <div className="flex-1 min-w-0">
              {notif.type === 'ERROR' ? (
                <>
                  <p className="text-sm font-black text-red-900 dark:text-red-100 uppercase italic tracking-tighter">System Error</p>
                  <p className="text-xs text-red-700 dark:text-red-300 mt-1 font-bold">{notif.product_name}</p>
                  {notif.traceId && (
                    <p className="text-[10px] font-black text-red-500 mt-2 uppercase tracking-widest">Support ID: {notif.traceId}</p>
                  )}
                  <button
                    onClick={(e) => { e.stopPropagation(); void copyDiagnostic(notif); }}
                    className="mt-3 text-[9px] font-black uppercase tracking-widest bg-red-600 text-white px-3 py-1.5 rounded-lg hover:bg-slate-900 transition-colors"
                  >
                    {copiedId === notif.id ? 'Copied!' : 'Copy Diagnostic Data'}
                  </button>
                </>
              ) : (
                <>
                  <p className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    <span className="text-slate-500 dark:text-slate-400 font-medium">{notif.moved_by}</span> moved{' '}
                    <span className="text-blue-600 dark:text-blue-400">#{notif.order_number}</span>
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                    {notif.customer_name} — {notif.product_name}
                  </p>
                  <div className="flex items-center gap-2 mt-2">
                    <span className="text-[9px] font-black uppercase tracking-widest text-slate-400">{notif.from_stage}</span>
                    <svg className="h-3 w-3 text-slate-300 dark:text-slate-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7l5 5m0 0l-5 5m5-5H6" />
                    </svg>
                    <span className={`text-[9px] font-black uppercase tracking-widest text-white px-2 py-0.5 rounded ${stageColors[notif.to_stage] || 'bg-slate-500'}`}>
                      {notif.to_stage}
                    </span>
                  </div>
                </>
              )}
            </div>
            <button
              aria-label="Dismiss notification"
              onClick={(e) => {
                e.stopPropagation();
                dismissNotification(notif.id);
              }}
              className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 flex-shrink-0"
            >
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
