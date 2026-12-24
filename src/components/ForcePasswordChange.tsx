import React, { useState } from 'react';
import { KeyRound, LogOut, X } from 'lucide-react';
import { pdksStorage } from '../services/storage';
import { passwordRules } from '../utils/passwordPolicy';
import { PasswordRuleList } from './PasswordRuleList';

interface FormProps {
  username?: string;
  title: string;
  description: string;
  submitLabel: string;
  onDone?: () => void;
  footer?: React.ReactNode;
  onClose?: () => void;
}

/** Own-password change form with live rule checks (shared by the forced screen and the account menu). */
export const PasswordChangeForm: React.FC<FormProps> = ({ username, title, description, submitLabel, onDone, footer, onClose }) => {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const valid = passwordRules(next, { username, previous: current }).every((r) => r.ok) && next === repeat && current.length > 0;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (next !== repeat) {
      setError('Yeni şifreler eşleşmiyor.');
      return;
    }
    setBusy(true);
    setError(null);
    const res = await pdksStorage.changeOwnPassword(current, next);
    setBusy(false);
    if (!res.success) {
      setError(res.message);
      return;
    }
    setDone(true);
    onDone?.();
  };

  const input = 'w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm bg-white text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-indigo-500';

  return (
    <form onSubmit={submit} className="bg-white rounded-2xl shadow-sm border border-slate-200 w-full max-w-sm p-6 space-y-4" data-testid="password-change-form">
      <div className="flex items-start gap-3">
        <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
          <KeyRound className="w-5 h-5" />
        </div>
        <div className="flex-1">
          <h1 className="text-base font-bold text-slate-900">{title}</h1>
          <p className="text-xs text-slate-500">{description}</p>
        </div>
        {onClose && (
          <button type="button" onClick={onClose} className="p-1 text-slate-400 hover:text-slate-600" aria-label="Kapat">
            <X className="w-5 h-5" />
          </button>
        )}
      </div>

      {done ? (
        <div role="status" className="text-sm text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-3">
          Şifreniz değiştirildi.
        </div>
      ) : (
        <>
          <label className="block space-y-1">
            <span className="text-xs font-semibold text-slate-700">Mevcut şifre</span>
            <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} className={input} />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-semibold text-slate-700">Yeni şifre</span>
            <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} className={input} />
          </label>
          <PasswordRuleList password={next} username={username} previous={current} />
          <label className="block space-y-1">
            <span className="text-xs font-semibold text-slate-700">Yeni şifre (tekrar)</span>
            <input type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} className={input} />
          </label>
          {repeat && next !== repeat && <div className="text-[11px] text-rose-600">Şifreler eşleşmiyor.</div>}
          {error && (
            <div role="alert" className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
              {error}
            </div>
          )}
          <button type="submit" disabled={!valid || busy} className="w-full py-3 rounded-xl bg-indigo-600 text-white text-sm font-bold disabled:opacity-50">
            {busy ? 'Kaydediliyor…' : submitLabel}
          </button>
        </>
      )}
      {footer}
    </form>
  );
};

interface Props {
  userName?: string;
  username?: string;
  onLogout: () => void;
}

/** Full-screen, non-dismissable: shown on first login and after a password reset. */
export const ForcePasswordChange: React.FC<Props> = ({ userName, username, onLogout }) => (
  <div className="min-h-screen bg-slate-100 flex items-center justify-center p-4" data-testid="force-password-change">
    <PasswordChangeForm
      username={username}
      title="Şifrenizi değiştirin"
      description={`${userName ? `${userName}, g` : 'G'}üvenliğiniz için size verilen geçici şifreyi değiştirmeniz gerekiyor.`}
      submitLabel="Şifreyi Değiştir ve Devam Et"
      footer={
        <button type="button" onClick={onLogout} className="w-full inline-flex items-center justify-center gap-1.5 text-xs text-slate-500 hover:text-slate-700">
          <LogOut className="w-3.5 h-3.5" /> Çıkış yap
        </button>
      }
    />
  </div>
);

/** Account menu: voluntary password change in a modal. */
export const ChangePasswordModal: React.FC<{ username?: string; onClose: () => void }> = ({ username, onClose }) => (
  <div className="fixed inset-0 z-[70] bg-slate-900/60 flex items-center justify-center p-4" onClick={onClose}>
    <div onClick={(e) => e.stopPropagation()} className="w-full max-w-sm">
      <PasswordChangeForm
        username={username}
        title="Şifremi Değiştir"
        description="Yeni şifreniz aşağıdaki kurallara uymalıdır."
        submitLabel="Şifreyi Değiştir"
        onClose={onClose}
        onDone={() => setTimeout(onClose, 1500)}
      />
    </div>
  </div>
);
