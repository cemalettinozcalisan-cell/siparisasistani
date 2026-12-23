# Canlıya Geçiş Notları

> Son güncelleme: 23.12.2026  
> Amaç: Test sırasında açık bıraktığımız bayrakları ve canlıya geçerken değiştirilecek/kapatılacak ayarları tek yerde tutmak.

## 1. Test Modu Ayarları (canlıda kapatılacak)

- [ ] `TEST_FORCE_BIRTHDAY_ON_NEW_SESSION=true`
  - Testte kayıtlı müşteriye bile doğum günü sorulur.
  - IBAN/dekont siparişleri dahil tüm metin akışlarında geçerlidir.
  - **Canlıda `false` yapılacak.**
- [ ] `TEXT_TEST_RESET_NO_MEMORY=true`
  - Testte “Yeni oturum / yeni sipariş” komutu müşteri hafızasını atlar; isim/adres/telefon baştan sorulur.
  - **Canlıda `false` yapılacak.**
- [ ] `NODE_ENV=production`
- [ ] `INSTAGRAM_TEST_SECRET` canlıda kullanılmayacak; kaldırılacak/rotasyona sokulacak.

### Test müşterisi notu

- Testlerde aynı WhatsApp numarası (`905414266660`) kullanıldığı için siparişler kayıtlı `Bekir Lafçı` müşterisine bağlanıyor (`birth_date: 1981-09-04`).
- Sipariş üzerindeki isim (ör. Tolgahan Yılmaz, Rıza Çamözü) yeni müşteri kaydı oluşturmaz; sadece sipariş snapshot’ıdır.
- Yeni müşteri testi için farklı telefon numarası kullanılmalı veya test müşterisinin doğum günü temizlenmelidir.

## 2. Fatura Ayarları

- Panelde **Ayarlar → Fatura & Vergi → AI Fatura Davranışı** = `Sadece müşteri kurumsal/fatura talep ederse sor` (`on_request`) seçili kalacak.
- “Kurumsal Müşteri Zorunlu Alanları” toggle’ı panelden kaldırıldı; backend tarafından okunmuyor. DB’deki `invoice_company_required` kolonuna dokunulmayacak.
- Fatura yalnızca müşteri açıkça kurumsal/işletme/ticari/şirket/fatura/e-fatura/e-arşiv/vergi mükellefiyim derse toplanır; tetiklendiğinde ünvan, vergi no/TCKN ve vergi dairesi zorunludur.

## 3. WhatsApp ve SMS Ödeme Bilgisi

- WhatsApp otomatik gönderim için Meta onaylı **utility** şablonu gerekir:
  - `phone_payment_info` → 8 değişken: ad, sipariş no, ürünler, toplam, IBAN, banka, hesap sahibi, açıklama.
  - `payment_info` → 3 değişken: ad, toplam, IBAN.
- Şu an DB’de onaylı şablon yoksa WhatsApp denemesi başarısız olur ve SMS + `wa.me` fallback devreye girer.
- SMS fallback için `VERIMOR_SMS_HEADER` tanımlı olmalı. Tanımlı değilse SMS de başarısız olur; iki kanal da başarısızsa müşteriye hata söylenmez, panel + AI Çalışan sesli acil bildirimi esnafa gider.
- WhatsApp grup bildirimi için grup yapılandırması tamamlanmalı; loglarda `WHATSAPP_GROUP_NOT_CONFIGURED` görülürse grup bildirimi gitmiyordur.

## 4. Telefon / LiveKit / TTS-STT

- STT fallback kapalı; Deepgram `language: tr`, `detectLanguage: false`. Telefon çok dil ve ses karışması/adres değişikliği konusu ayrı faza bırakıldı; canlı geçişte dokunulmayacak.
- TTS fallback zinciri: Fish paid → Fish `s2.1-pro-free` → OpenAI TTS. Fish 402/401/429 ve kredi durumu izlenmeli.
- Pipeline `apps/livekit-agent-pipeline`; mevcut watchdog yapısı korunuyor. Canlıda tercihen derlenmiş JS ile ve yeterli worker sayısıyla çalıştırılmalı.
- Telefon hattı ve sipariş akışı değişikliklerinden sonra mutlaka telefon smoke testi yapılmalı.

## 5. Oturum Pencereleri ve Kanal Ayarları

- `WHATSAPP_SESSION_WINDOW_MINUTES=10080` doğrulanmalı.
- `INSTAGRAM_SESSION_WINDOW_MINUTES=10080` doğrulanmalı.
- `INSTAGRAM_POLLING_ENABLED`: webhook stabilse kapatılabilir; açık kalacaksa 10 saniyelik gecikme ve yedek davranış bilinmeli.

## 6. Güvenlik, Yedek ve İzleme

- `BACKUP_AUTO_ENABLED=true` ve yedek anahtarı tanımlı olmalı.
- `SENTRY_DSN` tanımlı olmalı; hata izleme aktif edilmeli.
- `API_URL` / `CORS_ORIGIN` gerçek alan adlarına ayarlanmalı.
- Test siparişleri, test oturumları, test müşterileri ve test secret’ları canlı öncesi temizlenmeli.
- Ayrıntılı kontrol listesi: `docs/canliya-gecis-kontrol-listesi.md`
- Kapsamlı geçiş adımları: `docs/canliya-gecis-gerekli-adimlar.md`

## 7. Son Kontrol (canlı öncesi)

- [ ] `TEST_FORCE_BIRTHDAY_ON_NEW_SESSION=false`
- [ ] `TEXT_TEST_RESET_NO_MEMORY=false`
- [ ] `NODE_ENV=production`
- [ ] WhatsApp utility şablonu onaylı
- [ ] `VERIMOR_SMS_HEADER` tanımlı
- [ ] Fatura davranışı `on_request`
- [ ] Test verileri temizlendi
- [ ] API health `200`, web ayakta, pipeline worker LiveKit’e kayıtlı
- [ ] WhatsApp + Instagram + telefon smoke testleri tamamlandı
