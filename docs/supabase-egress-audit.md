# Supabase Egress Audit

Tarih: 2026-11-30  
Durum: Test aşaması; yeni temiz test projesi aktif.  
Local Supabase test ortamı, telefon/WhatsApp uçtan uca testleri için yeterli olmadığından kullanılmadı.

> 1 Aralık 2026: Yeni test projesi `rezrftdjdkxpucfctpnw` üzerinde şema kuruldu; minimum tenant/user/settings/7 ürün ve `api_keys` aktarıldı. Eski proje rollback için korunuyor, aktif kullanılmıyor.

## 1. Özet

Supabase projesi egress kotası nedeniyle kısıtlı:

```text
exceed_egress_quota. The project owner must upgrade their plan or remove spend caps to restore service.
```

Bilinen kullanım: **6.269 / 5 GB**. Bu nedenle API sağlığı `degraded`, Supabase durumu `error`.

Bu auditte üç ana konu ele alındı:

1. Orders sayfasındaki sonsuz istek döngüsü.
2. Tenant izolasyonu ve yetkisiz erişim riskleri.
3. Otomatik yedekleme ve background sorgularının egress etkisi.

Gerçek egress azalması, Supabase tekrar açılmadan ve başarılı sorgular ölçülmeden iddia edilmemelidir.

## 2. Orders sonsuz döngüsü

### Bulgu

`apps/web/src/app/orders/page.tsx` içinde `loadOrders`, `prevIds` state'ine bağlıydı. Her istek `setPrevIds(...)` çağırıyor, bu da `loadOrders` callback'ini yeniden oluşturuyor ve effect'i tekrar çalıştırıyordu.

Kanıt:

- Egress logunda 15.359 satırın **10.769'u** `/api/orders-list`.
- İstekler 60–70 ms aralıkla geliyordu.
- `background` 4.555, `/api/ai-employee` 31, `/api/health` 4 istek.

### Uygulanan düzeltme

- `prevIds` state kaldırıldı.
- `prevIdsRef` kullanılıyor.
- `inFlightRef` ile aynı anda ikinci istek engellendi.
- Polling yalnızca sekme görünürken çalışıyor.
- Sekme görünür olduğunda tek yenileme yapılıyor.
- Interval, `data-refresh` ve `visibilitychange` temizliği korundu.

### Beklenen sonuç

- İlk açılışta 1 istek.
- 60 saniyede 1 istek.
- Filtre değişiminde 1 istek.
- Sekme gizliyken polling yok.
- 60–70 ms'lik tekrar yok.

### Doğrulama durumu

Build başarılı. Canlı ağ testi Supabase açıldıktan sonra yapılmalı.

## 3. Tenant güvenliği

### Kritik bulgular

- `HealthController` guardsızdı.
- `/health/:tenantId` herkes tarafından çağrılabiliyordu.
- Health içindeki `order_items` sorgusu tüm tenant'ların kalemlerini çekiyordu.
- `ConversationsController` guardsızdı.
- `conversations/detail` içindeki `call_recordings` yalnızca `session_id` ile çekiliyordu.
- `POST /conversations/seed` guardsızdı.
- `OrderItemsController` guardsızdı; `/api/order-items/:orderId` başka tenant'ın kalemlerini döndürebiliyordu.
- `order_items` tablosunda `tenant_id` yok. RLS `order_id` üzerinden çalışıyor; service_role RLS'i bypass ettiği için açık filtre şart.
- `ConversationsService` içindeki `orders` sorgusunda tenant filtresi yoktu.
- `health` ve `calls` sayfaları auth header göndermiyordu.

### Uygulanan düzeltmeler

- `HealthController`:
  - `TenantGuard` eklendi.
  - `/health/:tenantId` için `owner/manager/staff` rolü istendi.
  - `order_items` sorgusu `orders!inner(tenant_id)` ile sınırlandı.
  - `/health` sistem endpoint'i public kaldı.
- `ConversationsController`:
  - `TenantGuard` eklendi.
  - `list` ve `detail` için rol kontrolü.
  - `seed` yalnızca owner.
  - `call_recordings` sorgusuna `tenant_id` filtresi.
- `OrderItemsController`:
  - `TenantGuard` ve rol kontrolü.
  - Önce siparişin oturumdaki tenant'a ait olduğu doğrulanıyor.
  - Ait değilse boş dizi dönüyor.
- `ConversationsService`:
  - Sipariş sorgusuna tenant filtresi.
- Web:
  - `health/page.tsx` ve `calls/page.tsx` auth header gönderiyor.
  - `orders/page.tsx` zaten auth header gönderiyordu.

### Doğrulama durumu

- API ve web build başarılı.
- Canlı çapraz tenant testi Supabase açıldıktan sonra yapılmalı:
  - Token yok → 401.
  - Tenant A token + Tenant B ID → 403.
  - Tenant A + kendi ID → 200.
  - `order-items` çapraz tenant → boş/403.
- `orders!inner(tenant_id)` embedded filtresi canlı PostgREST üzerinde ayrıca doğrulanmalı. Desteklenmezse tenant order ID'leriyle filtreleme yedeği kullanılmalı.

## 4. Backup

### Ne yedekleniyor?

`BackupService` uygulama verisini günlük olarak 31 tablodan okuyor:

- Tenant, kullanıcı, müşteri, sipariş, sipariş kalemi, ürün
- Conversation sessions, call recordings, AI audit logs
- WhatsApp/Instagram mesajları
- Ayarlar, kampanyalar, abonelikler, API anahtarları vb.

Yedek:

- Tüm tenant'ları kapsıyor.
- AES-256-CBC ile şifreli JSON olarak `apps/api/backups` altına yazılıyor.
- Supabase şemasını, function/trigger/RLS politikalarını, extension'ları ve storage dosyalarını içermiyor.
- `storage_files` yalnızca recording URL metinlerini içeriyor; MP3 dosyaları indirilmiyor.
- `ai_voice_notifications` ve `recovery_logs` tabloları kapsam dışında.

### Egress etkisi

- Backup Supabase'e yazmıyor; Supabase DB/storage boyutunu büyütmüyor.
- Sadece veri okuyor; **Supabase egress** ve local disk tüketiyor.
- Son gerçek yedekler 58–70 MB/gün; 30 günde yaklaşık 1,7–2,1 GB.
- 28–30 Kasım yedekleri 3,5 KB; kota nedeniyle başarısız/boş.

### Uygulanan karar

- Testte otomatik günlük backup kapatıldı:
  - `BACKUP_AUTO_ENABLED !== 'true'` ise cron çalışmıyor.
  - Varsayılan davranış: **kapalı**.
- Manuel `runBackup()` korunuyor.
- Mevcut yedek dosyaları silinmedi.
- Canlıda tekrar açılacak.

### Canlı politika önerisi

- Çekirdek veri: günlük yedek.
- Ağır tablolar (`ai_audit_logs`, conversation/messages, `call_recordings`): haftalık yedek.
- Saklama: 14 gün.
- Ses dosyaları: ayrı storage/retention politikası.
- Canlıya geçmeden önce ayrı hedefe restore testi.

Not: 14 günde bir yedek almak, 14 güne kadar veri kaybı demektir. 14 gün, **saklama süresi** olmalı; çekirdek veri günlük alınmalı.

## 5. Background sorguları

### İncelenenler

- `alert-router`: her 2 saniyede `admin_alert_settings` sorgusu.
- `outbound-worker`: 15 saniyede iki kuyruk sorgusu.
- `followup`: 60 saniyede global `tenant_settings` sorgusu.
- `backup`: günlük 31 tablo tam okuma.
- `cargo-tracking`: 15 dakikada bir.
- `channel-health`: 5/30 dakika.
- `sales-engine`: 5/15/30 dakika, saatlik ve günlük.
- `kvkk`, Instagram token refresh, recordings cleanup: günlük 03:00.
- `saas`: aylık.

### Uygulanan ölçüm etiketleri

- `alert-router`
- `outbound-worker`
- `followup`
- `backup`

Diğer cron'lar şu an `background` olarak görünür; ölçüm sonrası job adları genişletilmeli.

### Henüz yapılmayanlar

- `alert-router` için settings cache. Plan: ölçüm sonrası 30 saniye cache; 2 saniyelik çalışma korunacak.
- Diğer cron'ların job etiketleri.
- Sorgu sayısı ve tekrar tarama analizi.

## 6. Ölçüm katmanı

### Mevcut durum

- `db.from(...)` ölçülüyor.
- Artık `rpc` ve `storage` de ölçülüyor.
- Log alanları:
  - endpoint, method
  - scope, job, tenant, requestId
  - table, operation, rows, bytes
  - ms, ok, error
- Byte, JSON veri boyutu veya Blob/ArrayBuffer boyutu; gerçek HTTP faturalandırma değeri değil.

### `egress:top` geliştirmeleri

- Toplam byte/istek/hata/başarı oranı.
- Endpoint ve tablo bazında:
  - istek, başarı, hata
  - toplam/maksimum byte
  - ortalama/maksimum ms
- Scope, tenant ve background job dağılımı.
- En çok hata veren tablolar.

### Bilinen sınırlar

- Web Supabase client (`apps/web/src/lib/supabase.ts`) kullanılmıyor; ölçüm kapsamı dışında.
- Backup restore'un ayrı `createClient` çağrısı ölçülmüyor.
- Doğrudan REST, auth ve edge trafiği kapsam dışı.
- Gerçek HTTP header/compression egress'i ölçülmüyor.
- Kota nedeniyle mevcut loglarda `rows=0`, `bytes=0`; gerçek ölçüm değil.

## 7. Doğrulama

Başarılı:

- `pnpm --filter @siparis/api build`
- `pnpm --filter @siparis/web build`
- API yeniden başlatıldı; `/api/health` 200 döndü (`degraded`, Supabase kotası nedeniyle `error`).
- Guard testleri:
  - `/api/health/:tenantId` token yok → 401
  - `/api/conversations/:tenantId` token yok → 401
  - `/api/conversations/detail/...` token yok → 401
  - `/api/order-items/:orderId` token yok → 401
- Yeni egress log alanları doğrulandı: `scope`, `job`, `tenant`, `requestId`.
- `background:alert-router` ve `background:outbound-worker` job etiketleri logda göründü.
- `pnpm egress:top` yeni rapor formatıyla çalıştı; kota nedeniyle tüm kayıtlar `ok=false`, `bytes=0`.
- Web yeniden başlatıldı; yeni build servis ediliyor.

Lint:

- API `eslint` binary bulunamadı.
- Web `next lint` ESLint yapılandırması istiyor.
- Bu nedenle lint doğrulaması yapılamadı; build/typecheck geçti.

Bekleyen:

- Açık eski panel sekmeleri yeni JS'i almak için hard refresh yapmalı; aksi halde eski sayfa döngüyü sürdürür.
- Supabase açıldıktan sonra orders ağ testi.
- Çapraz tenant testleri.
- `orders!inner(tenant_id)` canlı doğrulaması.
- 2 dakikalık `egress:top` ölçümü.
- Backup kapalıyken backup kaydı oluşmadığının doğrulanması.
- Telefon/WhatsApp gerçek uçtan uca testleri.

## 8. Sonraki adımlar

1. Supabase kotası açılsın veya Pro/test projesi kullanılsın.
2. Orders sayfasında tek istek doğrulansın.
3. Tenant çapraz erişim testleri yapılsın.
4. `egress:top` ile 2 dakikalık gerçek ölçüm alınsın.
5. `alert-router` cache kararı ölçüme göre verilsin.
6. Backup canlı politikası: çekirdek günlük + ağır haftalık + 14 gün saklama.
7. Canlıya geçmeden restore testi yapılsın.

## 9. Değişen dosyalar

- `apps/web/src/app/orders/page.tsx`
- `apps/web/src/app/health/page.tsx`
- `apps/web/src/app/calls/page.tsx`
- `apps/api/src/health/health.controller.ts`
- `apps/api/src/conversations/conversations.controller.ts`
- `apps/api/src/conversations/conversations.service.ts`
- `apps/api/src/order-items/order-items.controller.ts`
- `apps/api/src/auth/tenant.guard.ts`
- `apps/api/src/backup/backup.service.ts`
- `apps/api/src/alert/alert-router.service.ts`
- `apps/api/src/messages/outbound.worker.ts`
- `apps/api/src/followup/followup.service.ts`
- `apps/api/src/common/egress-context.ts`
- `apps/api/src/common/egress-context.middleware.ts`
- `apps/api/src/common/supabase-egress.ts`
- `apps/api/.env.example`
- `.env.production.example`
- `scripts/egress-top.js`
- `docs/supabase-egress-audit.md`
