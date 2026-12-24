import React, { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import kvkkText from '../../docs/KVKK-aydinlatma-metni.md?raw';

// The admin-only preface ("Kullanmadan önce" note) is not shown to staff.
const staffText = kvkkText
  .split('\n')
  .filter((l) => !l.startsWith('> **Kullanmadan önce'))
  .join('\n');

function renderMarkdownLite(md: string) {
  return md.split('\n').map((line, i) => {
    const t = line.replace(/\*\*/g, '').replace(/`/g, '');
    if (line.startsWith('# ')) return <h2 key={i} className="text-sm font-bold text-slate-900 mt-1 mb-2">{t.slice(2)}</h2>;
    if (line.startsWith('## ')) return <h3 key={i} className="text-xs font-bold text-slate-900 mt-3 mb-1">{t.slice(3)}</h3>;
    if (/^\|[-| ]+\|$/.test(line)) return null;
    if (line.startsWith('|')) {
      const cells = t.split('|').slice(1, -1).map((c) => c.trim());
      return (
        <div key={i} className="text-[11px] text-slate-700 border-b border-slate-100 py-1">
          <strong>{cells[0]}</strong>{cells.length > 1 ? ': ' + cells.slice(1).join(' · ') : ''}
        </div>
      );
    }
    if (line.startsWith('- ')) return <div key={i} className="text-[11px] text-slate-700 pl-3">• {t.slice(2)}</div>;
    if (line.trim() === '' || line.trim() === '---') return <div key={i} className="h-1.5" />;
    return <p key={i} className="text-[11px] text-slate-700">{t}</p>;
  });
}

/** Shows the KVKK notice once per account (per notice version) and records the acknowledgement on the server. */
export const KvkkNoticeGate: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fetch('/api/kvkk/status', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (alive && j && j.success && !j.acknowledged) setOpen(true);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  if (!open) return null;

  const acknowledge = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch('/api/kvkk/ack', { method: 'POST' });
      if (!r.ok) throw new Error();
      setOpen(false);
    } catch {
      setError('Onay kaydedilemedi, lütfen tekrar deneyin.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] bg-slate-900/70 flex items-end sm:items-center justify-center p-3">
      <div className="bg-white rounded-2xl w-full max-w-lg max-h-[90vh] flex flex-col" role="dialog" aria-label="KVKK Aydınlatma Metni">
        <div className="flex items-center gap-2 p-4 border-b border-slate-200">
          <ShieldCheck className="w-5 h-5 text-indigo-600" />
          <div className="font-bold text-sm text-slate-900">Kişisel Verileriniz Hakkında</div>
        </div>
        <div className="overflow-y-auto p-4 space-y-0.5" data-testid="kvkk-text">{renderMarkdownLite(staffText)}</div>
        <div className="p-4 border-t border-slate-200 space-y-2">
          {error && <div role="alert" className="text-xs text-rose-700">{error}</div>}
          <button
            type="button"
            disabled={busy}
            onClick={acknowledge}
            className="w-full py-3 rounded-xl bg-indigo-600 text-white text-sm font-bold disabled:opacity-60"
          >
            Okudum, bilgilendirildim
          </button>
          <p className="text-[10px] text-slate-400 text-center">Bu onay yalnızca metnin size tebliğ edildiğini belgeler; açık rıza anlamına gelmez.</p>
        </div>
      </div>
    </div>
  );
};
