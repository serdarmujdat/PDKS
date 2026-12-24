import React, { useState } from 'react';
import { KeyRound, LogOut } from 'lucide-react';
import { pdksStorage } from '../services/storage';

interface Props {
  userName?: string;
  onLogout: () => void;
}

const rules = (pw: string) => [
  { ok: pw.length >= 8, label: 'En az 8 karakter' },
  { ok: /[A-Za-zÇĞİÖŞÜçğıöşü]/.test(pw), label: 'En az bir harf' },
  { ok: /\d/.test(pw), label: 'En az bir rakam' },
];

/** Full-screen, non-dismissable: shown on first login and after a password reset. */
export const ForcePasswordChange: React.FC<Props> = ({ userName, onLogout }) => {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const checks = rules(next);
  const valid = checks.every((c) => c.ok) && next === repeat && current.length > 0;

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
    if (!res.success) setError(res.message);
  };

  const input = 'w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-hidden focus:ring-2 focus:ring-indigo-500';

  return (
    <div className="min-h-screen bg-slate-100 flex items-center justify-center p-4">
      <form onSubmit={submit} className="bg-white rounded-2xl shadow-sm border border-slate-200 w-full max-w-sm p-6 space-y-4" data-testid="force-password-change">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
            <KeyRound className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-base font-bold text-slate-900">Şifrenizi değiştirin</h1>
            <p className="text-xs text-slate-500">
              {userName ? `${userName}, g` : 'G'}üvenliğiniz için size verilen geçici şifreyi değiştirmeniz gerekiyor.
            </p>
          </div>
        </div>

        <label className="block space-y-1">
          <span className="text-xs font-semibold text-slate-700">Mevcut (geçici) şifre</span>
          <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} className={input} />
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-semibold text-slate-700">Yeni şifre</span>
          <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} className={input} />
        </label>
        <ul className="text-[11px] space-y-0.5">
          {checks.map((c) => (
            <li key={c.label} className={c.ok ? 'text-emerald-700' : 'text-slate-400'}>
              {c.ok ? '✓' : '•'} {c.label}
            </li>
          ))}
        </ul>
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
          {busy ? 'Kaydediliyor…' : 'Şifreyi Değiştir ve Devam Et'}
        </button>
        <button type="button" onClick={onLogout} className="w-full inline-flex items-center justify-center gap-1.5 text-xs text-slate-500 hover:text-slate-700">
          <LogOut className="w-3.5 h-3.5" /> Çıkış yap
        </button>
      </form>
    </div>
  );
};
