/**
 * Uçtan uca güvenlik / konum testi.
 *
 *   npm run test:geofence
 *
 * Sunucuyu geçici bir veri klasörüyle (gerçek veritabanına dokunmadan) ayrı bir portta başlatır ve
 * gerçek HTTP istekleriyle şunları doğrular:
 *   - konum dışı / konumsuz / düşük doğruluklu / eski / gelecekteki konumla giriş REDDEDİLİR
 *   - QR içine gömülü sahte koordinatlar sunucuda dikkate ALINMAZ
 *   - yalnızca işyeri yarıçapı içindeki taze, doğru konum KABUL EDİLİR ve kayıt sunucuda oluşur
 *   - /api/db/sync ile sahte giriş kaydı / presence / rol yükseltme yapılamaz
 *   - kimlik doğrulamasız kritik uç noktalar 401 döner, şifreler istemciye gönderilmez
 */
import { spawn } from 'node:child_process';
import { validatePassword, generateTempPassword } from '../src/utils/passwordPolicy.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { haversineMeters, verifyGeofence } from '../src/utils/geofence.ts';

const PORT = 3999;
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN_PASS = 'test-admin-pass';
const STAFF_PASS = 'Guclu2026x';
const OFFICE = { latitude: 41.0451, longitude: 29.0072 };
const RADIUS = 150;

let passed = 0;
const results: string[] = [];
function ok(name: string) {
  passed++;
  results.push(`  ✔ ${name}`);
}

async function main() {
  // ---------- 1) Saf birim testleri (Haversine & kurallar) ----------
  const d = haversineMeters(41.0082, 28.9784, 41.0451, 29.0072);
  assert.ok(d > 4500 && d < 5000, `haversine ${d}`);
  ok(`Haversine mesafesi doğru (Sultanahmet→Beşiktaş ≈ ${Math.round(d)} m)`);
  const cfg = { enableGeofence: true, ...OFFICE, radiusMeters: RADIUS };
  const now = Date.now();
  assert.equal(verifyGeofence({ enableGeofence: true, radiusMeters: 100 } as any, { ...OFFICE, accuracy: 5, timestamp: now }).reason, 'GEOFENCE_NOT_CONFIGURED');
  assert.equal(verifyGeofence({ ...cfg, enableGeofence: undefined }, null).reason, 'LOCATION_MISSING');
  ok('enableGeofence tanımsızsa varsayılan AÇIK; işyeri konumu yoksa reddedilir (sessiz varsayılan yok)');

  for (let i = 0; i < 50; i++) assert.ok(validatePassword(generateTempPassword()).ok);
  assert.equal(validatePassword('Abcdefg1').ok, true);
  for (const bad of ['Abc1', 'abcdefgh', '12345678', '123456']) assert.equal(validatePassword(bad).ok, false, bad);
  assert.equal(validatePassword('ahmet2024', { username: 'ahmet2024' }).ok, false);
  ok('Şifre kuralları: en az 8 karakter, harf+rakam, kullanıcı adı/varsayılan değil; üretilen geçici şifreler kurallara uyuyor');

  // ---------- 2) Sunucuyu başlat ----------
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdks-test-'));
  const startServer = () => spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(PORT),
      PDKS_DATA_DIR: dataDir,
      ADMIN_DEFAULT_PASSWORD: ADMIN_PASS,
      SUPER_ADMIN_SESSION_SECRET: 'test-secret',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  let server = startServer();
  const attachLog = () => {
    server.stdout!.on('data', (b) => (serverLog += b));
    server.stderr!.on('data', (b) => (serverLog += b));
  };
  attachLog();
  const waitUp = async () => {
    for (let i = 0; i < 100; i++) {
      try {
        const r = await fetch(`${BASE}/api/health`);
        if (r.ok) break;
      } catch {
        /* not up yet */
      }
      await new Promise((r) => setTimeout(r, 200));
      if (i === 99) throw new Error('Sunucu başlamadı:\n' + serverLog);
    }
  };

  try {
    await waitUp();

    const call = async (method: string, url: string, body?: unknown, token?: string) => {
      const res = await fetch(`${BASE}${url}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'X-PDKS-Session-Token': token } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const json: any = await res.json().catch(() => ({}));
      return { status: res.status, json };
    };

    // ---------- 3) Kimlik doğrulamasız erişim ----------
    assert.equal((await call('POST', '/api/reset-to-demo', {})).status, 401);
    assert.equal((await call('POST', '/api/db/sync', { updates: { records: [] } })).status, 401);
    assert.equal((await call('POST', '/api/attendance/mobile-punch', { location: OFFICE })).status, 401);
    assert.equal((await call('POST', '/api/scan', { employeeId: 'EMP-1001' })).status, 401);
    assert.equal((await call('POST', '/api/company/wall-qr', { enableGeofence: false })).status, 401);
    ok('Kimliksiz istekler (reset, sync, punch, scan, geofence kapatma) 401 ile reddediliyor');

    const anonSnap = await call('GET', '/api/db/sync?version=0');
    assert.equal(anonSnap.json.data.accounts, undefined);
    assert.equal(anonSnap.json.data.records, undefined);
    ok('Anonim veri özeti yalnızca marka bilgisi içeriyor (hesap/şifre/kayıt yok)');

    // ---------- 4) Oturumlar ----------
    const adminLogin = await call('POST', '/api/auth/login', { username: 'admin', password: ADMIN_PASS });
    assert.equal(adminLogin.status, 200, JSON.stringify(adminLogin.json));
    const admin = adminLogin.json.token as string;
    // ---------- 4a) İlk girişte şifre değiştirme zorunluluğu ----------
    for (const u of ['personel1', 'personel3', 'birim.amiri']) {
      const first = await call('POST', '/api/auth/login', { username: u, password: '123456' });
      assert.equal(first.status, 200);
      assert.equal(first.json.mustChangePassword, true, `${u} demo şifreyle işaretlenmeli`);
      const t = first.json.token as string;
      const blocked = await call('POST', '/api/attendance/mobile-punch', { scanMode: 'normal', scannedToken: 'x' }, t);
      assert.equal(blocked.status, 403);
      assert.equal(blocked.json.reason, 'PASSWORD_CHANGE_REQUIRED');
      assert.equal((await call('GET', '/api/db/sync', undefined, t)).status, 200);
      assert.equal((await call('POST', '/api/auth/change-password', { currentPassword: 'yanlis', newPassword: STAFF_PASS }, t)).status, 400);
      assert.equal((await call('POST', '/api/auth/change-password', { currentPassword: '123456', newPassword: 'kisa1' }, t)).json.reason, 'WEAK_PASSWORD');
      assert.equal((await call('POST', '/api/auth/change-password', { currentPassword: '123456', newPassword: 'sadeceharf' }, t)).json.reason, 'WEAK_PASSWORD');
      const done = await call('POST', '/api/auth/change-password', { currentPassword: '123456', newPassword: STAFF_PASS }, t);
      assert.equal(done.status, 200, JSON.stringify(done.json));
      assert.notEqual((await call('POST', '/api/attendance/mobile-punch', { scanMode: 'normal', scannedToken: 'x' }, t)).json.reason, 'PASSWORD_CHANGE_REQUIRED');
      assert.equal((await call('POST', '/api/auth/login', { username: u, password: '123456' })).status, 401);
      const again = await call('POST', '/api/auth/login', { username: u, password: STAFF_PASS });
      assert.equal(again.json.mustChangePassword, false);
    }
    assert.equal(adminLogin.json.mustChangePassword, false, 'güçlü şifreli yönetici işaretlenmemeli');
    ok('Demo şifreli hesaplar ilk girişte şifre değiştirmeye zorlanıyor: değiştirene kadar işlem 403; zayıf şifre reddediliyor; değişince engel kalkıyor');

    const empLogin = await call('POST', '/api/auth/login', { username: 'personel1', password: STAFF_PASS });
    assert.equal(empLogin.status, 200);
    const emp = empLogin.json.token as string;
    const empId = empLogin.json.user.employeeId as string;

    const empSnap = await call('GET', '/api/db/sync?version=0', undefined, emp);
    assert.ok(empSnap.json.data.accounts.every((a: any) => a.password === undefined));
    assert.ok(empSnap.json.data.records.every((r: any) => r.employeeId === empId));
    ok('Personel oturumu: şifreler gönderilmiyor, yalnızca kendi kayıtları dönüyor (IDOR)');

    // Personel geofence'i kapatamaz
    assert.equal((await call('POST', '/api/company/wall-qr', { enableGeofence: false }, emp)).status, 403);
    const syncWall = await call('POST', '/api/db/sync', { updates: { companyWallQR: { enableGeofence: false } } }, emp);
    assert.ok(syncWall.json.ignored.includes('companyWallQR'));
    ok('Personel geofence ayarını ne uç noktadan ne de sync ile değiştirebiliyor');

    // Admin geofence'i konumsuz açamaz; sonra ofisi ayarlar
    const badCfg = await call('POST', '/api/company/wall-qr', { enableGeofence: true, latitude: 0, longitude: 0 }, admin);
    assert.equal(badCfg.status, 400);
    const setCfg = await call('POST', '/api/company/wall-qr', { enableGeofence: true, ...OFFICE, radiusMeters: RADIUS }, admin);
    assert.equal(setCfg.status, 200);
    const wallToken = setCfg.json.data.token as string;
    ok('Geofence açıkken geçersiz (0,0) konum kaydedilemiyor');

    // ---------- 5) Konum reddi senaryoları ----------
    const punch = (location: any, extra: Record<string, unknown> = {}) =>
      call('POST', '/api/attendance/mobile-punch', { wallToken, scanMode: 'normal', location, ...extra }, emp);
    const fresh = () => Date.now();
    const far = { latitude: 41.0082, longitude: 28.9784 }; // ~4.7 km uzak
    const near = { latitude: OFFICE.latitude + 0.0003, longitude: OFFICE.longitude }; // ~33 m

    const cases: Array<[string, any, string]> = [
      ['konum hiç gönderilmeden', undefined, 'LOCATION_MISSING'],
      ['yarıçap dışından (~4.7 km)', { ...far, accuracy: 10, timestamp: fresh() }, 'OUTSIDE_RADIUS'],
      ['doğruluk (accuracy) yarıçaptan büyükken', { ...near, accuracy: 500, timestamp: fresh() }, 'ACCURACY_TOO_LOW'],
      ['accuracy bilgisi olmadan', { ...near, timestamp: fresh() }, 'ACCURACY_TOO_LOW'],
      ['eski (5 dk önceki) konumla', { ...near, accuracy: 10, timestamp: fresh() - 5 * 60_000 }, 'LOCATION_STALE'],
      ['zaman damgası olmadan', { ...near, accuracy: 10 }, 'LOCATION_STALE'],
      ['gelecekteki zaman damgasıyla', { ...near, accuracy: 10, timestamp: fresh() + 10 * 60_000 }, 'LOCATION_FROM_FUTURE'],
      ['sınır kenarında, belirsizlik dairesi taşarken', { latitude: OFFICE.latitude + 0.0012, longitude: OFFICE.longitude, accuracy: 30, timestamp: fresh() }, 'OUTSIDE_RADIUS'],
      ['geçersiz koordinatla', { latitude: 999, longitude: 29, accuracy: 10, timestamp: fresh() }, 'LOCATION_INVALID'],
    ];
    for (const [label, loc, reason] of cases) {
      const r = await punch(loc);
      assert.equal(r.status, 403, `${label}: ${JSON.stringify(r.json)}`);
      assert.equal(r.json.reason, reason, label);
      ok(`REDDEDİLDİ: ${label} → ${reason}`);
    }

    // Sahte QR: koordinatlar saldırganın konumuna göre gömülmüş, token geçersiz
    const forgedQR = await call(
      'POST',
      '/api/attendance/mobile-punch',
      { wallToken: `PDKS:WALL:FAKE:GEO:1:${far.latitude}:${far.longitude}:5000`, location: { ...far, accuracy: 10, timestamp: fresh() } },
      emp
    );
    assert.equal(forgedQR.status, 400);
    assert.equal(forgedQR.json.reason, 'INVALID_WALL_QR');
    // Doğru token + QR'a gömülü sahte koordinatlar => yine sunucu ayarı kullanılır
    const forgedGeo = await call(
      'POST',
      '/api/attendance/mobile-punch',
      { wallToken: `PDKS:WALL:${wallToken}:GEO:1:${far.latitude}:${far.longitude}:5000`, location: { ...far, accuracy: 10, timestamp: fresh() } },
      emp
    );
    assert.equal(forgedGeo.status, 403);
    assert.equal(forgedGeo.json.reason, 'OUTSIDE_RADIUS');
    ok('Sahte/kopya QR reddediliyor; QR içine gömülü koordinatlar sunucuda yok sayılıyor');

    // Başkası adına (IDOR)
    const idor = await punch({ ...near, accuracy: 10, timestamp: fresh() }, { employeeId: 'EMP-1003' });
    assert.equal(idor.status, 403);
    ok('Başka personel adına mobil giriş (IDOR) reddediliyor');

    // Kiosk: personel hesabı kiosk işlemi yapamaz
    const kioskByEmp = await call('POST', '/api/scan', { employeeId: empId, method: 'kiosk_camera' }, emp);
    assert.equal(kioskByEmp.status, 403);
    ok('Personel hesabı kiosk uç noktasını (konumsuz yol) kullanamıyor');

    // ---------- 6) Sync ile sahte kayıt / presence / rol ----------
    const before = (await call('GET', '/api/records', undefined, admin)).json.records.length;
    const fakeRec = {
      id: 'REC-FAKE-1', employeeId: empId, employeeName: 'x', department: 'x', date: '2026-01-01',
      type: 'check_in', timestamp: new Date().toISOString(), timeStr: '08:00:00', method: 'mobile_scanner',
      status: 'on_time', lateMinutes: 0, geofenceVerified: true,
    };
    const mySnap = (await call('GET', '/api/db/sync?version=0', undefined, emp)).json.data;
    await call('POST', '/api/db/sync', { updates: { records: [fakeRec, ...mySnap.records] } }, emp);
    await call('POST', '/api/db/sync', { updates: { records: [fakeRec] } }, admin);
    const me = mySnap.employees.find((e: any) => e.id === empId);
    const myAcc = mySnap.accounts[0];
    await call('POST', '/api/db/sync', {
      updates: {
        employees: [{ ...me, currentPresence: me.currentPresence === 'inside' ? 'break' : 'inside' }],
        accounts: [{ ...myAcc, role: 'ik_yoneticisi', customPermissions: { isFullAdmin: true } }],
      },
    }, emp);
    const after = (await call('GET', '/api/db/sync?version=0', undefined, admin)).json.data;
    assert.equal(after.records.length, before, 'kayıt sayısı değişmemeli');
    assert.ok(!after.records.some((r: any) => r.id === 'REC-FAKE-1'));
    assert.equal(after.employees.find((e: any) => e.id === empId).currentPresence, me.currentPresence);
    const accAfter = after.accounts.find((a: any) => a.id === myAcc.id);
    assert.equal(accAfter.role, 'personel');
    assert.ok(!accAfter.customPermissions?.isFullAdmin);
    ok('Sync ile sahte giriş kaydı, presence değişikliği ve rol yükseltme engelleniyor (admin dahil sahte mobil kayıt yok)');

    // ---------- 7) Kabul senaryosu ----------
    if (me.currentPresence !== 'outside') {
      // başlangıç durumunu "dışarıda"ya getir (sunucu doğrulamalı çıkış)
      const pre = await punch({ ...near, accuracy: 15, timestamp: fresh() });
      assert.equal(pre.status, 200, JSON.stringify(pre.json));
      if (pre.json.newPresence !== 'outside') await punch({ ...near, accuracy: 15, timestamp: fresh() });
    }
    const good = await punch({ ...near, accuracy: 15, timestamp: fresh() });
    assert.equal(good.status, 200, JSON.stringify(good.json));
    assert.equal(good.json.action, 'check_in');
    assert.equal(good.json.record.serverVerified, true);
    assert.equal(good.json.record.geofenceVerified, true);
    ok(`KABUL EDİLDİ: yarıçap içinde (${good.json.distanceMeters} m, ±15 m) → check_in, kayıt sunucuda doğrulandı`);

    const out = await punch({ ...near, accuracy: 15, timestamp: fresh() });
    assert.equal(out.json.action, 'check_out');
    ok('Durum makinesi sunucuda: ikinci okutma → check_out');

    // ---------- 7b) Dönen QR ----------
    assert.equal((await call('GET', '/api/company/wall-qr/live', undefined, emp)).status, 403);
    const rotOn = await call('POST', '/api/company/wall-qr', { enableRotatingQR: true }, admin);
    assert.equal(rotOn.status, 200);
    assert.equal(rotOn.json.data.rotatingSecret, undefined);
    const snapAfterRot = (await call('GET', '/api/db/sync?version=0', undefined, admin)).json.data;
    assert.equal(snapAfterRot.companyWallQR.rotatingSecret, undefined);
    ok('Dönen QR açıldı; gizli anahtar hiçbir yanıtta istemciye gönderilmiyor, personel canlı kodu çekemiyor');

    const inside = () => ({ ...near, accuracy: 15, timestamp: fresh() });
    const staticTry = await punch(inside());
    assert.equal(staticTry.status, 400);
    assert.equal(staticTry.json.reason, 'ROTATING_QR_REQUIRED');
    ok('Dönen QR açıkken basılı/sabit QR (fotoğrafı çekilmiş) reddediliyor → ROTATING_QR_REQUIRED');

    const live = await call('GET', '/api/company/wall-qr/live', undefined, admin);
    assert.equal(live.json.rotating, true);
    const m = String(live.json.payload).match(/:T:(\d+):([A-Za-z0-9_-]+)$/)!;
    const win = Number(m[1]);
    const oldPayload = String(live.json.payload).replace(`:T:${win}:`, `:T:${win - 5}:`);
    const expired = await call('POST', '/api/attendance/mobile-punch', { wallToken: oldPayload, location: inside() }, emp);
    assert.equal(expired.status, 400);
    assert.equal(expired.json.reason, 'INVALID_WALL_QR');
    const forgedCode = String(live.json.payload).replace(/:[A-Za-z0-9_-]+$/, ':AAAAAAAAAAAAAAAA');
    const forged = await call('POST', '/api/attendance/mobile-punch', { wallToken: forgedCode, location: inside() }, emp);
    assert.equal(forged.status, 400);
    ok('Eski pencereden kopyalanmış ya da uydurulmuş dönen kod reddediliyor');

    const liveOk = await call('POST', '/api/attendance/mobile-punch', { wallToken: live.json.payload, scanMode: 'normal', location: inside() }, emp);
    assert.equal(liveOk.status, 200, JSON.stringify(liveOk.json));
    ok(`Ekrandaki canlı QR + yarıçap içi konum KABUL EDİLDİ (${liveOk.json.action})`);
    const liveFar = await call('POST', '/api/attendance/mobile-punch', { wallToken: live.json.payload, location: { ...far, accuracy: 10, timestamp: fresh() } }, emp);
    assert.equal(liveFar.status, 403);
    ok('Canlı QR uzağa iletilse bile (WhatsApp vb.) konum kontrolü reddediyor');

    // ---------- 7c) Selfie doğrulaması ----------
    await call('POST', '/api/company/wall-qr', { enableRotatingQR: false, requireSelfie: true }, admin);
    const fakeJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(4000, 7), Buffer.from([0xff, 0xd9])]);
    const selfie = `data:image/jpeg;base64,${fakeJpeg.toString('base64')}`;
    const noSelfie = await punch(inside());
    assert.equal(noSelfie.status, 400);
    assert.equal(noSelfie.json.reason, 'SELFIE_REQUIRED');
    const badSelfie = await punch(inside(), { selfie: 'data:image/jpeg;base64,' + Buffer.from('<script>x</script>'.repeat(200)).toString('base64') });
    assert.equal(badSelfie.json.reason, 'SELFIE_INVALID');
    const hugeSelfie = await punch(inside(), {
      selfie: `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(600 * 1024)]).toString('base64')}`,
    });
    assert.equal(hugeSelfie.json.reason, 'SELFIE_INVALID');
    ok('Selfie zorunluyken selfie\'siz, sahte içerikli (JPEG olmayan) ve çok büyük fotoğraflar reddediliyor');

    const farWithSelfie = await punch({ ...far, accuracy: 10, timestamp: fresh() }, { selfie });
    assert.equal(farWithSelfie.status, 403);
    const withSelfie = await punch(inside(), { selfie });
    assert.equal(withSelfie.status, 200, JSON.stringify(withSelfie.json));
    const selfieUrl = withSelfie.json.record.selfieUrl as string;
    assert.match(selfieUrl, /^\/api\/selfies\/[A-Za-z0-9_-]+\.jpg$/);
    ok('Selfie + yarıçap içi konum KABUL EDİLDİ; selfie tek başına konum kontrolünü aşmıyor');

    const other = (await call('POST', '/api/auth/login', { username: 'personel3', password: STAFF_PASS })).json.token as string;
    const getImg = async (token?: string) =>
      (await fetch(`${BASE}${selfieUrl}`, { headers: token ? { 'X-PDKS-Session-Token': token } : {} })).status;
    assert.equal(await getImg(), 401);
    assert.equal(await getImg(other), 403);
    assert.equal(await getImg(emp), 200);
    assert.equal(await getImg(admin), 200);
    assert.equal((await fetch(`${BASE}/api/selfies/..%2F..%2Fpdks-database.json`, { headers: { 'X-PDKS-Session-Token': admin } })).status, 400);
    ok('Selfie\'yi yalnızca personelin kendisi ve yetkili yönetici görebiliyor (kimliksiz 401, başka personel 403, path traversal 400)');

    const forgeSelfie = await call('POST', '/api/db/sync', { updates: { records: [{ ...withSelfie.json.record, selfieUrl: '/api/selfies/x.jpg' }] } }, admin);
    assert.equal(forgeSelfie.status, 200);
    const recAfter = (await call('GET', '/api/records', undefined, admin)).json.records.find((r: any) => r.id === withSelfie.json.record.id);
    assert.equal(recAfter.selfieUrl, selfieUrl);
    ok('Kayda bağlı selfie sync ile değiştirilemiyor');

    // ---------- 8) Log ----------
    const audit = await call('GET', '/api/attendance/location-audit', undefined, admin);
    const rejected = audit.json.data.filter((e: any) => e.outcome === 'rejected');
    assert.ok(rejected.length >= cases.length);
    assert.equal((await call('GET', '/api/attendance/location-audit', undefined, emp)).status, 403);
    ok(`Reddedilen ${rejected.length} deneme konum denetim günlüğüne yazıldı (yalnızca İK görebilir)`);

    // ---------- 8b) KVKK onayı ----------
    assert.equal((await call('GET', '/api/kvkk/status')).status, 401);
    assert.equal((await call('GET', '/api/kvkk/status', undefined, emp)).json.acknowledged, false);
    assert.equal((await call('POST', '/api/kvkk/ack', {}, emp)).status, 200);
    assert.equal((await call('GET', '/api/kvkk/status', undefined, emp)).json.acknowledged, true);
    assert.equal((await call('GET', '/api/kvkk/acks', undefined, emp)).status, 403);
    const ackRes = (await call('GET', '/api/kvkk/acks', undefined, admin)).json;
    assert.equal(ackRes.data.filter((x: any) => x.username === 'personel1').length, 1);
    const p1 = ackRes.accounts.find((x: any) => x.username === 'personel1');
    const p3 = ackRes.accounts.find((x: any) => x.username === 'personel3');
    assert.ok(p1.acknowledgedAt && !p3.acknowledgedAt);
    assert.ok(!('password' in p1));
    const empSnap2 = (await call('GET', '/api/db/sync', undefined, emp)).json;
    assert.ok(!JSON.stringify(empSnap2).includes('kvkkAcks'));
    ok('KVKK aydınlatma onayı sunucuda bir kez kaydediliyor; listeyi yalnızca yönetici görüyor');

    // ---------- 8c) Denetim düzeltmeleri: kişisel veri, izin reddi, bildirim, birim amiri ----------
    {
      const empSnapA = (await call('GET', '/api/db/sync', undefined, emp)).json.data;
      const others = empSnapA.employees.filter((e: any) => e.id !== empId);
      assert.ok(others.length > 0);
      for (const o of others) {
        for (const f of ['tcNo', 'qrToken', 'phone', 'email', 'registeredMacAddress']) assert.equal(o[f], undefined, `${o.id}.${f} sızdı`);
      }
      const self = empSnapA.employees.find((e: any) => e.id === empId);
      assert.ok(self.qrToken && self.tcNo, 'kişi kendi verisini görmeli');
      const empList = (await call('GET', '/api/employees', undefined, emp)).json.employees;
      assert.ok(empList.filter((e: any) => e.id !== empId).every((e: any) => e.tcNo === undefined && e.qrToken === undefined));
      const adminView = (await call('GET', '/api/employees', undefined, admin)).json.employees;
      assert.ok(adminView.every((e: any) => typeof e.tcNo === 'string'), 'İK tüm veriyi görmeli');
      ok('Personel başkalarının TC no, QR kodu, telefon, e-posta ve cihaz bilgisini göremiyor (yalnızca kendisininkini); İK görüyor');

      // A staff member cannot reject someone else's leave
      const otherLeave = (await call('GET', '/api/leaves', undefined, admin)).json.leaves.find((l: any) => l.employeeId !== empId && l.status === 'pending');
      if (otherLeave) {
        const rej = await call('POST', `/api/leaves/${otherLeave.id}/reject`, { reason: 'x' }, emp);
        assert.equal(rej.status, 403);
        assert.equal((await call('GET', '/api/leaves', undefined, admin)).json.leaves.find((l: any) => l.id === otherLeave.id).status, 'pending');
      } else {
        assert.equal((await call('POST', '/api/leaves/LV-YOK/reject', {}, emp)).status, 403);
      }
      ok('Personel başkasının izin talebini reddedemiyor (403)');

      // Notifications: no spoofed broadcast / notification for others; mark-all-read only marks own
      const spoof = await call('POST', '/api/notifications', { title: 'İK DUYURUSU', message: 'Şifrenizi şu siteye girin', employeeId: '', severity: 'critical' }, emp);
      assert.equal(spoof.status, 403);
      const spoof2 = await call('POST', '/api/notifications', { title: 'x', message: 'x', employeeId: 'EMP-1003' }, emp);
      assert.equal(spoof2.status, 403);
      await call('POST', '/api/notifications', { id: 'NOTIF-T-OTHER', title: 'diğer', message: 'x', employeeId: 'EMP-1003', read: false, severity: 'info' }, admin);
      await call('POST', '/api/notifications/mark-all-read', {}, emp);
      const notifs = (await call('GET', '/api/notifications', undefined, admin)).json.notifications;
      assert.equal(notifs.find((n: any) => n.id === 'NOTIF-T-OTHER').read, false, 'başkasının bildirimi okundu yapılmamalı');
      const syncSpoof = await call('POST', '/api/db/sync', { updates: { notifications: [{ id: 'NOTIF-SPOOF', title: 'Genel duyuru', message: 'x', employeeId: '', read: false }] } }, emp);
      assert.equal(syncSpoof.status, 200);
      assert.ok(!(await call('GET', '/api/notifications', undefined, admin)).json.notifications.some((n: any) => n.id === 'NOTIF-SPOOF'));
      ok('Personel genel veya başkası adına bildirim oluşturamıyor; "tümünü okundu yap" yalnızca kendi bildirimlerini etkiliyor');

      // Unit manager sees only their team
      const bTok = (await call('POST', '/api/auth/login', { username: 'birim.amiri', password: STAFF_PASS })).json.token as string;
      const bSnap = (await call('GET', '/api/db/sync', undefined, bTok)).json.data;
      const bAcc = bSnap.accounts.find((a: any) => a.username === 'birim.amiri');
      const team = new Set<string>([bAcc.employeeId, ...(bAcc.assignedEmployeeIds || [])]);
      for (const e of bSnap.employees) if (e.manager_id === bAcc.id) team.add(e.id);
      const allRecs = (await call('GET', '/api/records', undefined, admin)).json.records;
      assert.ok(allRecs.some((r: any) => !team.has(r.employeeId)), 'test verisinde ekip dışı kayıt olmalı');
      assert.ok(bSnap.records.every((r: any) => team.has(r.employeeId)), 'birim amiri ekip dışı kayıt görmemeli');
      const outsiderLeave = (await call('GET', '/api/leaves', undefined, admin)).json.leaves.find((l: any) => !team.has(l.employeeId) && l.status === 'pending');
      if (outsiderLeave) assert.equal((await call('POST', `/api/leaves/${outsiderLeave.id}/approve`, {}, bTok)).status, 403);
      ok('Birim amiri yalnızca kendi ekibinin kayıtlarını görüyor ve ekip dışı izinleri onaylayamıyor');
    }

    // ---------- 8d) Kiosk PIN'i, tema, organizasyon verisi, başlıklar ----------
    {
      const lp = await call('GET', '/api/kiosk/lock-password', undefined, admin);
      assert.equal(lp.json.password, undefined, 'PIN istemciye gönderilmemeli');
      assert.equal((await call('GET', '/api/db/sync', undefined, admin)).json.data.kioskLockPassword || '', '');
      assert.equal((await call('POST', '/api/kiosk/lock-password', { password: '7391' }, admin)).status, 200);
      assert.equal((await call('POST', '/api/kiosk/verify-pin', { pin: '7391' }, emp)).status, 403, 'personel kiosk PIN denemesi yapamaz');
      assert.equal((await call('POST', '/api/kiosk/verify-pin', { pin: '0000' }, admin)).status, 401);
      assert.equal((await call('POST', '/api/kiosk/verify-pin', { pin: '7391' }, admin)).status, 200);
      for (let i = 0; i < 5; i++) await call('POST', '/api/kiosk/verify-pin', { pin: '1111' }, admin);
      assert.equal((await call('POST', '/api/kiosk/verify-pin', { pin: '7391' }, admin)).status, 429, '5 hatalı denemeden sonra kilitlenmeli');
      ok('Kiosk PIN\'i istemciye hiç gönderilmiyor, sunucuda doğrulanıyor; 5 hatalı denemeden sonra 5 dakika kilit');

      const adminAccId = (await call('GET', '/api/db/sync', undefined, admin)).json.data.accounts.find((a: any) => a.role === 'ik_yoneticisi' || a.username === 'admin')?.id;
      assert.equal((await call('POST', '/api/user/theme', { accountId: adminAccId, themeId: 'kurumsal_saf' }, emp)).status, 403);
      assert.equal((await call('GET', '/api/manager-hierarchy', undefined, emp)).status, 403);
      assert.equal((await call('GET', '/api/supervisor-assignments', undefined, emp)).status, 403);
      const es = (await call('GET', '/api/employee-shifts', undefined, emp)).json;
      const esList = es.assignments || es.employee_shifts || es.data || [];
      assert.ok(Array.isArray(esList) && esList.every((x: any) => x.employeeId === empId), 'personel yalnızca kendi vardiyasını görmeli');
      ok('Personel başkasının temasını değiştiremiyor; yönetici hiyerarşisini, amir atamalarını ve başkalarının vardiyalarını göremiyor');

      const h = await fetch(`${BASE}/api/health`);
      assert.equal(h.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(h.headers.get('x-frame-options'), 'SAMEORIGIN');
      assert.equal(h.headers.get('x-powered-by'), null);
      const big = await fetch(`${BASE}/api/notifications`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-PDKS-Session-Token': admin }, body: JSON.stringify({ title: 'x'.repeat(7 * 1024 * 1024) }) });
      assert.equal(big.status, 413);
      ok('Güvenlik başlıkları gönderiliyor; olağan uç noktalarda 6 MB üzeri istek reddediliyor');
    }

    // ---------- 8e) Sızma testi bulguları: kendi kendini onaylama, korunan alanlar, QR anahtarı ----------
    {
      const lv = await call('POST', '/api/leaves', { employeeId: empId, employeeName: 'x', type: 'annual', startDate: '2027-05-03', endDate: '2027-05-04', reason: 'x', status: 'approved', approvedBy: 'ben' }, emp);
      assert.equal(lv.status, 200);
      assert.equal(lv.json.leave.status, 'pending', 'personel izni onaylı oluşturamamalı');
      await call('POST', '/api/db/sync', { updates: { leaves: [{ ...lv.json.leave, status: 'approved' }] } }, emp);
      const lvNow = (await call('GET', '/api/leaves', undefined, admin)).json.leaves.find((l: any) => l.id === lv.json.leave.id);
      assert.equal(lvNow.status, 'pending', 'senkronla kendi iznini onaylayamamalı');
      const ot = await call('POST', '/api/overtime', { employeeId: empId, employeeName: 'x', date: '2026-12-20', startTime: '18:00', endTime: '22:00', hours: 4, reason: 'x', status: 'approved' }, emp);
      assert.equal(ot.json.overtime.status, 'pending');
      ok('Personel izin ve mesai taleplerini onaylı oluşturamıyor, senkronla kendi talebini onaylayamıyor');

      const bTok2 = (await call('POST', '/api/auth/login', { username: 'birim.amiri', password: STAFF_PASS })).json.token as string;
      const bAcc2 = (await call('GET', '/api/db/sync', undefined, bTok2)).json.data.accounts.find((a: any) => a.username === 'birim.amiri');
      const ownLv = await call('POST', '/api/leaves', { employeeId: bAcc2.employeeId, employeeName: 'x', type: 'annual', startDate: '2027-06-01', endDate: '2027-06-02', reason: 'x' }, bTok2);
      assert.equal(ownLv.json.leave.status, 'pending');
      assert.equal((await call('POST', `/api/leaves/${ownLv.json.leave.id}/approve`, {}, bTok2)).status, 403);
      const before = (await call('GET', '/api/leaves', undefined, admin)).json.leaves.length;
      await call('POST', '/api/db/sync', { updates: { leaves: [] } }, bTok2);
      assert.equal((await call('GET', '/api/leaves', undefined, admin)).json.leaves.length, before, 'birim amiri senkronla izinleri silememeli');
      ok('Birim amiri kendi iznini onaylayamıyor ve senkronla izin kayıtlarını silemiyor');

      const meNow = (await call('GET', '/api/db/sync', undefined, emp)).json.data.employees.find((e: any) => e.id === empId);
      await call('POST', '/api/db/sync', { updates: { employees: [{ ...meNow, annualLeaveBalance: 999, fullName: 'Sahte Ad', avatar: 'data:image/png;base64,AAAA', avatarStatus: 'approved' }] } }, emp);
      const meAfter = (await call('GET', '/api/employees', undefined, admin)).json.employees.find((e: any) => e.id === empId);
      assert.notEqual(meAfter.annualLeaveBalance, 999);
      assert.notEqual(meAfter.fullName, 'Sahte Ad');
      assert.notEqual(meAfter.avatar, 'data:image/png;base64,AAAA');
      ok('Personel izin bakiyesini, adını ve onaysız profil fotoğrafını senkronla değiştiremiyor');

      const wq = (await call('GET', '/api/company/wall-qr', undefined, emp)).json.data;
      assert.equal(wq.token, undefined);
      assert.equal(wq.qrPayload, undefined);
      assert.equal((await call('GET', '/api/db/sync', undefined, emp)).json.data.companyWallQR?.token, undefined);
      assert.ok((await call('GET', '/api/company/wall-qr', undefined, admin)).json.data.token, 'yönetici anahtarı görmeli');
      ok('Duvar QR anahtarı personele gönderilmiyor (yerinde okutulmalı); yönetici görüyor');
    }

    // ---------- 9) Selfie saklama süresi (90 gün) ----------
    const selfieFile = path.join(dataDir, 'selfies', path.basename(selfieUrl));
    assert.ok(fs.existsSync(selfieFile));
    const orphan = path.join(dataDir, 'selfies', 'REC-orphan.jpg');
    fs.writeFileSync(orphan, fakeJpeg);
    const old = new Date(Date.now() - 100 * 24 * 3600 * 1000);
    fs.utimesSync(orphan, old, old);
    const freshFile = path.join(dataDir, 'selfies', 'REC-fresh.jpg');
    fs.writeFileSync(freshFile, fakeJpeg);
    server.kill('SIGTERM');
    await new Promise((r) => server.once('exit', r));
    const dbFile = path.join(dataDir, 'pdks-database.json');
    const db = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
    const target = db.records.find((r: any) => r.id === withSelfie.json.record.id);
    target.timestamp = old.toISOString();
    const veryOld = { ...db.records.find((r: any) => r.id !== target.id), id: 'REC-VERY-OLD', selfieUrl: undefined };
    veryOld.timestamp = new Date(Date.now() - 400 * 24 * 3600 * 1000).toISOString();
    db.records.push(veryOld);
    fs.writeFileSync(dbFile, JSON.stringify(db));
    server = startServer();
    attachLog();
    await waitUp();
    assert.ok(!fs.existsSync(selfieFile), '90 günlük selfie silinmedi');
    assert.ok(!fs.existsSync(orphan), 'eski sahipsiz dosya silinmedi');
    assert.ok(fs.existsSync(freshFile), 'yeni dosya yanlışlıkla silindi');
    const admin2 = (await call('POST', '/api/auth/login', { username: 'admin', password: ADMIN_PASS })).json.token as string;
    const aged = (await call('GET', '/api/records', undefined, admin2)).json.records.find((r: any) => r.id === withSelfie.json.record.id);
    assert.ok(aged, 'kayıt silinmemeli');
    assert.equal(aged.selfieUrl, undefined);
    assert.ok(aged.selfieDeletedAt);
    assert.ok((await call('GET', '/api/records', undefined, admin2)).json.records.some((r: any) => r.id === 'REC-VERY-OLD'), 'saklama kapalıyken kayıt silinmemeli');
    ok('90 günden eski selfie dosyası otomatik silindi; giriş/çıkış kaydı korunuyor, yeni selfie\'lere dokunulmuyor');

    // ---------- 9b) Şifreler hash'li ----------
    const dbNow = JSON.parse(fs.readFileSync(path.join(dataDir, 'pdks-database.json'), 'utf8'));
    assert.ok(dbNow.accounts.length > 0 && dbNow.accounts.every((a: any) => String(a.password).startsWith('scrypt$')), 'tüm şifreler hash olmalı');
    assert.ok(!JSON.stringify(dbNow.accounts).includes('"123456"'));
    const adminSnap = await call('GET', '/api/db/sync', undefined, admin2);
    const accList = await call('GET', '/api/accounts', undefined, admin2);
    assert.ok(!JSON.stringify(adminSnap.json).includes('scrypt$') && !JSON.stringify(accList.json).includes('scrypt$'));
    assert.ok(adminSnap.json.data.accounts.every((a: any) => a.password === undefined));
    assert.equal((await call('POST', '/api/auth/login', { username: 'personel1', password: 'yanlis' })).status, 401);
    // A user changes their OWN password via sync (plaintext in, hash stored); old one stops working
    const p3tok = (await call('POST', '/api/auth/login', { username: 'personel3', password: STAFF_PASS })).json.token as string;
    const p3snap = (await call('GET', '/api/db/sync', undefined, p3tok)).json.data;
    const p3acc = p3snap.accounts.find((a: any) => a.username === 'personel3');
    assert.equal(p3acc.password, undefined);
    // A stale copy (no passwordChangedAt — e.g. demo/old localStorage) must NOT overwrite the real password
    await call('POST', '/api/db/sync', { updates: { accounts: [{ ...p3acc, password: 'eski-yerel-kopya' }] } }, p3tok);
    assert.equal((await call('POST', '/api/auth/login', { username: 'personel3', password: 'eski-yerel-kopya' })).status, 401);
    assert.equal((await call('POST', '/api/auth/login', { username: 'personel3', password: STAFF_PASS })).status, 200);
    const chg = await call('POST', '/api/db/sync', { updates: { accounts: [{ ...p3acc, password: 'YeniSifre42', passwordChangedAt: new Date().toISOString() }] } }, p3tok);
    assert.equal(chg.status, 200);
    assert.equal((await call('POST', '/api/auth/login', { username: 'personel3', password: STAFF_PASS })).status, 401);
    assert.equal((await call('POST', '/api/auth/login', { username: 'personel3', password: 'YeniSifre42' })).status, 200);
    // Weak passwords are refused on every path (self-change via sync, reset, change-password)
    await call('POST', '/api/db/sync', { updates: { accounts: [{ ...p3acc, password: 'zayif', passwordChangedAt: new Date(Date.now() + 500).toISOString() }] } }, p3tok);
    assert.equal((await call('POST', '/api/auth/login', { username: 'personel3', password: 'zayif' })).status, 401);
    assert.equal((await call('POST', '/api/auth/change-password', { currentPassword: 'YeniSifre42', newPassword: 'personel3' }, p3tok)).json.reason, 'WEAK_PASSWORD');
    assert.equal((await call('POST', '/api/auth/change-password', { currentPassword: 'YeniSifre42', newPassword: '12345678' }, p3tok)).json.reason, 'WEAK_PASSWORD');
    const stored = JSON.parse(fs.readFileSync(path.join(dataDir, 'pdks-database.json'), 'utf8')).accounts.find((a: any) => a.id === p3acc.id).password;
    assert.ok(stored.startsWith('scrypt$') && !stored.includes('YeniSifre42'));
    // A client cannot plant a known hash
    await call('POST', '/api/db/sync', { updates: { accounts: [{ ...p3acc, password: 'scrypt$AAAA$BBBB', passwordChangedAt: new Date(Date.now() + 1000).toISOString() }] } }, p3tok);
    // Replaying an OLDER explicit change is ignored too
    await call('POST', '/api/db/sync', { updates: { accounts: [{ ...p3acc, password: STAFF_PASS, passwordChangedAt: new Date(Date.now() - 3600e3).toISOString() }] } }, p3tok);
    assert.equal((await call('POST', '/api/auth/login', { username: 'personel3', password: 'YeniSifre42' })).status, 200);
    // Hesap/personel ana verisi uç noktaları artık yetki istiyor (önceden her oturum açabiliyordu)
    const adminAcc = adminSnap.json.data.accounts.find((a: any) => a.username === 'admin');
    const hijack = await call('POST', '/api/accounts', { ...adminAcc, password: 'ele-gecirildi' }, p3tok);
    assert.equal(hijack.status, 403);
    assert.equal((await call('POST', '/api/auth/login', { username: 'admin', password: ADMIN_PASS })).status, 200);
    const empHijack = await call('POST', '/api/employees', { id: 'EMP-1001', fullName: 'X', currentPresence: 'inside' }, p3tok);
    assert.equal(empHijack.status, 403);
    ok('Şifreler sunucuda scrypt hash olarak saklanıyor (eski düz metinler açılışta dönüştürüldü); hiçbir yanıtta şifre/hash yok; şifre değişikliği çalışıyor; eski/yerel şifre kopyası sync ile gerçek şifrenin üzerine yazamıyor; zayıf şifre (kısa, kullanıcı adı, 12345678) hiçbir yoldan kabul edilmiyor');
    ok('Personel, POST /api/accounts ile yöneticinin şifresini/rolünü ya da POST /api/employees ile başkasının kaydını değiştiremiyor (403)');

    // ---------- 9c) İK şifre sıfırlama ----------
    const accsForReset = (await call('GET', '/api/db/sync', undefined, admin2)).json.data.accounts;
    const pers4 = accsForReset.find((a: any) => a.role === 'personel' && !['personel1', 'personel3'].includes(a.username));
    const otherHr = accsForReset.find((a: any) => a.username === 'admin');
    assert.equal((await call('POST', `/api/accounts/${pers4.id}/reset-password`, { newPassword: '123' }, admin2)).status, 400);
    assert.equal((await call('POST', `/api/accounts/${pers4.id}/reset-password`, { newPassword: 'sadeceharf' }, admin2)).json.reason, 'WEAK_PASSWORD');
    assert.equal((await call('POST', `/api/accounts/${pers4.id}/reset-password`, { newPassword: '123456' }, admin2)).json.reason, 'WEAK_PASSWORD');
    assert.equal((await call('POST', `/api/accounts/${pers4.id}/reset-password`, { newPassword: 'Sifirla99' }, admin2)).status, 200);
    const pers4Login = await call('POST', '/api/auth/login', { username: pers4.username, password: 'Sifirla99' });
    assert.equal(pers4Login.status, 200);
    assert.equal(pers4Login.json.mustChangePassword, true, 'İK sıfırladıktan sonra personel şifresini değiştirmeli');
    const p3tok2 = (await call('POST', '/api/auth/login', { username: 'personel3', password: 'YeniSifre42' })).json.token as string;
    assert.equal((await call('POST', `/api/accounts/${otherHr.id}/reset-password`, { newPassword: 'ele-gecir' }, p3tok2)).status, 403);
    assert.equal((await call('POST', `/api/accounts/${pers4.id}/reset-password`, { newPassword: 'ele-gecir' }, p3tok2)).status, 403);
    const birim = accsForReset.find((a: any) => a.role === 'birim_amiri');
    const birimLogin = await call('POST', '/api/auth/login', { username: birim.username, password: STAFF_PASS }); const birimTok = birimLogin.json.token as string;
    const birimTry = await call('POST', `/api/accounts/${pers4.id}/reset-password`, { newPassword: 'ele-gecir' }, birimTok); assert.equal(birimTry.status, 403);
    ok('İK yöneticisi personel şifresini sıfırlayabiliyor (şifre kurallarına uygun olmalı); personel ve birim amiri başkasının şifresini sıfırlayamıyor');

    // ---------- 10) Kayıt saklama süresi ----------
    const emp2 = (await call('POST', '/api/auth/login', { username: 'personel1', password: STAFF_PASS })).json.token as string;
    assert.equal((await call('POST', '/api/kvkk/retention', { recordRetentionDays: 365 }, emp2)).status, 403);
    assert.equal((await call('POST', '/api/kvkk/retention', { recordRetentionDays: 30 }, admin2)).status, 400);
    const setRet = await call('POST', '/api/kvkk/retention', { recordRetentionDays: 365 }, admin2);
    assert.equal(setRet.status, 200, JSON.stringify(setRet.json));
    assert.ok(setRet.json.purged.deletedRecords >= 1);
    const recsNow = (await call('GET', '/api/records', undefined, admin2)).json.records;
    assert.ok(!recsNow.some((r: any) => r.id === 'REC-VERY-OLD'), '400 günlük kayıt silinmeli');
    assert.ok(recsNow.some((r: any) => r.id === withSelfie.json.record.id), '100 günlük kayıt kalmalı');
    assert.equal((await call('GET', '/api/kvkk/retention', undefined, admin2)).json.recordRetentionDays, 365);
    ok('Kayıt saklama süresi: varsayılan kapalı; 365 gün ayarlanınca daha eski kayıtlar silindi, yenileri kaldı; personel değiştiremez, 365 günden kısa süre reddedilir');

    console.log(`\nKonum & güvenlik testleri\n${results.join('\n')}\n\n${passed} test geçti.`);
  } finally {
    server.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.log(results.join('\n'));
  console.error('\n✘ TEST BAŞARISIZ:', err?.message || err);
  process.exit(1);
});
