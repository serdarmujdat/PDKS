import React, { useCallback, useEffect, useState } from 'react';
import { csvCell } from '../utils/csvSafe';
import { ShieldCheck, Download, Clock } from 'lucide-react';

interface AckRow {
  accountId: string;
  username: string;
  name: string;
  title?: string;
  department?: string | null;
  role: string;
  acknowledgedAt: string | null;
  ip: string | null;
}

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString('tr-TR') : '—');

/** KVKK: personel aydınlatma onayları + giriş/çıkış kaydı saklama süresi (yöneticiler). */
export const KvkkCompliancePanel: React.FC = () => {
  const [rows, setRows] = useState<AckRow[] | null>(null);
  const [version, setVersion] = useState('');
  const [filter, setFilter] = useState<'all' | 'pending' | 'done'>('all');
  const [error, setError] = useState<string | null>(null);

  const [retentionDays, setRetentionDays] = useState<number>(0);
  const [retentionInput, setRetentionInput] = useState('0');
  const [minDays, setMinDays] = useState(365);
  const [selfieDays, setSelfieDays] = useState(90);
  const [lastPurge, setLastPurge] = useState<any>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const [a, r] = await Promise.all([
        fetch('/api/kvkk/acks', { cache: 'no-store' }),
        fetch('/api/kvkk/retention', { cache: 'no-store' }),
      ]);
      if (!a.ok) throw new Error('KVKK onay listesi alınamadı (yetki gerekli).');
      const aj = await a.json();
      setRows(aj.accounts || []);
      setVersion(aj.version || '');
      if (r.ok) {
        const rj = await r.json();
        setRetentionDays(rj.recordRetentionDays || 0);
        setRetentionInput(String(rj.recordRetentionDays || 0));
        setMinDays(rj.minRecordRetentionDays || 365);
        setSelfieDays(rj.selfieRetentionDays || 90);
        setLastPurge(rj.lastPurge || null);
      }
    } catch (e: any) {
      setError(e?.message || 'Yüklenemedi.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const saveRetention = async () => {
    const days = Math.floor(Number(retentionInput));
    if (days > 0 && !window.confirm(`${days} günden eski TÜM giriş/çıkış kayıtları kalıcı olarak silinecek. Devam edilsin mi?`)) return;
    setSaving(true);
    setNotice(null);
    try {
      const res = await fetch('/api/kvkk/retention', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recordRetentionDays: days }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) throw new Error(j.message || 'Kaydedilemedi.');
      setRetentionDays(j.recordRetentionDays);
      setNotice({
        ok: true,
        text:
          j.recordRetentionDays === 0
            ? 'Otomatik silme kapalı: kayıtlar süresiz saklanacak.'
            : `Kaydedildi. ${j.purged?.deletedRecords || 0} eski kayıt silindi.`,
      });
      void load();
    } catch (e: any) {
      setNotice({ ok: false, text: e?.message || 'Kaydedilemedi.' });
    } finally {
      setSaving(false);
    }
  };

  const exportCsv = () => {
    if (!rows) return;
    const esc = (v: any) => csvCell(v);
    const lines = [
      ['Ad Soyad', 'Kullanıcı Adı', 'Unvan', 'Departman', 'Durum', 'Onay Zamanı', 'IP', 'Metin Sürümü'].map(esc).join(';'),
      ...rows.map((r) =>
        [r.name, r.username, r.title, r.department, r.acknowledgedAt ? 'Onayladı' : 'Bekliyor', fmt(r.acknowledgedAt), r.ip, version]
          .map(esc)
          .join(';')
      ),
    ];
    const blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kvkk-onaylari-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (error) {
    return <div className="bg-white border border-slate-200 rounded-2xl p-4 text-xs text-slate-500">{error}</div>;
  }
  if (!rows) return null;

  const done = rows.filter((r) => r.acknowledgedAt).length;
  const visible = rows.filter((r) => (filter === 'all' ? true : filter === 'done' ? !!r.acknowledgedAt : !r.acknowledgedAt));

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xs p-4 sm:p-5 space-y-4" data-testid="kvkk-panel">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-600 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100">KVKK Uyum</h2>
            <p className="text-xs text-slate-500">
              Aydınlatma metni ({version}) onayı: <strong>{done}</strong> / {rows.length} personel
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={filter}
            onChange={(e) => setFilter(e.target.value as any)}
            className="text-xs border border-slate-200 rounded-lg px-2 py-1.5 bg-white"
            aria-label="Onay filtresi"
          >
            <option value="all">Tümü</option>
            <option value="pending">Onay bekleyenler</option>
            <option value="done">Onaylayanlar</option>
          </select>
          <button
            type="button"
            onClick={exportCsv}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border border-slate-200 rounded-lg hover:bg-slate-50"
          >
            <Download className="w-3.5 h-3.5" /> CSV
          </button>
        </div>
      </div>

      <div className="max-h-72 overflow-y-auto border border-slate-100 rounded-xl">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-500 sticky top-0">
            <tr>
              <th className="text-left px-3 py-2 font-semibold">Personel</th>
              <th className="text-left px-3 py-2 font-semibold">Durum</th>
              <th className="text-left px-3 py-2 font-semibold hidden sm:table-cell">Onay zamanı</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <tr key={r.accountId} className="border-t border-slate-100">
                <td className="px-3 py-2">
                  <div className="font-medium text-slate-800">{r.name}</div>
                  <div className="text-[10px] text-slate-400">@{r.username}{r.title ? ` · ${r.title}` : ''}</div>
                </td>
                <td className="px-3 py-2">
                  {r.acknowledgedAt ? (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-semibold text-[10px]">Onayladı</span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 font-semibold text-[10px]">Bekliyor</span>
                  )}
                  <div className="sm:hidden text-[10px] text-slate-400 mt-0.5">{fmt(r.acknowledgedAt)}</div>
                </td>
                <td className="px-3 py-2 text-slate-600 hidden sm:table-cell">{fmt(r.acknowledgedAt)}</td>
              </tr>
            ))}
            {visible.length === 0 && (
              <tr>
                <td colSpan={3} className="px-3 py-6 text-center text-slate-400">Kayıt yok</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-slate-500">
        Onay bekleyen personel, mobil uygulamayı bir sonraki açışında metni görür.
      </p>

      <div className="pt-3 border-t border-slate-100 space-y-2">
        <div className="flex items-center gap-1.5">
          <Clock className="w-4 h-4 text-slate-600" />
          <span className="text-xs font-bold text-slate-900">Saklama Süreleri</span>
        </div>
        <ul className="text-[11px] text-slate-600 space-y-0.5">
          <li>• Selfie fotoğrafları: <strong>{selfieDays} gün</strong> sonra otomatik silinir.</li>
          <li>
            • Giriş/çıkış kayıtları:{' '}
            <strong>{retentionDays ? `${retentionDays} gün (≈ ${(retentionDays / 365).toFixed(1)} yıl)` : 'süresiz (otomatik silme kapalı)'}</strong>
          </li>
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-[11px] text-slate-600" htmlFor="record-retention">Kayıt saklama süresi (gün, 0 = kapalı):</label>
          <input
            id="record-retention"
            type="number"
            min={0}
            step={1}
            value={retentionInput}
            onChange={(e) => setRetentionInput(e.target.value)}
            className="w-24 text-xs border border-slate-200 rounded-lg px-2 py-1.5"
          />
          <button
            type="button"
            onClick={() => setRetentionInput('3650')}
            className="text-[11px] px-2 py-1 border border-slate-200 rounded-lg hover:bg-slate-50"
          >
            10 yıl
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={saveRetention}
            className="px-3 py-1.5 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg disabled:opacity-60"
          >
            Kaydet
          </button>
        </div>
        <p className="text-[11px] text-slate-500">
          En az {minDays} gün girilebilir. İş mevzuatı çalışma süresi kayıtlarının uzun süre saklanmasını gerektirebilir; süreyi
          belirlemeden önce hukuk/İK birimine danışın. Silinen kayıtlar geri alınamaz.
          {lastPurge && ` Son otomatik silme: ${fmt(lastPurge.at)} (${lastPurge.deletedRecords} kayıt).`}
        </p>
        {notice && (
          <div role={notice.ok ? 'status' : 'alert'} className={`text-xs ${notice.ok ? 'text-emerald-700' : 'text-rose-700'}`}>
            {notice.text}
          </div>
        )}
      </div>
    </div>
  );
};
