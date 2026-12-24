import React, { useEffect, useRef, useState } from 'react';
import { X, RefreshCw, ShieldCheck } from 'lucide-react';
import { generateQRDataURL } from '../utils/qr';

interface Props {
  onClose: () => void;
  companyName?: string;
}

/**
 * Duvar ekranı / tablet için tam ekran canlı QR.
 * Kod her 30 saniyede bir sunucuda üretilir; basılı veya fotoğrafı çekilmiş QR geçersiz olur.
 */
export const RotatingWallQRDisplay: React.FC<Props> = ({ onClose, companyName }) => {
  const [qrUrl, setQrUrl] = useState('');
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [rotating, setRotating] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const expiresAtRef = useRef(0);
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch('/api/company/wall-qr/live', { cache: 'no-store' });
        const json = await res.json();
        if (!res.ok || !json?.success) throw new Error(json?.message || 'QR alınamadı');
        if (cancelled) return;
        setRotating(Boolean(json.rotating));
        setError(null);
        setQrUrl(await generateQRDataURL(json.payload, { width: 720, margin: 1 }));
        expiresAtRef.current = json.expiresAt ? Date.parse(json.expiresAt) : Date.now() + 60_000;
      } catch (err: any) {
        if (!cancelled) setError(err?.message || 'Sunucuya ulaşılamadı');
        expiresAtRef.current = Date.now() + 5_000;
      }
      if (cancelled) return;
      // refresh just after the current window ends
      const wait = Math.max(500, expiresAtRef.current - Date.now() + 300);
      timerRef.current = window.setTimeout(load, wait);
    };
    void load();
    const tick = window.setInterval(() => {
      setSecondsLeft(Math.max(0, Math.ceil((expiresAtRef.current - Date.now()) / 1000)));
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timerRef.current);
      window.clearInterval(tick);
    };
  }, []);

  return (
    <div className="fixed inset-0 z-[200] bg-white flex flex-col items-center justify-center p-6 select-none">
      <button
        onClick={onClose}
        className="absolute top-4 right-4 p-2 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-600"
        aria-label="Kapat"
      >
        <X className="w-6 h-6" />
      </button>
      <h1 className="text-2xl md:text-4xl font-bold text-slate-900 mb-2 text-center">{companyName || 'PDKS'}</h1>
      <p className="text-slate-600 mb-6 text-center">Giriş / çıkış için mobil portaldan bu kodu okutun</p>
      {error ? (
        <div className="text-red-600 font-semibold">{error}</div>
      ) : qrUrl ? (
        <img src={qrUrl} alt="Canlı duvar QR" className="w-[min(80vw,70vh)] h-[min(80vw,70vh)]" />
      ) : (
        <RefreshCw className="w-10 h-10 animate-spin text-slate-400" />
      )}
      {rotating ? (
        <div className="mt-6 flex items-center gap-2 text-emerald-700 font-semibold text-lg">
          <ShieldCheck className="w-6 h-6" /> Kod {secondsLeft} sn sonra yenilenecek
        </div>
      ) : (
        <div className="mt-6 text-amber-700 font-semibold text-center">
          Dönen QR kapalı: bu kod sabittir. QR ayarlarından "Dönen QR" seçeneğini açın.
        </div>
      )}
    </div>
  );
};
