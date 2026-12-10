"use client";

import { useEffect } from 'react';
import Link from 'next/link';
import { logClient } from '@/utils/clientLogger';

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    logClient.error('react_error_boundary', {
      error: error.message || 'Unhandled application error',
      digest: error.digest,
      stack: error.stack ? error.stack.slice(0, 500) : undefined,
    });
  }, [error]);

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-[2rem] p-8 shadow-xl text-center space-y-6">
        <div className="h-14 w-14 mx-auto rounded-2xl bg-red-50 dark:bg-red-950/50 border border-red-100 dark:border-red-800 flex items-center justify-center text-red-600 dark:text-red-400">
          <svg className="h-7 w-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M5.07 19h13.86c1.54 0 2.5-1.67 1.73-3L13.73 4c-.77-1.33-2.69-1.33-3.46 0L3.34 16c-.77 1.33.19 3 1.73 3z" />
          </svg>
        </div>
        <div>
          <p className="text-[10px] font-black uppercase tracking-[0.25em] text-red-600 dark:text-red-400 mb-1">Unexpected Error</p>
          <h1 className="text-2xl font-black italic uppercase text-slate-900 dark:text-slate-100 tracking-tight">Something Went Wrong</h1>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mt-2">
            The issue has been automatically reported to the production team.
          </p>
          {error.digest && (
            <p className="mt-3 text-[10px] font-mono font-bold text-slate-400 dark:text-slate-500">
              Ref: {error.digest}
            </p>
          )}
        </div>
        <div className="flex flex-col sm:flex-row gap-3 pt-2">
          <button
            type="button"
            onClick={() => reset()}
            className="flex-1 py-3.5 px-5 bg-slate-900 dark:bg-blue-600 text-white rounded-2xl text-[10px] font-black uppercase tracking-widest hover:bg-blue-600 dark:hover:bg-blue-500 transition-all"
          >
            Try Again
          </button>
          <Link
            href="/dashboard"
            className="flex-1 py-3.5 px-5 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-2xl text-[10px] font-black uppercase tracking-widest hover:bg-slate-200 dark:hover:bg-slate-700 transition-all"
          >
            Return to Queue
          </Link>
        </div>
      </div>
    </div>
  );
}
