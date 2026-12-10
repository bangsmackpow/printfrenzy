"use client";

import { useEffect, useRef, useState } from 'react';
import { logClient } from '@/utils/clientLogger';
import { formatLocalDateTime } from '@/utils/dateUtils';

interface PriorityControlProps {
  scope: 'item' | 'batch';
  id?: string;
  orderNumber?: string;
  active?: boolean | number | null;
  by?: string | null;
  at?: string | null;
  note?: string | null;
  label?: string;
  placeholder?: string;
  onChange?: (update: { is_priority: boolean; priority_note: string }) => void;
  className?: string;
}

export function PriorityControl({
  scope,
  id,
  orderNumber,
  active,
  by,
  at,
  note,
  label = 'Priority',
  placeholder = 'Why is this priority? Add context for the production team...',
  onChange,
  className = '',
}: PriorityControlProps) {
  const [pendingPriority, setPendingPriority] = useState<boolean | null>(null);
  const [draftNote, setDraftNote] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    };
  }, []);

  const isPriority = pendingPriority ?? !!active;
  const committedNote = note || '';
  const noteValue = draftNote ?? committedNote;
  const noteDirty = draftNote !== null && draftNote !== committedNote;

  const save = async (nextIsPriority: boolean, nextNote: string, clearDraft: boolean) => {
    setSaving(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/orders/priority', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope,
          id,
          order_number: orderNumber,
          is_priority: nextIsPriority,
          note: nextNote,
        }),
      });
      if (res.ok) {
        onChange?.({ is_priority: nextIsPriority, priority_note: nextNote });
        setPendingPriority(null);
        if (clearDraft) setDraftNote(null);
        setSavedFlash(true);
        if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
        flashTimerRef.current = setTimeout(() => setSavedFlash(false), 1200);
      } else {
        setPendingPriority(null);
        const data = await res.json().catch(() => ({}));
        setErrorMsg(data.error || 'Failed to save priority');
        logClient.error('priority_save_failed', { scope, id, orderNumber, status: res.status });
      }
    } catch (err) {
      setPendingPriority(null);
      setErrorMsg('Network error saving priority');
      logClient.error('priority_save_error', { scope, id, orderNumber, error: err instanceof Error ? err.message : String(err) });
    } finally {
      setSaving(false);
    }
  };

  const toggle = () => {
    if (saving) return;
    const next = !isPriority;
    setPendingPriority(next);
    void save(next, noteValue, false);
  };

  const handleNoteBlur = () => {
    if (!noteDirty || saving) return;
    void save(isPriority, draftNote as string, true);
  };

  const when = formatLocalDateTime(at);

  return (
    <div className={`rounded-2xl border-2 transition-all p-4 ${isPriority ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-700' : 'bg-slate-50 dark:bg-slate-800/70 border-slate-100 dark:border-slate-700'} ${className}`}>
      <div className="flex items-center justify-between gap-3">
        <label className={`flex items-center gap-3 select-none ${saving ? 'cursor-wait opacity-70' : 'cursor-pointer'}`}>
          <span className={`relative h-6 w-11 rounded-full transition-colors ${isPriority ? 'bg-amber-400' : 'bg-slate-300 dark:bg-slate-600'}`}>
            <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${isPriority ? 'left-[1.375rem]' : 'left-0.5'}`} />
          </span>
          <input
            type="checkbox"
            checked={isPriority}
            disabled={saving}
            onChange={toggle}
            className="sr-only peer"
          />
          <span className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-slate-700 dark:text-slate-200 peer-focus-visible:ring-2 peer-focus-visible:ring-amber-500 rounded">
            <svg className={`h-3.5 w-3.5 ${isPriority ? 'text-amber-600' : 'text-slate-400'}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
              <line x1="4" y1="22" x2="4" y2="15" strokeLinecap="round" strokeWidth={2.5} />
            </svg>
            {label}
          </span>
        </label>
        <span className="text-[9px] font-black uppercase tracking-widest text-slate-500 dark:text-slate-400">
          {saving ? 'Saving…' : savedFlash ? 'Saved ✓' : isPriority && by ? `By ${by}${when ? ` · ${when}` : ''}` : ''}
        </span>
      </div>

      {isPriority && (
        <div className="mt-3 space-y-2">
          <textarea
            value={noteValue}
            onChange={(e) => setDraftNote(e.target.value)}
            onBlur={handleNoteBlur}
            placeholder={placeholder}
            rows={2}
            className="w-full bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-700 rounded-xl px-3 py-2 text-sm font-bold text-slate-700 dark:text-slate-100 outline-none focus:ring-2 focus:ring-amber-400 transition-all resize-none"
          />
          {noteDirty && (
            <div className="flex justify-end">
              <button
                type="button"
                disabled={saving}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void save(isPriority, draftNote as string, true)}
                className="px-3 py-1 rounded-lg bg-amber-500 text-amber-950 text-[9px] font-black uppercase tracking-widest hover:bg-amber-400 disabled:opacity-50"
              >
                Save Note
              </button>
            </div>
          )}
        </div>
      )}
      {errorMsg && (
        <p className="mt-2 text-[10px] font-bold text-red-600 dark:text-red-400">{errorMsg}</p>
      )}
    </div>
  );
}
