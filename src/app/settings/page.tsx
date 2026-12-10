"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { logClient } from "@/utils/clientLogger";

export default function SettingsPage() {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [status, setStatus] = useState<"idle" | "submitting" | "success" | "error">("idle");
  const [message, setMessage] = useState("");
  const router = useRouter();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      setMessage("New passwords do not match");
      setStatus("error");
      return;
    }

    setStatus("submitting");
    setMessage("");

    try {
      const res = await fetch("/api/user/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });

      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setStatus("success");
        setMessage("Password changed successfully!");
        setCurrentPassword("");
        setNewPassword("");
        setConfirmPassword("");
      } else {
        setStatus("error");
        setMessage(data.error || "Failed to change password");
      }
    } catch (err) {
      logClient.error('settings_password_change_failed', { error: err instanceof Error ? err.message : String(err) });
      setStatus("error");
      setMessage("A network error occurred.");
    }
  };

  return (
    <div className="min-h-screen bg-[#f8fafc] dark:bg-slate-950 py-16 px-4">
      <div className="max-w-md mx-auto">
        <div className="mb-10 text-center">
          <h1 className="text-3xl font-black text-slate-900 dark:text-slate-100 tracking-tight italic">Account Settings</h1>
          <p className="text-slate-500 dark:text-slate-400 mt-2 font-medium">Keep your production credentials secure.</p>
        </div>

        <div className="bg-white dark:bg-slate-900 rounded-[2rem] shadow-xl shadow-slate-200/50 dark:shadow-none border border-slate-200 dark:border-slate-800 overflow-hidden">
          <form onSubmit={handleSubmit} className="p-8 space-y-6">
            {message && (
              <div className={`p-4 rounded-2xl text-sm font-bold border flex items-center gap-3 animate-in slide-in-from-top-2 ${
                status === 'success'
                  ? 'bg-green-50 dark:bg-emerald-950/40 text-green-700 dark:text-emerald-300 border-green-100 dark:border-emerald-800'
                  : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border-red-100 dark:border-red-800'
              }`}>
                {status === 'success' ? (
                  <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>
                ) : (
                  <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                )}
                {message}
              </div>
            )}

            <div>
              <label htmlFor="settings-current-password" className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-2 ml-1">Current Password</label>
              <input 
                id="settings-current-password"
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={e => setCurrentPassword(e.target.value)}
                className="w-full px-4 py-4 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-2xl focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all font-bold placeholder:text-slate-400"
                required 
              />
            </div>

            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-6">
              <div>
                <label htmlFor="settings-new-password" className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-2 ml-1">New Password</label>
                <input 
                  id="settings-new-password"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  maxLength={128}
                  placeholder="Min 8 characters"
                  value={newPassword}
                  onChange={e => setNewPassword(e.target.value)}
                  className="w-full px-4 py-4 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-2xl focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all font-bold placeholder:text-slate-400"
                  required 
                />
              </div>

              <div>
                <label htmlFor="settings-confirm-password" className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-2 ml-1">Confirm New Password</label>
                <input 
                  id="settings-confirm-password"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  maxLength={128}
                  value={confirmPassword}
                  onChange={e => setConfirmPassword(e.target.value)}
                  className="w-full px-4 py-4 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-2xl focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all font-bold placeholder:text-slate-400"
                  required 
                />
              </div>
            </div>

            <button 
              disabled={status === "submitting"} 
              className={`w-full py-5 rounded-2xl font-black text-lg transition-all transform active:scale-[0.98] flex items-center justify-center gap-3 shadow-xl dark:shadow-none ${
                status === "submitting"
                ? "bg-slate-100 dark:bg-slate-800 text-slate-400 cursor-not-allowed"
                : "bg-slate-900 dark:bg-blue-600 hover:bg-blue-600 dark:hover:bg-blue-500 text-white shadow-blue-200/50"
              }`}
            >
              {status === "submitting" ? "Updating..." : "Update Password"}
            </button>
            
            <button 
              type="button"
              onClick={() => router.push("/dashboard")}
              className="w-full text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 font-bold text-sm transition-colors mt-2"
            >
              Back to Dashboard
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
