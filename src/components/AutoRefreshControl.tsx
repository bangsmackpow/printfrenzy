"use client";

import { useEffect, useRef, useState } from 'react';

const REFRESH_KEY = 'pf_queue_refresh';
const REFRESH_OPTIONS = [
  { value: '60', label: '60s' },
  { value: '30', label: '30s' },
  { value: '5', label: '5s' },
  { value: 'disabled', label: 'Off' },
];

interface AutoRefreshControlProps {
  onRefresh: () => void;
}

export function AutoRefreshControl({ onRefresh }: AutoRefreshControlProps) {
  const [refreshInterval, setRefreshInterval] = useState<string>(() => {
    if (typeof window === 'undefined') return '60';
    const saved = localStorage.getItem(REFRESH_KEY);
    return saved && REFRESH_OPTIONS.some((o) => o.value === saved) ? saved : '60';
  });
  const [countdown, setCountdown] = useState<number | null>(() => {
    if (typeof window === 'undefined') return 60;
    const saved = localStorage.getItem(REFRESH_KEY);
    if (saved === 'disabled') return null;
    return saved && REFRESH_OPTIONS.some((o) => o.value === saved) ? parseInt(saved, 10) : 60;
  });

  const lastActivityRef = useRef(0);
  const onRefreshRef = useRef(onRefresh);

  useEffect(() => {
    onRefreshRef.current = onRefresh;
  }, [onRefresh]);

  useEffect(() => {
    lastActivityRef.current = Date.now();
    const markActive = () => {
      lastActivityRef.current = Date.now();
    };
    const events: (keyof WindowEventMap)[] = [
      'mousemove',
      'mousedown',
      'keydown',
      'touchstart',
      'wheel',
      'focus',
      'scroll',
    ];
    events.forEach((e) => window.addEventListener(e, markActive, { passive: true }));
    return () => events.forEach((e) => window.removeEventListener(e, markActive));
  }, []);

  useEffect(() => {
    if (refreshInterval === 'disabled') return;
    const seconds = parseInt(refreshInterval, 10);
    let remaining = seconds;

    const tick = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return;
      }
      const idleMs = Date.now() - lastActivityRef.current;
      if (idleMs < 1000) {
        remaining = seconds;
        setCountdown(seconds);
        return;
      }
      if (remaining <= 1) {
        remaining = seconds;
        setCountdown(seconds);
        onRefreshRef.current();
      } else {
        remaining -= 1;
        setCountdown(remaining);
      }
    }, 1000);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        remaining = seconds;
        setCountdown(seconds);
        onRefreshRef.current();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      clearInterval(tick);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [refreshInterval]);

  const handleRefreshChange = (value: string) => {
    setRefreshInterval(value);
    localStorage.setItem(REFRESH_KEY, value);
    setCountdown(value === 'disabled' ? null : parseInt(value, 10));
    lastActivityRef.current = Date.now();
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
      {countdown !== null ? (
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
