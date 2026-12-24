/**
 * Dönen (dinamik) duvar QR'ı — HMAC-SHA256 tabanlı TOTP.
 * Yalnızca sunucuda çalışır (gizli anahtar istemciye hiç gönderilmez).
 * QR içeriği: PDKS:WALL:<token>:T:<pencere>:<kod>
 */
import crypto from 'node:crypto';

export const ROTATING_QR_STEP_SECONDS = 30;
/** Kabul edilen geçmiş pencere sayısı (ekran yenileme + okutma gecikmesi için). */
export const ROTATING_QR_ALLOWED_PAST_WINDOWS = 1;

export function currentWindow(nowMs: number = Date.now()): number {
  return Math.floor(nowMs / 1000 / ROTATING_QR_STEP_SECONDS);
}

export function computeRotatingCode(secret: string, window: number): string {
  return crypto.createHmac('sha256', secret).update(`pdks-wall:${window}`).digest('base64url').slice(0, 16);
}

export function buildRotatingPayload(token: string, secret: string, nowMs: number = Date.now()) {
  const w = currentWindow(nowMs);
  const expiresAtMs = (w + 1) * ROTATING_QR_STEP_SECONDS * 1000;
  return {
    payload: `PDKS:WALL:${token}:T:${w}:${computeRotatingCode(secret, w)}`,
    window: w,
    expiresAt: new Date(expiresAtMs).toISOString(),
    expiresInMs: expiresAtMs - nowMs,
  };
}

export function parseRotatingPart(raw: string): { base: string; window?: number; code?: string } {
  const m = String(raw || '').trim().match(/^(.*?):T:(\d+):([A-Za-z0-9_-]+)$/);
  if (!m) return { base: String(raw || '').trim() };
  return { base: m[1], window: Number(m[2]), code: m[3] };
}

export type RotatingCheck = 'OK' | 'MISSING' | 'EXPIRED' | 'INVALID';

export function verifyRotatingCode(
  secret: string,
  window: number | undefined,
  code: string | undefined,
  nowMs: number = Date.now()
): RotatingCheck {
  if (window === undefined || !code) return 'MISSING';
  const cur = currentWindow(nowMs);
  if (window > cur || window < cur - ROTATING_QR_ALLOWED_PAST_WINDOWS) {
    // still distinguish forged from expired
    const a = Buffer.from(code);
    const b = Buffer.from(computeRotatingCode(secret, window));
    return a.length === b.length && crypto.timingSafeEqual(a, b) ? 'EXPIRED' : 'INVALID';
  }
  const a = Buffer.from(code);
  const b = Buffer.from(computeRotatingCode(secret, window));
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? 'OK' : 'INVALID';
}
