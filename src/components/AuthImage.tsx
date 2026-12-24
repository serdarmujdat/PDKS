import React, { useEffect, useState } from 'react';

/**
 * Yetki gerektiren görseller için <img>: dosyayı oturum token'ı ile (fetch) indirir.
 * Düz <img src> isteği oturum başlığı taşımadığı için korumalı uç noktalarda kullanılamaz.
 */
export const AuthImage: React.FC<{ src: string; alt: string; className?: string }> = ({ src, alt, className }) => {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let objectUrl: string | null = null;
    let cancelled = false;
    setFailed(false);
    fetch(src, { cache: 'no-store' })
      .then((res) => (res.ok ? res.blob() : Promise.reject(new Error(String(res.status)))))
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [src]);
  if (failed) return <span className="text-[10px] text-slate-400">Görüntülenemiyor</span>;
  if (!url) return <span className={`${className || ''} bg-slate-200 animate-pulse inline-block`} />;
  return <img src={url} alt={alt} className={className} />;
};
