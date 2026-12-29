# Canlıya Geçiş Kontrol Listesi

Bu dosya canlıya geçişten önce baştan sona kontrol edilir. Her madde tamamlanmadan canlı trafik açılmaz.

## 1. Test ve Ortam Ayarları

- [ ] `TEXT_TEST_RESET_NO_MEMORY=false`
- [ ] `TEST_FORCE_BIRTHDAY_ON_NEW_SESSION=false`
- [ ] `NODE_ENV=production`
- [ ] `API_URL` ve `CORS_ORIGIN` gerçek alan adlarına ayarlandı
- [ ] Test amaçlı secret ve anahtarlar kaldırıldı/rotasyona uğratıldı
- [ ] `INSTAGRAM_TEST_SECRET` canlıda kullanılmıyor
- [ ] `.env` dosyaları git'e eklenmedi
- [ ] `BACKUP_AUTO_ENABLED=true` ve yedek anahtarı tanımlı
- [ ] `SENTRY_DSN` tanımlı; hata izleme aktif

## 2. Supabase ve Veritabanı

- [ ] Production Supabase URL ve service-role key doğru
- [ ] Veritabanı yedeği alındı; geri dönüş adımı test edildi
- [ ] Migration `database/090_product_content_storage.sql` dahil tüm migration'lar uygulandı
- [ ] `products.ingredients`, `products.storage_note` ve `tenant_settings.storage_instructions` alanları kontrol edildi
- [ ] RLS/erişim yetkileri gözden geçirildi
- [ ] Test siparişleri, test oturumları ve mükerrer kayıtlar temizlendi
- [ ] Mükerrer `26-00075` iptal edildi; oturum `26-00074`'e bağlı
- [ ] `26-00079` ödeme yöntemi `kapida_kart` olarak düzeltildi
- [ ] Canlıya özel test müşterileri/telefonları üretim verisinde bırakılmadı

## 3. WhatsApp

- [ ] Kalıcı System User token kullanılıyor; süreli/geçici user token kullanılmıyor
- [ ] WABA ID, Phone Number ID ve işletme hesabı doğru
- [ ] App, WABA'ya subscribe edildi
- [ ] Webhook callback URL canlı alan adına ayarlandı
- [ ] `WHATSAPP_VERIFY_TOKEN` doğru
- [ ] Mesaj gönderme/alma testi yapıldı
- [ ] "Yazıyor" göstergesi ve kapanış davranışı test edildi
- [ ] Oturum penceresi `WHATSAPP_SESSION_WINDOW_MINUTES=10080` (7 gün) olarak doğrulandı
- [ ] Test numarası izin listesi/limitleri kontrol edildi

## 4. Instagram

- [ ] Instagram page token geçerli ve süresi kontrol edildi
- [ ] Instagram webhook alanları ve callback URL doğru
- [ ] Instagram app/page bağlantısı doğru
- [ ] `INSTAGRAM_SESSION_WINDOW_MINUTES=10080` doğrulandı
- [ ] `INSTAGRAM_POLLING_ENABLED` kararı verildi
  - Webhook stabil ise polling kapatılabilir.
  - Polling açık kalacaksa 10 saniyelik gecikme ve yedek davranış bilinmeli.
- [ ] DM gönderme/alma testi yapıldı
- [ ] "Bilmiyorum" adres cevabı ve ek ücret/ödeme akışı test edildi
- [ ] Panelde gerçek Instagram mesajları görünüyor; ham JSON görünmüyor

## 5. Panel ve Sohbet Kaynağı

- [ ] WhatsApp paneli `whatsapp_messages` tablosundan besleniyor
- [ ] Instagram paneli `instagram_messages` tablosundan besleniyor
- [ ] Telefon paneli `ai_audit_logs` fallback'i ile çalışıyor
- [ ] Aynı Instagram sohbeti listede mükerrer görünmüyor
- [ ] Aktif sipariş > Görüşme, gerçek kanal sohbetiyle aynı
- [ ] Görüşme detayında ham JSON görünmüyor
- [ ] Telefon paneli uzun görüşmelerde kesilmiyor (audit limiti kontrol edildi)
- [ ] `Nötr` etiketi `Normal` olarak görünüyor

## 6. Sipariş ve Ödeme

- [ ] Instagram/WhatsApp'da "kapıda kredi kartı" seçimi siparişe `kapida_kart` olarak yazılıyor
- [ ] Özet, sipariş kaydı ve sipariş oluşturuldu mesajı aynı ödeme yöntemini gösteriyor
- [ ] Aynı oturumda mükerrer sipariş oluşmuyor
- [ ] "İyi günler" açık vedaysa oturum kapanıyor
- [ ] "Teşekkürler/yok" taslak varken erken kapanmıyor
- [ ] Aktif sipariş düzenleme:
  - [ ] Ürün ekleme
  - [ ] Ürün değiştirme
  - [ ] Ürün silme
  - [ ] Ödeme yöntemi değiştirme
  - [ ] Toplamın katalog fiyatına göre yeniden hesaplanması
  - [ ] Kargoya verilmiş/teslim edilmiş siparişte düzenlemenin engellenmesi

## 7. Telefon / LiveKit

- [ ] Telefon hattı ve SIP bağlantısı doğru
- [ ] LiveKit agent tek worker olarak çalışıyor
- [ ] `apps/livekit-agent-pipeline` testleri yapıldı
- [ ] CPU/event-loop uyarıları izleniyor
- [ ] Telefon siparişi, not ve kargo sorusu test edildi
- [ ] Telefon koduna/ayarlarına canlı geçiş sırasında gereksiz dokunulmadı
- [ ] TTS/STT sağlayıcı anahtarları ve kotaları kontrol edildi
- [ ] Fish Audio bakiyesi yüklendi / ücretli-ücretsiz model kararı verildi; 402 fallback doğrulandı

## 8. AI ve Dış Servisler

- [ ] DeepSeek/OpenAI/Gemini anahtarları ve kotaları kontrol edildi
- [ ] LiveKit, Deepgram, ElevenLabs/Fish/OpenAI TTS anahtarları doğru
- [ ] DeepSeek gecikmesi tekrar ederse Gemini fallback / `llmTtftMs` karşılaştırması yapıldı
- [ ] AI yanıt gecikmesi kabul edilebilir seviyede
- [ ] Event loop ve EOU metrikleri canlı izlemede takip ediliyor
- [ ] Özet/memnuniyet analizi çalışıyor; varsayılan `Normal` davranışı doğrulandı
- [ ] Sentry ve log seviyesi üretim için ayarlı

## 9. Altyapı ve Güvenlik

- [ ] Quick tunnel yerine kalıcı/named Cloudflare tunnel kullanılıyor
- [ ] HTTPS sertifikası ve alan adları doğru
- [ ] API health endpoint'i `200`
- [ ] Web uygulaması ayakta
- [ ] Rate limit, auth ve tenant izolasyonu kontrol edildi
- [ ] Yedekleme/geri dönüş planı yazılı ve test edildi
- [ ] Sunucu disk/CPU/RAM kapasitesi yeterli

## 10. Canlı Smoke Test

- [ ] WhatsApp: fiyat -> sipariş -> ödeme -> onay -> kapanış
- [ ] WhatsApp: kapanışta "yazıyor" kalmıyor
- [ ] Instagram: fiyat -> adres -> "bilmiyorum" -> telefon -> ödeme -> onay
- [ ] Instagram: kapıda kredi kartı siparişe doğru yazılıyor
- [ ] Instagram: aynı oturumda ikinci sipariş oluşmuyor
- [ ] Instagram: panel sohbeti gerçek DM ile aynı
- [ ] Telefon: sipariş -> ödeme -> onay -> doğum günü -> kapanış
- [ ] Panel: aktif sipariş düzenleme (ürün/ödeme) çalışıyor
- [ ] Panel: ham JSON görünmüyor, mükerrer sohbet yok
- [ ] Tüm testler sonrası canlı loglar ve Sentry kontrol edildi

## Geri Dönüş

- Sorun çıkarsa:
  1. Yeni trafiği durdur.
  2. Son yedeği geri yükle.
  3. Test modu ayarlarını tekrar gözden geçir.
  4. Hatalı deploy'u geri al.
  5. WhatsApp/Instagram webhook callback'lerini doğrula.
