"use client";

import { useEffect } from "react";
import { logClient } from "@/utils/clientLogger";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    logClient.error("react_global_error_boundary", {
      error: error.message || "Unhandled global render error",
      digest: error.digest,
      stack: error.stack ? error.stack.slice(0, 800) : undefined,
    });
  }, [error]);

  return (
    <html lang="en">
      <body className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-8 text-center shadow-xl space-y-4">
          <p className="text-[10px] font-black uppercase tracking-widest text-red-600 dark:text-red-400">
            Application Error
          </p>
          <h1 className="text-2xl font-black uppercase italic">
            Something went wrong
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 font-medium">
            An unexpected layout error occurred. Please try reloading the page.
          </p>
          {error.digest && (
            <p className="text-[11px] font-mono text-slate-400">
              Ref: {error.digest}
            </p>
          )}
          <div className="flex gap-3 justify-center pt-2">
            <button
              onClick={reset}
              className="px-6 py-3 rounded-2xl bg-blue-600 text-white text-xs font-black uppercase tracking-widest hover:bg-blue-500 transition-colors"
            >
              Try Again
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
