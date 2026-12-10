"use client";

import { useEffect, useState } from "react";

export type DeleteTarget =
  | {
      mode: "item";
      item: {
        id: string;
        order_number: string;
        customer_name: string;
        product_name: string;
        variant?: string;
        quantity: number;
        status: string;
      };
    }
  | {
      mode: "batch";
      orderNumber: string;
      totalCount: number;
      stageBreakdown: Record<string, number>;
    };

interface DeleteConfirmModalProps {
  target: DeleteTarget;
  onClose: () => void;
  onConfirm: () => Promise<string | null>;
}

const STAGE_ORDER = [
  "RECEIVED",
  "ORDERING",
  "PRINTING",
  "STAGING",
  "PRODUCTION",
  "COMPLETED",
  "ARCHIVED",
];

function formatStageLabel(stage: string): string {
  return stage === "RECEIVED" ? "New" : stage;
}

export function DeleteConfirmModal({ target, onClose, onConfirm }: DeleteConfirmModalProps) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmText, setConfirmText] = useState("");

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose, submitting]);

  const isBatch = target.mode === "batch";
  const canSubmitBatch = isBatch && confirmText.trim() === target.orderNumber.trim();
  const isConfirmDisabled = submitting || (isBatch && !canSubmitBatch);

  const handleConfirm = async () => {
    if (isConfirmDisabled) return;
    setSubmitting(true);
    setError(null);
    try {
      const errMsg = await onConfirm();
      if (errMsg) {
        setError(errMsg);
      }
    } catch {
      setError("Unexpected error while deleting. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  const orderedStages = isBatch
    ? [
        ...STAGE_ORDER.filter((s) => (target.stageBreakdown[s] ?? 0) > 0),
        ...Object.keys(target.stageBreakdown).filter(
          (s) => !STAGE_ORDER.includes(s) && (target.stageBreakdown[s] ?? 0) > 0
        ),
      ]
    : [];

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={() => {
        if (!submitting) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-confirm-title"
    >
      <div
        className="bg-white dark:bg-slate-900 w-full max-w-lg rounded-[2rem] border border-slate-200 dark:border-slate-800 shadow-2xl p-8 space-y-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="h-11 w-11 rounded-2xl bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800 text-red-600 dark:text-red-400 flex items-center justify-center shrink-0">
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h14"
                />
              </svg>
            </div>
            <div>
              <p className="text-[10px] font-black uppercase tracking-widest text-red-600 dark:text-red-400">
                {isBatch ? "Permanent Batch Action" : "Single Item Action"}
              </p>
              <h2
                id="delete-confirm-title"
                className="text-2xl font-black text-slate-900 dark:text-slate-100 tracking-tight uppercase italic"
              >
                {isBatch ? "Delete Entire Batch" : "Remove Single Item"}
              </h2>
            </div>
          </div>

          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close confirmation dialog"
            className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors disabled:opacity-40"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {target.mode === "item" ? (
          <div className="space-y-4">
            <div className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-2xl p-4 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-black uppercase tracking-widest text-slate-500 dark:text-slate-400">
                  Batch #{target.item.order_number}
                </span>
                <span className="px-2.5 py-0.5 rounded-lg bg-slate-900 dark:bg-blue-600 text-white text-[10px] font-black uppercase tracking-widest">
                  {formatStageLabel(target.item.status)}
                </span>
              </div>
              <p className="font-black text-slate-900 dark:text-slate-100 uppercase italic text-base leading-snug">
                {target.item.product_name}
              </p>
              <p className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase">
                Customer: {target.item.customer_name}
              </p>
              <div className="flex flex-wrap gap-2 pt-1">
                <span className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 text-[10px] font-black uppercase">
                  Qty: x{target.item.quantity}
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-[10px] font-black uppercase">
                  {target.item.variant || "Standard"}
                </span>
              </div>
            </div>

            <p className="text-xs font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-xl px-4 py-3">
              Only this 1 line item will be deleted. All other items in Batch #{target.item.order_number} remain untouched.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="bg-red-50 dark:bg-red-950/40 border-2 border-red-200 dark:border-red-800 rounded-2xl p-4 space-y-3">
              <p className="text-sm font-black text-red-900 dark:text-red-200 leading-snug">
                Permanently deletes ALL {target.totalCount}{" "}
                {target.totalCount === 1 ? "item" : "items"} in Batch &ldquo;{target.orderNumber}&rdquo; across every production stage.
              </p>
              {orderedStages.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {orderedStages.map((stage) => (
                    <span
                      key={stage}
                      className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-red-200 dark:border-red-800 text-red-800 dark:text-red-300 text-[10px] font-black uppercase tracking-wider"
                    >
                      {target.stageBreakdown[stage]} in {formatStageLabel(stage)}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <p className="text-xs font-bold text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-4 py-3">
              Existing Shippo shipping label / tracking records are preserved and will not be deleted.
            </p>

            <div className="space-y-2">
              <label
                htmlFor="confirm-batch-name"
                className="block text-[11px] font-black uppercase tracking-wider text-slate-700 dark:text-slate-300"
              >
                Type{" "}
                <code className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-red-700 dark:text-red-400 font-mono normal-case select-all">
                  {target.orderNumber}
                </code>{" "}
                to confirm
              </label>
              <input
                id="confirm-batch-name"
                type="text"
                autoFocus
                disabled={submitting}
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !isConfirmDisabled) {
                    e.preventDefault();
                    void handleConfirm();
                  }
                }}
                placeholder={target.orderNumber}
                className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-4 py-3 text-sm font-bold text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-red-500 focus:border-red-400"
              />
            </div>
          </div>
        )}

        {error && (
          <div className="bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-xs font-bold rounded-xl px-4 py-3">
            {error}
          </div>
        )}

        <div className="flex items-center justify-end gap-3 pt-2">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="px-5 py-3 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-black uppercase text-[10px] tracking-widest hover:bg-slate-50 dark:hover:bg-slate-700 transition-all disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isConfirmDisabled}
            onClick={() => void handleConfirm()}
            className="px-6 py-3 rounded-xl bg-red-600 text-white font-black uppercase text-[10px] tracking-widest hover:bg-red-700 transition-all shadow-lg shadow-red-100 dark:shadow-none disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {submitting
              ? "Deleting..."
              : isBatch
              ? `Delete All ${target.totalCount} ${target.totalCount === 1 ? "Item" : "Items"}`
              : "Remove This Item"}
          </button>
        </div>
      </div>
    </div>
  );
}
