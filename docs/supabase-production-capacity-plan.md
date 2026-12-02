# Supabase Üretim Kapasite ve Egress Planı

Son güncelleme: 30 Kasım 2026

## 1. Amaç

Bu doküman, SiparişAsistanı'nın test ortamından canlıya geçerken Supabase kapasitesini, tenant yapısını, egress risklerini, ses kaydı saklama politikasını ve ölçüm/optimizasyon adımlarını tanımlar.

Varsayımlar:

- Aynı anda 30–50 esnaf kullanacak.
- Esnaf panelleri aynı anda açık olabilecek.
- Ses kayıtları 14 gün saklanacak.
- Canlıya geçişte ücretli Supabase planı kullanılacak.
- Şu an yeni Supabase projesine geçiş yapılmayacak.

## 2. Temel Karar: Tek Supabase, Çok Tenant

Doğru yapı:

- Tek Supabase projesi
- Her esnaf için `tenant_id`
- Tüm tenant verileri aynı veritabanında, `tenant_id` ile ayrıştırılmış
- Esnaf başına ayrı Supabase projesi yok

Neden:

- 30–50 ayrı proje; migration, yedek, izleme ve operasyon yükü oluşturur.
- Her proje ayrı compute ve yönetim maliyeti getirir.
- Mevcut uygulama tek `SUPABASE_URL` ve service key ile çalışacak şekilde tasarlanmıştır.
- Tenant bazlı ayrıştırma zaten `tenant_id` üzerinden yapılmaktadır.

Kurallar:

- Backend service key kullandığı için RLS'yi bypass eder; her sorguda `tenant_id` filtresi zorunludur.
- Web doğrudan Supabase'e erişiyorsa RLS politikaları zorunludur.
- Bir esnafın verisi başka esnafın sorgusuna karışmamalıdır.
- İleride kurumsal müşteri özel veritabanı isterse ayrı proje istisna olarak değerlendirilebilir; varsayılan mimari bu değildir.

## 3. Plan Limitleri ve Kapasite

Supabase limitleri plana ve tarihe göre değişebilir; canlıya geçişten önce panelden tekrar doğrulanmalıdır.

| Metrik | Free | Pro (başlangıç) |
|---|---:|---:|
| Egress | 5 GB | 250 GB |
| Cached egress | 5 GB | 250 GB |
| Veritabanı disk | 500 MB | 8 GB / proje |
| Dosya storage | 1 GB | 100 GB |
| MAU | 50.000 | 100.000 |
| Yedek | Yok | Günlük, 7 gün |
| Proje uyku | 1 hafta hareketsizlikte | Yok |

30–50 esnaf için kabaca:

| Esnaf | Egress / esnaf | DB / esnaf | Storage / esnaf |
|---:|---:|---:|---:|
| 30 | ~8,3 GB | ~273 MB | ~3,3 GB |
| 50 | ~5 GB | ~164 MB | ~2 GB |

Yorum:

- 8 GB DB çoğu senaryoda yeterli olabilir; audit/transcript uzun saklanırsa büyür.
- 100 GB storage, 14 günlük ses kayıtları ve yoğun aramalarda sınıra yaklaşabilir.
- Asıl risk egress'tir.
- Optimizasyonsuz 50 esnaf 250 GB'ı aşabilir.
- Hedef, esnaf başına aylık 1–3 GB egress olmalıdır.

## 4. Egress Riskleri

Başlıca kaynaklar:

- Açık panel sayfalarının sık polling yapması
- Sipariş listesinin kalemlerle birlikte çekilmesi
- Büyük `conversation_sessions.messages` ve `session_data` cevapları
- `ai_audit_logs` içindeki `system_prompt`, `raw_response`, `parsed_json`
- Dashboard'un tüm siparişleri çekmesi
- Ses dosyalarının storage üzerinden dinlenmesi
- Çok sayıda eşzamanlı panel
- Aynı anda açık ama görünmeyen sekmelerin polling'e devam etmesi

## 5. Egress Ölçümü

Uygulamaya eklenen ölçüm katmanı her Supabase sorgusu için şunları dosyaya yazar:

- endpoint
- tablo
- işlem
- satır sayısı
- yaklaşık response byte
- süre
- hata durumu

Log dosyası:

`apps/api/supabase-egress.log`

Rapor:

```bash
npm run egress:top
```

Kurallar:

- Ölçüm DB'ye yazılmaz; egress üretmemesi için dosyaya yazılır.
- `SUPABASE_EGRESS_METRICS=false` ile kapatılabilir.
- Log dosyası düzenli aralıklarla arşivlenmeli/temizlenmelidir.
- Supabase Dashboard'daki API Gateway, Storage, Realtime ve PgBouncer değerleri ayrıca izlenmelidir.

## 6. Egress Azaltma Kuralları

### Panel

- Polling yalnızca sekme görünürken çalışmalı.
- SSE `data-refresh` çalışırken polling aralığı uzun olmalı.
- Siparişler sayfası:
  - Varsayılan limit: 100
  - Sayfa yenileme: 60 saniye
  - Liste kalemleri: yok; detay açılınca yükle
- Çağrılar sayfası:
  - Varsayılan limit: 50
  - Sayfa yenileme: 30 saniye
- Dashboard:
  - Yalnızca görünürken yenile
  - Tenant bazlı kısa süreli cache (10–30 saniye)
  - Büyük listeler için özet endpoint kullan
- Sesli bildirim polling'i düşük maliyetli tutulmalı.

### Backend

- Sipariş listesi maksimum limit: 500
- Görüşme listesi maksimum limit: 100
- `select('*')` yerine gerekli kolonlar
- `messages`, `session_data`, `raw_response` gibi büyük alanlar liste endpoint'lerinde dönmemeli
- Detay/transcript parça parça veya limitli yüklenmeli
- Tenant bazlı cache ve rate limit değerlendirilmeli

### Storage

- Ses kayıtları 14 gün sonra silinmeli.
- Storage %80'e yaklaşırsa ses dosyaları R2/S3'e taşınmalı.
- Ses kayıtları CDN/cached egress ile sunulmalı.
- Kayıt bitrate'i ve formatı optimize edilmeli.

## 7. Retention Politikası

| Veri | Öneri |
|---|---|
| Ses kaydı | 14 gün |
| Transcript | 90–180 gün |
| AI audit | 180–365 gün |
| WhatsApp/Instagram mesajları | 90–180 gün |
| Aktivite logları | 180–365 gün |

Mevcut sistemde ses kaydı için varsayılan 15 gün, KVKK temizliğinde ayrıca 90 gün varsayılanı bulunmaktadır. Canlıya geçişte bu iki mekanizma birleştirilmeli ve tüm tenantlarda 14 gün olacak şekilde açıkça ayarlanmalıdır.

Not: Transcript/audit/message süreleri işletme ve KVKK ihtiyacına göre ayrıca onaylanmalıdır.

## 8. Eşzamanlı Panel ve Realtime

30–50 panel aynı anda açıksa:

- SSE bağlantı sayısı izlenmeli.
- SSE çalışmayan durumlarda polling devreye girer.
- Polling görünür sekme kontrolü olmadan çalışmamalı.
- Aynı tenant için dashboard/orders cevabı cache'lenmeli.
- 50 panelin aynı anda tüm listeleri yenilemesi engellenmeli.
- Yoğun saatlerde API hata oranı ve gecikme izlenmeli.

Supabase Realtime kullanılıyorsa Pro'daki eşzamanlı bağlantı limiti ayrıca doğrulanmalıdır. Uygulamanın kendi SSE/EventSource yapısı kullanılıyorsa yük API sunucusundadır.

## 9. Güvenlik ve Tenant İzolasyonu

- Her sorguda `tenant_id` zorunlu.
- Service key yalnızca backend'de; web'de asla service key kullanılmamalı.
- Web doğrudan Supabase kullanıyorsa RLS açık olmalı.
- Tenant değiştirme yetkisi role/tenant guard ile korunmalı.
- Admin ve owner rolleri ayrı denetlenmeli.
- Egress ve hata loglarında kişisel veri bulunmamalı.

## 10. Pilot ve Yük Testi

Canlıya geçmeden önce:

1. 5–10 esnafla pilot başlat.
2. Egress top 5 endpointini ölç.
3. Esnaf başına günlük egress, DB büyümesi ve storage büyümesini kaydet.
4. 50 panelin aynı anda açık olduğu yük testi yap.
5. SSE bağlantı sayısı ve API gecikmesini ölç.
6. Hata oranı, timeout ve Supabase bağlantı sayısını izle.
7. 14 günlük ses kaydı sonrası storage projeksiyonunu çıkar.
8. Sonuçlar kabul eşiklerini geçerse 30–50 esnafa çık.

Önerilen kabul eşikleri:

- Esnaf başına aylık egress: hedef ≤3 GB
- DB kullanımı: Pro limitinin %60'ının altında
- Storage: Pro limitinin %70'inin altında
- API hata oranı: <%1
- Supabase gecikmesi: kabul edilebilir seviyede
- Ses kaydı 14 günlük projeksiyonu: 100 GB altında

## 11. Canlıya Geçiş Kontrol Listesi

- [ ] Supabase Pro plana geçildi
- [ ] Compute seviyesi ihtiyaca göre seçildi
- [ ] Yeni proje/mevcut proje kararı verildi
- [ ] Şema migration ve veri taşıma planı hazır
- [ ] Yedek alındı ve geri yükleme test edildi
- [ ] RLS ve tenant izolasyonu doğrulandı
- [ ] Ses kaydı retention 14 gün yapıldı
- [ ] Transcript/audit/message retention onaylandı
- [ ] Egress ölçüm katmanı açık
- [ ] Top 5 endpoint raporu çıkarıldı
- [ ] Polling/cache optimizasyonları uygulandı
- [ ] 5–10 esnafla pilot yapıldı
- [ ] 50 eşzamanlı panel yük testi yapıldı
- [ ] Egress/storage alarm eşikleri kuruldu
- [ ] R2/S3 taşıma kararı verildi
- [ ] Canlıya geçiş onayı verildi

## 12. Maliyet Notları

- Pro plan başlangıç: 25 USD/ay
- Pro'da ilk proje ve Micro compute için 10 USD compute kredisi bulunur.
- Egress 250 GB üzerinde: 0,09 USD/GB
- Cached egress 250 GB üzerinde: 0,03 USD/GB
- Storage 100 GB üzerinde: 0,0213 USD/GB
- Ek proje gerekmiyorsa tek proje maliyeti en düşük ve en yönetilebilir seçenektir.

## 13. Açık Kararlar

- Transcript/audit/message retention süreleri ne olacak?
- Ses kayıtları Supabase Storage'da mı kalacak, R2/S3'e mi taşınacak?
- Pro compute Micro mu, Small mı başlanacak?
- 50 panelin tamamı aynı anda mı görünür olacak, yoksa arka plan sekmeleri olacak mı?
- Esnaf başına egress/istek kotası uygulanacak mı?
- Pilot için hangi 5–10 esnaf seçilecek?

## 14. İlgili Dosyalar

- `apps/api/src/common/supabase.client.ts`
- `apps/api/src/common/supabase-egress.ts`
- `apps/api/src/common/egress-context.ts`
- `apps/api/src/common/egress-context.middleware.ts`
- `scripts/egress-top.js`
- `apps/api/src/orders-list/orders-list.controller.ts`
- `apps/api/src/conversations/conversations.controller.ts`
- `apps/web/src/app/orders/page.tsx`
- `apps/web/src/app/calls/page.tsx`
- `apps/api/src/kvkk/kvkk.service.ts`
- `apps/api/src/order-ai/order-ai-tools.service.ts`

## 15. Sonuç

- Tek Supabase / çok tenant yapısı korunacak.
- Canlıya geçişte Pro plan kullanılacak.
- 30–50 esnaf için önce pilot ve egress ölçümü yapılacak.
- 14 günlük ses kaydı için retention ve storage planı uygulanacak.
- Egress optimizasyonu tamamlanmadan 50 esnafa doğrudan geçilmeyecek.
- Esnaf başına ayrı Supabase açılmayacak.
