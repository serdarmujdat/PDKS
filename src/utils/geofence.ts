/**
 * Sunucu tarafı (otoriter) işyeri konum doğrulaması.
 *
 * İstemci tarafındaki kontroller yalnızca kullanıcıya hızlı geri bildirim içindir;
 * gerçek karar her zaman sunucuda bu modül ile verilir.
 */

export interface GeofenceConfig {
  enableGeofence?: boolean;
  latitude?: number;
  longitude?: number;
  radiusMeters?: number;
}

export interface ClientLocation {
  latitude?: unknown;
  longitude?: unknown;
  accuracy?: unknown;
  /** Konumun cihazda alındığı an (ms, epoch). GeolocationPosition.timestamp */
  timestamp?: unknown;
}

export type GeofenceRejectReason =
  | 'GEOFENCE_NOT_CONFIGURED'
  | 'LOCATION_MISSING'
  | 'LOCATION_INVALID'
  | 'LOCATION_STALE'
  | 'LOCATION_FROM_FUTURE'
  | 'ACCURACY_TOO_LOW'
  | 'OUTSIDE_RADIUS';

export interface GeofenceResult {
  ok: boolean;
  reason?: GeofenceRejectReason;
  message: string;
  distanceMeters?: number;
  accuracyMeters?: number;
  radiusMeters?: number;
  location?: { latitude: number; longitude: number; accuracy: number; timestamp: number };
}

/** Konum en fazla bu kadar eski olabilir (ms). */
export const MAX_LOCATION_AGE_MS = 2 * 60 * 1000;
/** Cihaz saati ile sunucu saati arasındaki izin verilen ileri sapma (ms). */
export const MAX_FUTURE_SKEW_MS = 30 * 1000;
export const MIN_RADIUS_METERS = 10;
export const MAX_RADIUS_METERS = 5000;

export function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function isValidLat(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= -90 && v <= 90;
}
function isValidLon(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= -180 && v <= 180;
}

/** Yapılandırma geçerli bir işyeri konumu içeriyor mu? (0,0 veya boş değerler geçersizdir — sessiz varsayılan yok.) */
export function isGeofenceConfigured(cfg: GeofenceConfig | null | undefined): boolean {
  if (!cfg) return false;
  if (!isValidLat(cfg.latitude) || !isValidLon(cfg.longitude)) return false;
  if (Math.abs(cfg.latitude) < 0.0001 && Math.abs(cfg.longitude) < 0.0001) return false;
  const r = Number(cfg.radiusMeters);
  return Number.isFinite(r) && r >= MIN_RADIUS_METERS && r <= MAX_RADIUS_METERS;
}

/**
 * Konumu doğrular. Kurallar:
 *  - Geofence kapalı ise (yalnızca açıkça enableGeofence === false) geçer.
 *  - İşyeri konumu yapılandırılmamışsa reddeder (güvenli tarafta kalır).
 *  - Koordinat yoksa / geçersizse reddeder.
 *  - Zaman damgası yoksa, MAX_LOCATION_AGE_MS'den eskiyse veya gelecekteyse reddeder.
 *  - accuracy yoksa veya yarıçaptan büyükse reddeder.
 *  - Mesafe + accuracy > yarıçap ise reddeder (konum belirsizlik dairesinin tamamı alan içinde olmalı).
 */
export function verifyGeofence(
  cfg: GeofenceConfig | null | undefined,
  loc: ClientLocation | null | undefined,
  nowMs: number = Date.now()
): GeofenceResult {
  if (cfg && cfg.enableGeofence === false) {
    return { ok: true, message: 'Konum doğrulaması yönetici tarafından kapatılmış.' };
  }
  if (!isGeofenceConfigured(cfg)) {
    return {
      ok: false,
      reason: 'GEOFENCE_NOT_CONFIGURED',
      message: 'İşyeri konumu yapılandırılmamış. İK yöneticisi şirket konumunu ve yarıçapı tanımlamalıdır.',
    };
  }
  const radius = Number(cfg!.radiusMeters);
  if (!loc || loc.latitude === undefined || loc.longitude === undefined || loc.latitude === null || loc.longitude === null) {
    return {
      ok: false,
      reason: 'LOCATION_MISSING',
      radiusMeters: radius,
      message: 'Konum bilgisi gönderilmedi. Giriş/çıkış için GPS konum izni zorunludur.',
    };
  }
  if (!isValidLat(loc.latitude) || !isValidLon(loc.longitude)) {
    return { ok: false, reason: 'LOCATION_INVALID', radiusMeters: radius, message: 'Geçersiz konum koordinatı.' };
  }
  const ts = Number(loc.timestamp);
  if (!Number.isFinite(ts) || ts <= 0) {
    return { ok: false, reason: 'LOCATION_STALE', radiusMeters: radius, message: 'Konum zaman damgası eksik. Lütfen konumu yenileyin.' };
  }
  if (ts - nowMs > MAX_FUTURE_SKEW_MS) {
    return {
      ok: false,
      reason: 'LOCATION_FROM_FUTURE',
      radiusMeters: radius,
      message: 'Konum zaman damgası geçersiz (cihaz saati hatalı olabilir).',
    };
  }
  if (nowMs - ts > MAX_LOCATION_AGE_MS) {
    return {
      ok: false,
      reason: 'LOCATION_STALE',
      radiusMeters: radius,
      message: 'Konum bilgisi çok eski. Lütfen GPS konumunuzu yenileyip tekrar deneyin.',
    };
  }
  const acc = Number(loc.accuracy);
  if (!Number.isFinite(acc) || acc <= 0) {
    return { ok: false, reason: 'ACCURACY_TOO_LOW', radiusMeters: radius, message: 'GPS doğruluk bilgisi alınamadı.' };
  }
  const location = { latitude: loc.latitude, longitude: loc.longitude, accuracy: acc, timestamp: ts };
  if (acc > radius) {
    return {
      ok: false,
      reason: 'ACCURACY_TOO_LOW',
      accuracyMeters: Math.round(acc),
      radiusMeters: radius,
      location,
      message: `GPS doğruluğu yetersiz (±${Math.round(acc)} m, izin verilen en fazla ${radius} m). Açık alana çıkıp konumu yenileyin.`,
    };
  }
  const dist = haversineMeters(loc.latitude, loc.longitude, cfg!.latitude as number, cfg!.longitude as number);
  const distanceMeters = Math.round(dist);
  if (dist + acc > radius) {
    return {
      ok: false,
      reason: 'OUTSIDE_RADIUS',
      distanceMeters,
      accuracyMeters: Math.round(acc),
      radiusMeters: radius,
      location,
      message: `İşyeri sınırları dışındasınız: merkeze ${distanceMeters} m (±${Math.round(acc)} m), izin verilen yarıçap ${radius} m.`,
    };
  }
  return {
    ok: true,
    distanceMeters,
    accuracyMeters: Math.round(acc),
    radiusMeters: radius,
    location,
    message: 'Konum doğrulandı.',
  };
}
