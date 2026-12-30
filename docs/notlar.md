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
- Fish `s2.1-pro` ile `s2.1-pro-free` aynı S2.1 Pro alt modelidir; ücretli sürüm TTFA/DPA garantili, ücretsiz sürüm 0$ ve fair-use olup bu garantiler yoktur. Test aşamasında fallback zinciriyle devam ediliyor; canlıya geçerken Fish bakiyesi yüklenecek / ücretli-ücretsiz model kararı verilecek. Fish dokümanları yeni `s3-pro-free` adını öneriyor; kod şimdilik değiştirilmedi.
- DeepSeek gecikmesi şu an için değiştirilmedi. Tekrar ederse DeepSeek API/network/kota kontrolü, Gemini fallback / `PIPELINE_LLM=gemini` testi ve `llmTtftMs` / `APIConnectionError` karşılaştırması yapılacak.
- `confirm_order` / `set_birthday` sonrası deterministik kısa cevaplar ertelendi; ileride flag ve telefon testiyle değerlendirilecek. Event loop / EOU şu an değiştirilmiyor; tekrarlarsa profil ve ölçüm sonrası ele alınacak.
- Pipeline `apps/livekit-agent-pipeline`; mevcut watchdog yapısı korunuyor. Canlıda tercihen derlenmiş JS ile ve yeterli worker sayısıyla çalıştırılmalı.
- Telefon hattı ve sipariş akışı değişikliklerinden sonra mutlaka telefon smoke testi yapılmalı.
- IVR: aydınlatma metni için `*` (yıldız), sipariş için `1` tuşu kullanılır. `assets/opening.pcm` bu talimatla güncellenmelidir; `IVR_OPENING_AUDIO=true` iken metin değişikliği tek başına yeterli olmaz.
- Metin kanallarında göreli doğum günü ifadeleri (`bugün`, `yarın`, `haftaya salı` vb.) `birth_date` alanına yazılmaz; tam gün/ay/yıl istenir.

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

## 7. WhatsApp Grup Köprüsü (`apps/whatsapp-group-bridge`)

- Meta Cloud API normal WhatsApp gruplarına mesaj gönderemez; bu yüzden ayrı bir WhatsApp Web köprüsü eklendi.
- Köprü `apps/whatsapp-group-bridge` altında; Baileys tabanlıdır ve ayrı bir WhatsApp numarasıyla QR ile bağlanır.
- API tarafı `WHATSAPP_GROUP_API_URL` ve `WHATSAPP_GROUP_API_KEY` ile köprüye bağlanır.
- Köprü endpoint'leri:
  - `POST /send` → `{ tenantId, groupId, message }` (x-api-key gerekli)
  - `POST /pair` → `{ phoneNumber: "905xxxxxxxxx" }` (x-api-key gerekli); QR yerine telefon numarasıyla eşleştirme kodu üretir
  - `GET /health` → bağlantı durumu
  - `GET /groups` → bağlı WhatsApp hesabının grupları (JID + ad)
- Telefon numarasıyla eşleştirme:
  - PowerShell: `Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:3333/pair" -Headers @{ "x-api-key" = "local-dev-group-bridge-key"; "Content-Type" = "application/json" } -Body '{"phoneNumber":"905xxxxxxxxx"}'`
  - Dönen `pairingCode` arkadaşın WhatsApp → Bağlı Cihazlar → Telefon numarasıyla bağla ekranına girilir.
  - QR süresi/Chrome önbelleği sorunu olmadan uzaktan eşleştirme yapılabilir.
- Panelde **Ayarlar → Bildirimler → WhatsApp Grubu** açık olmalı ve `whatsapp_group_id` alanına gerçek grup JID'si yazılmalı (davet linki değil, örn. `120363...@g.us`).
- Köprüyü başlatma: `powershell -ExecutionPolicy Bypass -File .\scripts\run-whatsapp-group-bridge.ps1`
- QR kodu `apps/whatsapp-group-bridge/qr.png` görseli ve `bridge.*.log` dosyasında görünür; ayrı test WhatsApp numarasıyla taranır.
- Köprü `auth/` klasöründe oturum tutar; git'e eklenmez.
- Test grubu oluşturulduktan sonra `/groups` çıktısından JID alınıp panele girilir; test siparişiyle `ai_events` kaydının `sent` olduğu doğrulanır.
- **Risk:** Baileys resmi Meta Cloud API değildir (WhatsApp Web tabanlı). Ana müşteri hattı yerine ayrı numara kullanılmalı; hesap güvenliği ve WhatsApp kullanım kurallarına uyulmalı. Müşteri WhatsApp/Instagram gönderimi bu köprüden etkilenmez.

### Çok esnaflı canlı yapı (canlı öncesi zorunlu)
- Mevcut köprü **tek oturumludur**; yalnızca test/demo içindir. 30 esnaflı canlıda tek köprü hesabı kullanılmaz.
- Canlı hedef: esnaf/tenant başına ayrı WhatsApp oturumu (`auth/<tenantId>/`), panelden kendi QR'ını bağlama, yalnızca kendi gruplarını listeleme ve seçme, çapraz tenant gönderimini engelleme.
- Uygulama planı ve kabul kriterleri: `docs/canliya-gecis-gerekli-adimlar.md` → **13. Çok Esnaflı WhatsApp Grup Köprüsü Planı**.
- Testte arkadaş hesabı köprü hesabı olarak kullanılacaksa:
  - Müşteri siparişi **demo işletme Meta Cloud API numarasına** yazılır.
  - Arkadaşın numarası yalnızca QR ile köprüye bağlanır ve test grubunda üye olur; müşteri siparişi almaz.
  - Demo işletme API numarası normal WhatsApp grubuna eklenmez; gerekmez.
  - Test sonunda arkadaşın cihaz bağlantısı kaldırılır.
- Canlıda her esnaf kendi normal WhatsApp numarasını bağlar; çalışanlar yalnızca gruba eklenir, QR taramaz.

## 8. Son Kontrol (canlı öncesi)

- [ ] `TEST_FORCE_BIRTHDAY_ON_NEW_SESSION=false`
- [ ] `TEXT_TEST_RESET_NO_MEMORY=false`
- [ ] `NODE_ENV=production`
- [ ] WhatsApp utility şablonu onaylı
- [ ] `VERIMOR_SMS_HEADER` tanımlı
- [ ] Fatura davranışı `on_request`
- [ ] Test verileri temizlendi
- [ ] API health `200`, web ayakta, pipeline worker LiveKit’e kayıtlı
- [ ] WhatsApp + Instagram + telefon smoke testleri tamamlandı
- [ ] Çok esnaflı WhatsApp grup köprüsü tamamlandı (tenant başına QR/oturum, grup seçimi, izolasyon)
- [ ] Tek oturumlu test köprüsü canlıda kullanılmayacak; her esnaf kendi hesabıyla bağlanacak

## 9. Kargo Entegrasyonu (Canlıya Geçiş Notları)

- Mock/Sandbox (`Test Kargo / Sandbox`) yalnızca test amaçlıdır; gerçek gönderi, barkod, taşıyıcı takibi ve canlı bildirim için kullanılmaz.
- İlk gerçek taşıyıcı için resmi API/sandbox hesabı alınacak; MNG ApiZone, Navlungo test veya sözleşmeli taşıyıcı seçenekleri değerlendirilecek.
- Taşıyıcı adapter’ı resmi dokümana göre yeniden yazılmalı: token/kimlik doğrulama, gönderi oluşturma, barkod/etiket, iptal, takip ve hata kodları.
- Kargo gönderiminde il/ilçe, ağırlık/desi, ürün adedi, sipariş referansı ve COD tutarı doğrulanmalı; COD dışı ödemelerde `payment_status` yanlışlıkla `paid` yapılmamalı.
- Sipariş durumu DB enum’undaki `shipped` değeriyle güncellenmeli; DB update başarısızsa müşteriye kargo mesajı gönderilmemeli ve hata loglanmalı.
- Müşteri kargo mesajının imzası `tenants.company_name` olmalı; boşsa `SiparişAsistanı` fallback kullanılmalı.
- WhatsApp kargo bildirimi için Meta Live mod / izinli numara / 24 saat dışı template kuralları; Instagram için 24 saat penceresi tamamlanmalı.
- Gerçek takip URL’si, durum eşlemesi, webhook/polling ve idempotency canlı öncesi test edilmeli.
- Ayrıntılı kontrol listesi: `docs/canliya-gecis-gerekli-adimlar.md` → **14. Kargo Entegrasyonu Canlıya Geçiş Planı**.

## 10. Bildirim, Fiş ve SMS Operasyon Notları

- Otomatik fiş yalnızca `ORDER_CREATED` olayında kuyruğa alınır; `ORDER_UPDATED`, `ORDER_SHIPPED`, `ORDER_PAYMENT_CONFIRMED` otomatik fiş üretmez. `print_jobs` aynı sipariş/iş türü için tekrar kayıt açmaz. Gerçek yazıcı worker'ı ayrıca tamamlanmalıdır.
- Kargo sonrası fiş `Fiş Yazdır` ile manuel açılır; esnaf adı `tenants.company_name`, kargo firması ve `Takip No` fişte gösterilir.
- Sipariş zaten `shipped`/`delivered` ve takip numarası varsa tekrar Kargola yeni gönderi ve bildirim oluşturmaz; mevcut takip numarası döner.
- Kargo müşteri bildirimi başarısızsa modalda uyarı gösterilir; WhatsApp/SMS fallback sonucu da kontrol edilir.
- Instagram DM standardı 24 saattir; süre keyfi uzatılamaz. `HUMAN_AGENT` yalnızca insan temsilcinin manuel cevabı içindir; otomatik kargo bildirimi için kullanılmaz. 24 saat dışında Instagram atlanır, WhatsApp/SMS fallback denenir.
- Verimor SMS gönderimi `POST https://sms.verimor.com.tr/v2/send.json` JSON gövdesiyle yapılır (`messages: [{ dest, msg }]`). Kapatılan `GET /v2/send` kullanılmaz; şifre URL'e yazılmaz. `/v2/balance` sağlık kontrolü ayrı değerlendirilir.
- Telefon `add_item` aracında `mode: "add"` mevcut miktara ekler; varsayılan `set` toplam miktarı değiştirir. "Bir sap daha" gibi eklemelerde eski adedin sıfırlanmaması için bu ayrım kullanılmalıdır.
