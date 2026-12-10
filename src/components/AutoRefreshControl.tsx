"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

const REFRESH_KEY = 'pf_queue_refresh';
const REFRESH_OPTIONS = [
  { value: '60', label: '60s' },
  { value: '30', label: '30s' },
  { value: '15', label: '15s' },
  { value: 'disabled', label: 'Off' },
];
const VISIBILITY_COOLDOWN_MS = 10_000;
const LAST_VIS_REFRESH_KEY = 'pf_queue_last_vis_refresh';

const refreshListeners = new Set<() => void>();

function subscribeRefreshInterval(listener: () => void): () => void {
  refreshListeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === REFRESH_KEY) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    refreshListeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

function getRefreshSnapshot(): string {
  if (typeof window === 'undefined') return '60';
  try {
    const saved = localStorage.getItem(REFRESH_KEY);
    if (saved === '5') return '15';
    return saved && REFRESH_OPTIONS.some((o) => o.value === saved) ? saved : '60';
  } catch {
    return '60';
  }
}

function getServerRefreshSnapshot(): string {
  return '60';
}

interface AutoRefreshControlProps {
  onRefresh: () => void;
}

export function AutoRefreshControl({ onRefresh }: AutoRefreshControlProps) {
  const refreshInterval = useSyncExternalStore(
    subscribeRefreshInterval,
    getRefreshSnapshot,
    getServerRefreshSnapshot
  );
  const [countdown, setCountdown] = useState<number>(60);

  const lastInteractionRef = useRef(0);
  const lastVisibilityRefreshRef = useRef(0);
  const onRefreshRef = useRef(onRefresh);

  useEffect(() => {
    onRefreshRef.current = onRefresh;
  }, [onRefresh]);

  useEffect(() => {
    const markInteraction = (e: Event) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase() || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') {
        lastInteractionRef.current = Date.now();
      }
    };
    window.addEventListener('keydown', markInteraction, { passive: true });
    window.addEventListener('pointerdown', markInteraction, { passive: true });
    return () => {
      window.removeEventListener('keydown', markInteraction);
      window.removeEventListener('pointerdown', markInteraction);
    };
  }, []);

  useEffect(() => {
    if (refreshInterval === 'disabled') return;
    const seconds = parseInt(refreshInterval, 10);
    let remaining = seconds;

    const tick = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return;
      }
      if (Date.now() - lastInteractionRef.current < 2500) {
        return;
      }
      if (remaining <= 1) {
        const now = Date.now();
        remaining = seconds;
        setCountdown(seconds);
        lastVisibilityRefreshRef.current = now;
        try {
          localStorage.setItem(LAST_VIS_REFRESH_KEY, String(now));
        } catch {
          // ignore storage errors
        }
        onRefreshRef.current();
      } else {
        remaining -= 1;
        setCountdown(remaining);
      }
    }, 1000);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        const now = Date.now();
        let sharedLast = 0;
        try {
          sharedLast = Number(localStorage.getItem(LAST_VIS_REFRESH_KEY) || '0') || 0;
        } catch {
          // ignore storage errors
        }
        const effectiveLast = Math.max(lastVisibilityRefreshRef.current, sharedLast);
        if (now - effectiveLast >= VISIBILITY_COOLDOWN_MS) {
          lastVisibilityRefreshRef.current = now;
          try {
            localStorage.setItem(LAST_VIS_REFRESH_KEY, String(now));
          } catch {
            // ignore storage errors
          }
          remaining = seconds;
          setCountdown(seconds);
          onRefreshRef.current();
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      clearInterval(tick);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [refreshInterval]);

  const handleRefreshChange = (value: string) => {
    try {
      localStorage.setItem(REFRESH_KEY, value);
    } catch {
      // ignore storage errors
    }
    refreshListeners.forEach((l) => l());
    if (value !== 'disabled') {
      setCountdown(parseInt(value, 10));
    }
  };

  return (
    <div className="flex items-center gap-3 bg-white dark:bg-slate-900 p-1.5 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-700">
      <select
        value={refreshInterval}
        onChange={(e) => handleRefreshChange(e.target.value)}
        aria-label="Auto-refresh interval"
        className="bg-transparent text-[10px] font-black uppercase tracking-widest text-slate-600 dark:text-slate-300 cursor-pointer outline-none appearance-none pl-3 pr-1 py-2"
      >
        {REFRESH_OPTIONS.map((opt) => (
          <option key={opt.value} value={opt.value} className="dark:bg-slate-900">
            {opt.label}
          </option>
        ))}
      </select>
      {refreshInterval !== 'disabled' ? (
        <span className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-slate-500 dark:text-slate-400 whitespace-nowrap pr-2 tabular-nums">
          <span
            className={`h-2 w-2 rounded-full ${
              countdown <= 5 ? 'bg-red-500 animate-pulse' : 'bg-blue-600'
            }`}
          />
          {countdown}s
        </span>
      ) : (
        <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 dark:text-slate-500 whitespace-nowrap pr-3">
          Off
        </span>
      )}
    </div>
  );
}
