"use client";

import { useEffect, useState, useCallback } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import { logClient } from '@/utils/clientLogger';

interface User {
  id: string;
  email: string;
  role: string;
  created_at: string;
}

export default function AdminUsersPage() {
  const { data: session, status } = useSession();
  const currentUserRole = (session?.user as { role?: string })?.role;
  const currentUserEmail = session?.user?.email || '';
  const isAdmin = currentUserRole === 'ADMIN';
  const router = useRouter();
  const [users, setUsers] = useState<User[]>([]);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState('USER');
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [editEmailValue, setEditEmailValue] = useState('');
  const [resetUserId, setResetUserId] = useState<string | null>(null);
  const [resetPassValue, setResetPassValue] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const fetchUsers = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/users');
      if (res.ok) {
        setUsers(await res.json());
      } else {
        const data = await res.json().catch(() => ({}));
        setFeedback({ type: 'err', msg: data.error || 'Failed to load staff accounts.' });
      }
    } catch (err) {
      setFeedback({ type: 'err', msg: 'Network error loading staff accounts.' });
      logClient.error('admin_users_fetch_failed', { error: err instanceof Error ? err.message : String(err) });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (status === 'unauthenticated') {
      router.push('/login');
      return;
    }
    if (currentUserRole && currentUserRole !== 'ADMIN' && currentUserRole !== 'MANAGER') {
      router.push('/dashboard');
      return;
    }
    if (!currentUserEmail) return;

    let ignore = false;
    (async () => {
      try {
        const res = await fetch('/api/admin/users');
        if (!ignore) {
          if (res.ok) {
            setUsers(await res.json());
          } else {
            const data = await res.json().catch(() => ({}));
            setFeedback({ type: 'err', msg: data.error || 'Failed to load staff accounts.' });
          }
        }
      } catch (err) {
        if (!ignore) setFeedback({ type: 'err', msg: 'Network error loading staff accounts.' });
        logClient.error('admin_users_fetch_failed', { error: err instanceof Error ? err.message : String(err) });
      } finally {
        if (!ignore) setLoading(false);
      }
    })();
    return () => { ignore = true; };
  }, [currentUserEmail, currentUserRole, status, router]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setSubmittingId('create');
    try {
      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, role }),
      });
      if (res.ok) {
        setEmail('');
        setPassword('');
        setFeedback({ type: 'ok', msg: `Created account for ${email}.` });
        await fetchUsers();
      } else {
        const data = await res.json().catch(() => ({}));
        setFeedback({ type: 'err', msg: data.error || 'Failed to create account.' });
      }
    } catch (err) {
      setFeedback({ type: 'err', msg: 'Network error creating account.' });
      logClient.error('admin_user_create_failed', { email, error: err instanceof Error ? err.message : String(err) });
    } finally {
      setSubmittingId(null);
    }
  };

  const handleSaveEmail = async (u: User) => {
    const trimmed = editEmailValue.trim();
    if (!trimmed || trimmed === u.email) {
      setEditingUserId(null);
      return;
    }
    setFeedback(null);
    setSubmittingId(u.id);
    try {
      const res = await fetch('/api/admin/users/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: u.id, email: trimmed }),
      });
      if (res.ok) {
        setEditingUserId(null);
        setFeedback({ type: 'ok', msg: `Updated email to ${trimmed}.` });
        await fetchUsers();
      } else {
        const data = await res.json().catch(() => ({}));
        setFeedback({ type: 'err', msg: data.error || 'Failed to update email.' });
      }
    } catch (err) {
      setFeedback({ type: 'err', msg: 'Network error updating email.' });
      logClient.error('admin_email_update_failed', { id: u.id, error: err instanceof Error ? err.message : String(err) });
    } finally {
      setSubmittingId(null);
    }
  };

  const handleResetPassword = async (id: string) => {
    if (!resetPassValue.trim()) return;
    setFeedback(null);
    setSubmittingId(id);
    try {
      const res = await fetch('/api/admin/users/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, password: resetPassValue }),
      });
      if (res.ok) {
        setResetUserId(null);
        setResetPassValue('');
        setFeedback({ type: 'ok', msg: 'Password reset successfully.' });
      } else {
        const data = await res.json().catch(() => ({}));
        setFeedback({ type: 'err', msg: data.error || 'Failed to reset password.' });
      }
    } catch (err) {
      setFeedback({ type: 'err', msg: 'Network error resetting password.' });
      logClient.error('admin_password_reset_failed', { id, error: err instanceof Error ? err.message : String(err) });
    } finally {
      setSubmittingId(null);
    }
  };

  const handleDelete = async (u: User) => {
    setFeedback(null);
    setSubmittingId(u.id);
    try {
      const res = await fetch(`/api/admin/users?id=${encodeURIComponent(u.id)}`, { method: 'DELETE' });
      if (res.ok) {
        setConfirmDeleteId(null);
        setFeedback({ type: 'ok', msg: `Removed ${u.email}.` });
        await fetchUsers();
      } else {
        const data = await res.json().catch(() => ({}));
        setFeedback({ type: 'err', msg: data.error || 'Failed to remove staff member.' });
      }
    } catch (err) {
      setFeedback({ type: 'err', msg: 'Network error removing staff member.' });
      logClient.error('admin_user_delete_failed', { id: u.id, error: err instanceof Error ? err.message : String(err) });
    } finally {
      setSubmittingId(null);
    }
  };

  if (loading) return <div className="p-20 text-center text-slate-600 dark:text-slate-300 font-bold">Loading Users...</div>;

  return (
    <div className="min-h-screen bg-[#f8fafc] dark:bg-slate-950 py-10 px-4">
      <div className="p-4 md:p-8 max-w-4xl mx-auto">
        <h1 className="text-4xl font-black uppercase mb-8 italic text-slate-900 dark:text-slate-100">Manage Staff</h1>

        {feedback && (
          <div className={`mb-6 p-4 rounded-2xl border text-xs font-black uppercase tracking-wider ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
              : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-800 text-red-700 dark:text-red-300'
          }`}>
            {feedback.msg}
          </div>
        )}

        {isAdmin ? (
        <form onSubmit={handleCreate} className="bg-white dark:bg-slate-900 p-8 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm mb-12">
          <h2 className="text-sm font-black uppercase tracking-widest text-slate-400 mb-6">Create New Staff Account</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <input type="email" aria-label="Email Address" placeholder="Email Address" value={email} onChange={e => setEmail(e.target.value)} className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 p-4 rounded-2xl font-bold outline-none focus:ring-2 focus:ring-blue-500" required />
            <input type="password" aria-label="Initial Password" minLength={8} maxLength={128} placeholder="Initial Password (min 8 chars)" value={password} onChange={e => setPassword(e.target.value)} className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 p-4 rounded-2xl font-bold outline-none focus:ring-2 focus:ring-blue-500" required />
            <select aria-label="Role" value={role} onChange={e => setRole(e.target.value)} className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 p-4 rounded-2xl font-bold outline-none">
              <option value="USER">Standard User</option>
              <option value="MANAGER">Manager</option>
              <option value="ADMIN">Administrator</option>
            </select>
          </div>
          <button type="submit" disabled={submittingId === 'create'} className="mt-6 w-full py-4 bg-slate-900 dark:bg-blue-600 text-white rounded-2xl font-black uppercase tracking-widest hover:bg-blue-600 dark:hover:bg-blue-500 disabled:opacity-50 transition-all">
            {submittingId === 'create' ? 'Creating Account...' : 'Create Account'}
          </button>
        </form>
        ) : (
          <div className="mb-8 p-4 rounded-2xl bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-bold text-slate-600 dark:text-slate-300">
            Read-only view: only Administrators can create, edit, reset passwords for, or remove staff accounts.
          </div>
        )}

        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
          <table className="w-full text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-100 dark:border-slate-800">
              <tr>
                <th className="p-6 text-[10px] font-black uppercase text-slate-400 tracking-widest">User</th>
                <th className="p-6 text-[10px] font-black uppercase text-slate-400 tracking-widest">Role</th>
                <th className="p-6 text-[10px] font-black uppercase text-slate-400 tracking-widest">Actions</th>
              </tr>
            </thead>
            <tbody>
              {users.map(u => {
                const isEditingEmail = editingUserId === u.id;
                const isResetting = resetUserId === u.id;
                const isConfirmingDelete = confirmDeleteId === u.id;
                const isBusy = submittingId === u.id;

                return (
                <tr key={u.id} className="border-b border-slate-50 dark:border-slate-800">
                  <td className="p-6 font-bold text-slate-700 dark:text-slate-200">
                    {isEditingEmail ? (
                      <div className="flex items-center gap-2">
                        <input
                          type="email"
                          value={editEmailValue}
                          onChange={(e) => setEditEmailValue(e.target.value)}
                          className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-1.5 text-sm font-bold text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500"
                        />
                        <button type="button" disabled={isBusy} onClick={() => handleSaveEmail(u)} className="px-3 py-1.5 bg-blue-600 text-white rounded-lg text-[10px] font-black uppercase">Save</button>
                        <button type="button" onClick={() => setEditingUserId(null)} className="px-2 py-1.5 text-slate-400 text-[10px] font-black uppercase">Cancel</button>
                      </div>
                    ) : (
                      u.email
                    )}
                    {isResetting && (
                      <div className="mt-2 flex items-center gap-2">
                        <input
                          type="password"
                          minLength={8}
                          maxLength={128}
                          placeholder="New password (min 8 chars)"
                          value={resetPassValue}
                          onChange={(e) => setResetPassValue(e.target.value)}
                          className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-1.5 text-xs font-bold text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500"
                        />
                        <button type="button" disabled={isBusy || resetPassValue.length < 8} onClick={() => handleResetPassword(u.id)} className="px-3 py-1.5 bg-blue-600 text-white rounded-lg text-[10px] font-black uppercase disabled:opacity-50">Set</button>
                        <button type="button" onClick={() => { setResetUserId(null); setResetPassValue(''); }} className="px-2 py-1.5 text-slate-400 text-[10px] font-black uppercase">Cancel</button>
                      </div>
                    )}
                  </td>
                  <td className="p-6">
                    <span className={`px-3 py-1 rounded-lg text-[9px] font-black uppercase tracking-widest ${
                      u.role === 'ADMIN'
                        ? 'bg-purple-100 dark:bg-purple-950/50 text-purple-600 dark:text-purple-300'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-300'
                    }`}>
                      {u.role}
                    </span>
                  </td>
                  <td className="p-6">
                    {isAdmin ? (
                    <div className="flex flex-wrap gap-3 items-center">
                      <button
                        type="button"
                        onClick={() => { setEditingUserId(u.id); setEditEmailValue(u.email); setResetUserId(null); setConfirmDeleteId(null); }}
                        className="text-[10px] font-black uppercase tracking-widest text-blue-600 dark:text-blue-400 hover:underline"
                      >
                        Edit Email
                      </button>
                      <button
                        type="button"
                        onClick={() => { setResetUserId(u.id); setResetPassValue(''); setEditingUserId(null); setConfirmDeleteId(null); }}
                        className="text-[10px] font-black uppercase tracking-widest text-blue-600 dark:text-blue-400 hover:underline"
                      >
                        Reset Password
                      </button>
                      {u.email.toLowerCase() !== currentUserEmail.toLowerCase() && (
                        isConfirmingDelete ? (
                          <span className="flex items-center gap-2">
                            <button type="button" disabled={isBusy} onClick={() => handleDelete(u)} className="px-2.5 py-1 bg-red-600 text-white rounded-lg text-[10px] font-black uppercase tracking-widest">Confirm</button>
                            <button type="button" onClick={() => setConfirmDeleteId(null)} className="text-[10px] font-black uppercase text-slate-400">Cancel</button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => { setConfirmDeleteId(u.id); setEditingUserId(null); setResetUserId(null); }}
                            className="text-[10px] font-black uppercase tracking-widest text-red-500 hover:text-red-600 transition-colors"
                          >
                            Remove
                          </button>
                        )
                      )}
                    </div>
                    ) : (
                      <span className="text-[10px] font-bold uppercase text-slate-400">Admin only</span>
                    )}
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

