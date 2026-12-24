import React, { useEffect, useRef, useState } from 'react';
import { Camera, RotateCcw, Check, X } from 'lucide-react';

interface Props {
  onConfirm: (dataUrl: string) => void;
  onCancel: () => void;
}

const MAX_BYTES = 380 * 1024;

/**
 * Ön kameradan ANLIK selfie çeker (galeriden dosya seçimi yok).
 * Görüntü küçültülüp JPEG olarak sıkıştırılır (sunucu sınırı ~400 KB).
 */
export const SelfieCapture: React.FC<Props> = ({ onConfirm, onCancel }) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 640 } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }
      } catch {
        setError('Ön kameraya erişilemedi. Tarayıcı ayarlarından kamera izni verin.');
      }
    })();
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const capture = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const size = Math.min(video.videoWidth, video.videoHeight);
    const target = 480;
    const canvas = document.createElement('canvas');
    canvas.width = target;
    canvas.height = target;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    // center square crop, mirrored like the preview
    ctx.translate(target, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(
      video,
      (video.videoWidth - size) / 2,
      (video.videoHeight - size) / 2,
      size,
      size,
      0,
      0,
      target,
      target
    );
    let quality = 0.8;
    let dataUrl = canvas.toDataURL('image/jpeg', quality);
    while (dataUrl.length * 0.75 > MAX_BYTES && quality > 0.3) {
      quality -= 0.1;
      dataUrl = canvas.toDataURL('image/jpeg', quality);
    }
    setPhoto(dataUrl);
  };

  return (
    <div className="fixed inset-0 z-[150] bg-slate-950/90 flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-sm bg-white rounded-2xl overflow-hidden shadow-xl">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <span className="font-bold text-slate-900 text-sm">Selfie Doğrulaması</span>
          <button onClick={onCancel} className="p-1 text-slate-500 hover:text-slate-800" aria-label="İptal">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="aspect-square bg-black relative">
          {error ? (
            <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-red-200">
              {error}
            </div>
          ) : photo ? (
            <img src={photo} alt="Çekilen selfie" className="w-full h-full object-cover" />
          ) : (
            <video
              ref={videoRef}
              playsInline
              muted
              className="w-full h-full object-cover"
              style={{ transform: 'scaleX(-1)' }}
            />
          )}
        </div>
        <p className="px-4 pt-3 text-[11px] text-slate-500">
          Yüzünüz ortada ve net görünsün. Fotoğraf yalnızca bu giriş/çıkış kaydına eklenir ve yetkili yöneticiler
          tarafından görülebilir.
        </p>
        <div className="p-4 flex gap-2">
          {photo ? (
            <>
              <button
                onClick={() => setPhoto(null)}
                className="flex-1 py-2.5 rounded-xl border border-slate-300 text-slate-700 text-sm font-semibold flex items-center justify-center gap-1.5"
              >
                <RotateCcw className="w-4 h-4" /> Tekrar Çek
              </button>
              <button
                onClick={() => onConfirm(photo)}
                className="flex-1 py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-semibold flex items-center justify-center gap-1.5"
              >
                <Check className="w-4 h-4" /> Gönder
              </button>
            </>
          ) : (
            <button
              onClick={capture}
              disabled={Boolean(error)}
              className="flex-1 py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              <Camera className="w-4 h-4" /> Fotoğraf Çek
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
