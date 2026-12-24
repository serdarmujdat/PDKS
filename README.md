# PDKS Pro — QR Kodlu Personel Devam Kontrol Sistemi

**PDKS Pro**, işletmelerin ve kurumların personel giriş-çıkış, mola, vardiya, izin ve fazla mesai süreçlerini temassız QR kod teknolojisiyle uçtan uca yönetmesini sağlayan modern, gerçek zamanlı (SSE destekli) tam kapsamlı (Full-Stack) web platformudur.

---

## Temel Özellikler

- **Çift Modlu QR Geçiş Altyapısı:**
  - **Kiosk Turnike Terminali:** Web kamerası veya harici barkod okuyucu ile personel kimlik kartı okutma, düşük ışıkta otomatik fener (torch) desteği, 60 FPS çift motorlu QR okuma (`BarcodeDetector` + `jsQR`), tam ekran kilitleme (Kiosk Lockdown) ve hareketsizlik/gece yarısı otomatik bekleme ekranı.
  - **Sabit Duvar QR & Mobil Personel Portalı:** İşyeri girişine asılan A4 poster QR kodunu personelin kendi mobil cihazından okutarak **Giriş**, **Çıkış**, **Mola Başlangıcı** ve **Moladan Dönüş** işlemlerini akıllı durum makinesi (State Machine) ile otomatik gerçekleştirmesi.
- **Sunucu Taraflı Konum Doğrulama (Geofence / GPS):** Giriş, çıkış ve mola işlemleri yalnızca şirket konumunda yapılabilir. Kontrol tarayıcıda değil sunucuda yapılır:
  - Haversine mesafesi ile GPS doğruluk payının toplamı tanımlı yarıçapın içinde olmalıdır.
  - Konumu olmayan, doğruluğu yarıçaptan kötü olan, 2 dakikadan eski veya bölge dışındaki istekler reddedilir ve konum denetim kaydına yazılır.
  - Şirket konumu ve yarıçap, yönetici panelinde harita üzerinden seçilerek belirlenir.
- **Dönen (Rotating) Duvar QR Kodu:** Duvar QR'ı her 30 saniyede bir değişen HMAC tabanlı kod üretir. Fotoğrafı çekilip başka yerden okutulan eski kodlar geçersizdir.
- **Selfie Doğrulaması:** Mobil işlemlerde ön kameradan çekilen selfie kayda eklenir ve yalnızca yetkili kullanıcılar görebilir. Otomatik yüz tanıma yapılmaz (KVKK açısından biyometrik veri işlenmez). Selfie'ler varsayılan olarak 90 gün sonra otomatik silinir (`SELFIE_RETENTION_DAYS`).
- **KVKK Uyumu:**
  - Aydınlatma metni (`docs/KVKK-aydinlatma-metni.md`) mobil portalda gösterilir; personel ilk kullanımda onaylar (tarih, IP ve cihaz bilgisiyle saklanır).
  - İK için KVKK paneli: onay listesi, filtreleme, CSV dışa aktarma ve kayıt saklama süresi ayarı (en az 365 gün veya kapalı).
  - Personel başkalarının TC kimlik no, telefon, e-posta, kişisel QR kodu ve cihaz bilgisini göremez; bu bilgileri yalnızca İK düzeyindeki kullanıcılar ve kişinin kendisi görür.
- **Hesap ve Şifre Güvenliği:**
  - Şifreler sunucuda `scrypt` ile özetlenerek saklanır; hiçbir yanıtta ve tarayıcıda şifre tutulmaz.
  - Şifre kuralları: en az 8 karakter, harf ve rakam içermeli, kullanıcı adı veya bilinen zayıf şifre olmamalı. Kurallar giriş ekranlarında canlı olarak gösterilir.
  - İlk girişte ve yönetici tarafından sıfırlanan şifrelerde şifre değiştirme zorunludur. Kullanıcılar menüdeki **Şifremi Değiştir** ile şifrelerini değiştirebilir.
  - İK yöneticisi personel ve birim amiri şifrelerini sıfırlayabilir; yeni hesaplara geçici güçlü şifre otomatik üretilir.
  - Kiosk kilit PIN'i yalnızca sunucuda saklanır ve sunucuda doğrulanır; 5 hatalı denemede 5 dakika kilitlenir.
  - Birim amiri yalnızca kendi ekibinin kayıtlarını görür ve yalnızca ekibinin izin/mesai taleplerine karar verebilir.
  - Güvenlik başlıkları (`X-Frame-Options`, `nosniff`, CSP `frame-ancestors`), istek boyutu sınırları ve yeniden başlatmada düşmeyen kalıcı oturum anahtarı.
- **Cihaz Eşleştirme & Güvenlik Denetimi:**
  - İlk girişte cihaz kimliği (Device ID, sanal MAC ve tarayıcı parmak izi) kaydı.
  - Başka bir personele ait kayıtlı cihazdan işlem yapıldığında **Şüpheli / Yetkisiz Cihaz Kullanımı** alarmı ve log kaydı.
  - Farklı bir cihazdan giriş yapıldığında ilk iş yeri girişi için **1 saatlik yönetici onay kilidi**.
- **Vardiya, İzin ve Fazla Mesai Yönetimi:**
  - Etkileşimli haftalık vardiya takvimi, vardiya saat çakışma kontrolü, birim amiri yetkilendirme ve sorumlu personel atama.
  - Mazeret, yıllık izin, rapor, uzaktan çalışma ve fazla mesai talepleri ile onay akışları.
  - Excel (`.xlsx`, `.xls`) ve CSV formatında toplu personel içe aktarma ve rapor dışa aktarma.
- **Canlı Pano & Performans Analitiği:**
  - Server-Sent Events (SSE) ile tüm bağlı cihazlarda anlık senkronizasyon.
  - Personel bazlı vardiya uyum skoru, geliş istikrarı, kesintisiz devam serisi ve mola disiplini analizleri.
- **Hiyerarşik Rol & Yetki Yönetimi + Kişisel Temalar:**
  - **Gizli Süper Yönetici (`SUPER_ADMIN`)**, **İK Yöneticisi**, **Birim Amiri**, **Bölüm Yöneticisi**, **Personel** ve **Turnike Görevlisi** rolleri için sayfa ve işlem bazlı granüler yetkilendirme.
  - İşten ayrılan personellerin geçmiş PDKS kayıtlarını koruyarak salt okunur **Eski Personel Arşivi**ne taşıma (Soft-Delete).
  - Kullanıcı hesabına özel 5 farklı açık/koyu arayüz teması ve opsiyonel Firebase Firestore bulut senkronizasyonu.

---

## Teknoloji Yığını

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4, Lucide Icons, `qrcode`, `jsqr`, `xlsx` (SheetJS 0.20.3)
- **Backend:** Node.js, Express, Server-Sent Events (SSE), yerel JSON tabanlı kalıcı veri deposu (`data/pdks-database.json`)
- **Bulut & Güvenlik (Opsiyonel):** Firebase Authentication & Firestore (`firestore.rules` ve `firebase-blueprint.json` ile şema/yetki doğrulaması)

---

## Proje Yapısı

```text
serdarmujdat-pdks/
├── server.ts                      # Express API, SSE canlı yayın ve Vite sunucusu
├── company-wall-qr.json           # Varsayılan sabit duvar QR ve geofence yapılandırması
├── firestore.rules                # Firestore güvenlik kuralları
├── firebase-blueprint.json        # Firestore veri şeması tanımları
├── security_spec.md               # Güvenlik kuralları ve denetim dokümantasyonu
├── .env.example                   # Ortam değişkenleri şablonu
├── docs/KVKK-aydinlatma-metni.md  # KVKK aydınlatma metni taslağı
├── scripts/test-geofence.ts       # Uçtan uca güvenlik ve konum testleri
└── src/
    ├── App.tsx                    # Ana uygulama ve yetkilendirme yönlendiricisi
    ├── firebase.ts                # Firebase Auth & Firestore entegrasyonu
    ├── components/                # Kiosk, Canlı Pano, Personel, Vardiya, Rapor ve Modallar
    ├── db/defaultData.ts          # Başlangıç verileri ve varsayılan tanımlar
    ├── services/storage.ts        # İstemci-sunucu senkronizasyon ve iş mantığı katmanı
    ├── themes/themes.ts           # Açık ve koyu arayüz tema tanımları
    ├── types/pdks.ts              # TypeScript veri modelleri
    └── utils/                     # QR üretimi/ayrıştırma, ses efektleri ve güvenlik yardımcıları
```

---

## Kurulum ve Çalıştırma

### 1. Gereksinimler
- **Node.js** 18 veya üzeri
- **npm**

### 2. Bağımlılıkların Yüklenmesi
```bash
npm install
```

### 3. Ortam Değişkenlerinin Yapılandırılması
`.env.example` dosyasını kopyalayarak `.env` dosyasını oluşturun ve kendi değerlerinizi tanımlayın:

```bash
cp .env.example .env
```

Başlıca ortam değişkenleri:
- `PORT`: Sunucu portu (varsayılan: `3000`)
- `PDKS_API_KEY` / `VITE_PDKS_API_KEY`: Sabit duvar QR güvenlik anahtarı
- `ADMIN_DEFAULT_PASSWORD`: İlk kurulumdaki yönetici şifresi *(yalnızca sunucuda okunur; eski `VITE_ADMIN_DEFAULT_PASSWORD` artık kullanılmaz)*
- `DEMO_STAFF_PASSWORD`: Demo personel hesaplarının ilk şifresi *(varsayılan `123456`, ilk girişte değiştirilmesi zorunlu)*
- `KIOSK_LOCK_PASSWORD`: İlk kurulumdaki kiosk kilit PIN'i *(sonra yönetici panelinden değiştirilir)*
- `SUPER_ADMIN_SESSION_SECRET`: Oturum imzalama anahtarı *(önerilir; verilmezse `data/.session-secret` dosyasında otomatik oluşturulur)*
- `SELFIE_RETENTION_DAYS`: Selfie'lerin saklanma süresi, gün *(varsayılan `90`)*
- `PDKS_DATA_DIR`: Veri klasörü *(varsayılan `data/`)*
- `SUPER_ADMIN_USER` & `SUPER_ADMIN_PASS`: Gizli Süper Yönetici giriş bilgileri *(opsiyonel)*
- `VITE_FIREBASE_*`: Kurumsal logo ve tema bulut senkronizasyonu için Firebase ayarları *(opsiyonel)*

### 4. Geliştirme Ortamında Başlatma
```bash
npm run dev
```
Uygulama `http://localhost:3000` adresinde hem API sunucusu hem de Vite arayüzü ile birlikte çalışmaya başlar.

### 5. Üretim (Production) Derlemesi
```bash
npm run build
npm start
```

### 6. Testler
```bash
npm run lint
npm run test:geofence
```
`test:geofence`, geçici bir veri klasörüyle sunucuyu başlatıp konum, QR, selfie, KVKK, şifre ve yetki kurallarını uçtan uca doğrular (konum dışından yapılan isteklerin reddedilmesi dahil).

---

## Varsayılan Demo Hesapları

Sistem ilk kez başlatıldığında aşağıdaki örnek hesaplar otomatik olarak oluşturulur. Varsayılan şifreler zayıf olduğundan **ilk girişte şifre değiştirme zorunludur**. Canlı kullanımdan önce demo hesapları kapatın veya şifrelerini değiştirin:

| Rol | Kullanıcı Adı | Varsayılan Şifre | Erişim Kapsamı |
| :--- | :--- | :--- | :--- |
| **İK Yöneticisi** | `admin` | `ADMIN_DEFAULT_PASSWORD` *(yoksa `123456`)* | Canlı pano, personel, kayıtlar, vardiya, raporlar, logo ve duvar QR |
| **Birim Amiri** | `birim.amiri` | `123456` | Sorumlu olduğu personellerin vardiya takvimi, kiosk ve mobil portal |
| **Personel** | `personel1` | `123456` | Mobil QR okutma, mola, izin/fazla mesai talebi ve dijital kart |
| **Turnike Görevlisi** | `guvenlik` | `123456` | Kiosk terminali ve mobil portal |

---

## Temel API Uç Noktaları

- `GET /api/health` — Sunucu sağlık ve sürüm kontrolü
- `GET /api/events` — Çoklu cihaz canlı senkronizasyon için SSE akışı
- `GET / POST /api/db/sync` — Veritabanı durum eşitleme
- `POST /api/auth/login` — Kullanıcı adı ve şifre doğrulama
- `POST /api/scan` — Kiosk ve mobil QR giriş/çıkış/mola kaydı işleme
- `GET / POST /api/employees` & `POST /api/employees/:id/archive` — Personel yönetimi ve arşivleme
- `GET / POST /api/company/wall-qr` — Sabit duvar QR ve GPS geofence ayarları
- `GET /api/company/wall-qr/live` & `POST /api/company/wall-qr/rotate` — Dönen QR kodu ve anahtar yenileme
- `POST /api/attendance/mobile-punch` — Konum (ve selfie) doğrulamalı mobil giriş/çıkış/mola
- `GET /api/attendance/location-audit` — Reddedilen konum denemelerinin denetim kaydı
- `GET /api/selfies/:file` — Yetkili kullanıcılar için selfie görüntüleme
- `GET /api/kvkk/status`, `POST /api/kvkk/ack`, `GET /api/kvkk/acks`, `GET / POST /api/kvkk/retention` — KVKK onayları ve kayıt saklama süresi
- `POST /api/auth/change-password` & `POST /api/accounts/:id/reset-password` — Şifre değiştirme ve sıfırlama
- `POST /api/kiosk/verify-pin` — Kiosk kilidinin sunucuda doğrulanması

---

## Canlıya Almadan Önce

1. `docs/KVKK-aydinlatma-metni.md` içindeki `[ … ]` alanlarını şirket bilgileriyle doldurun.
2. Yönetici panelinden gerçek şirket konumunu ve yarıçapı belirleyin, duvar QR'ını yenileyip yazdırın.
3. `.env` içinde `SUPER_ADMIN_SESSION_SECRET` ve güçlü bir `ADMIN_DEFAULT_PASSWORD` tanımlayın.
4. Kiosk PIN'ini yönetici panelinden belirleyin.
5. Konum ve kamerayı binada gerçek telefonlarla deneyin (GPS doğruluğu iç mekânda düşebilir).
