# İleride Yapılacaklar

## Deepgram Kopma Logu/Alarmı — Gözlem Amaçlı

**Durum:** Uygulanmadı / ertelendi  
**Tarih:** 2026-12-15  
**Kapsam:** `apps/livekit-agent-pipeline`  
**Karar:** Mevcut stabil Deepgram hattına dokunulmayacak; gözlem amaçlı log/alarm işi ileride değerlendirilecek.

### Amaç
Deepgram ping timeout / WebSocket kopması olduğunda mevcut production logundan ayrı bir alarm loguna kayıt düşmek. Telefon akışını, watchdog'u, TTS'i, otomatik/manuel OpenAI geçişini değiştirmemek.

### Planlanan Minimal Çözüm
- `scripts/watch-deepgram-alarm.mjs` benzeri salt okunur log watcher.
- İzlenecek log: `apps/livekit-agent-pipeline/pipeline.faz1.20261214.log` (veya `pipeline*.log` otomatik keşfi).
- Başlangıçta EOF'a konumlanır; eski 18:18 olayı için tekrar alarm üretmez.
- Yakalanacak olaylar:
  - `Deepgram did not answer a ping in time` → `DEEPGRAM_PING_TIMEOUT`
  - `Deepgram WebSocket closed unexpectedly` → `DEEPGRAM_WS_CLOSED`
  - `failed to connect to Deepgram, retrying` → `DEEPGRAM_RECONNECTING`
  - `Deepgram STT failed to process message` → `DEEPGRAM_MESSAGE_ERROR`
- Alarm dosyası: `apps/livekit-agent-pipeline/stt-alarm.log`
- Alarm satırında zaman, olay tipi, varsa `jobID` / `room_id`, ham mesaj bulunur; transkript/PII yazılmaz.
- Pipeline/API restart edilmez; mevcut log dosyasına yazılmaz.

### Operasyonel Öneriler
- Watcher Windows Task Scheduler ile başlatılır; hata durumunda yeniden başlatılır.
- Watcher 30 saniyede bir `stt-alarm-watcher.heartbeat` günceller.
- 5 dakikada bir heartbeat kontrolü; 90 saniyeden eskiyse `WATCHER_STALE` alarmı ve watcher restart.
- Log rotasyonu/restart için `pipeline*.log` en yeni dosya otomatik keşfi; truncate durumunda offset sıfırlama; `WATCHER_ROTATED` / `WATCHER_TRUNCATED` kayıtları.
- İlk sürümde alarm yalnızca dosyaya yazılır. Anlık e-posta/webhook/Telegram bildirimi ileride ayrı iş; rate-limit ve PII kuralları ile eklenir.
- Watcher çökerse telefon hattı etkilenmez; sadece alarm üretilmez. Bu nedenle heartbeat/Task Scheduler önemli.
- Watcher ve alarm/heartbeat dosyaları `.gitignore`'da tutulur; commit edilmez.

### Riskler / Notlar
- Watcher ayrı süreç; çökerse alarm üretmez → Task Scheduler + heartbeat.
- Log rotasyonu/yeni dosya adı → otomatik keşif + runbook.
- Plugin log metinleri sürüm değişince değişebilir → regex testi/güncelleme.
- Alarm yalnızca dosyaya yazılır → anlık bildirim yok; istenirse ayrı iş.
- Aynı olaydan `ping timeout` + `WS closed` + `retrying` şeklinde birden çok satır gelebilir → 30 sn pencere içinde incident gruplama opsiyonu.
- Watcher salt okunur olmalı; log dosyasını kilitlememeli.
- Production logu dışındaki test logları (`test.*`, `profile.*`) alarm üretmemeli.
- Telefon akışına etkisi yoktur; pipeline/API restart yoktur.
- Bu watcher OpenAI'ye geçiş yapmaz; manuel OpenAI geçişi ayrı ve kullanıcı talimatına bağlıdır.

### Test / Kabul Kriterleri
- Eski 18:18 satırlarını içeren log kopyasıyla başlatıldığında alarm üretmemeli.
- Test loguna yeni `ping timeout`, `WS closed`, `retrying` satırları eklenince doğru alarmlar yazılmalı.
- ANSI renk kodları temizlenmeli.
- Watcher durdurulunca heartbeat eskiyip `WATCHER_STALE` üretilmeli.
- Production loguna sahte satır eklenmeden, gerçek çağrı loguyla doğrulanmalı.

## Ertelenen STT Alternatifleri

- Otomatik OpenAI fallback yok.
- Deepgram birincil STT sağlayıcısı.
- OpenAI (`gpt-4o-transcribe`) test edilmiş alternatif; yalnızca kullanıcı talimatıyla ve yeni çağrılar için manuel geçiş.
- 32 reconnect + DTMF/WhatsApp failure flow ileride değerlendirilecek; şu an uygulanmayacak.
- Ayrı LiveKit test projesi (`testasistan`) alternatif testler için korunuyor; production mevcut yapıda devam ediyor.

## Çok Esnaflı WhatsApp Grup Köprüsü (Canlı Öncesi)

**Durum:** Planlandı / tek oturumlu test sürümü mevcut  
**Tarih:** 2026-12-23  
**Kapsam:** `apps/whatsapp-group-bridge`, `apps/api`, panel  
**Karar:** Mevcut tek oturumlu köprü yalnızca test/demo içindir; 30 esnaflı canlıda tenant başına ayrı WhatsApp oturumu ve grup izolasyonu zorunludur.

### Özet
- Her esnaf kendi normal WhatsApp hesabını panelden QR ile bağlar (`auth/<tenantId>/`).
- Esnaf yalnızca kendi gruplarını görür/seçer; `POST /send` tenantId'ye ait soketi kullanır, başka tenant grubuna gönderim reddedilir.
- Panelde QR başlat/durum/grupları getir/grup seç/logout akışı eklenir.
- Müşteriye ait Meta Cloud API numarası köprüye bağlanmaz; köprü ayrı normal WhatsApp hesabıdır.
- Baileys resmi Meta API değildir; hesap kısıtlanma riski ve oturum güvenliği için ayrı numara, şifreli/erişim kontrollü auth klasörü ve runbook gerekir.

### Ayrıntılı plan
- `docs/canliya-gecis-gerekli-adimlar.md` → **13. Çok Esnaflı WhatsApp Grup Köprüsü Planı**
- `docs/notlar.md` → **7. WhatsApp Grup Köprüsü / Çok esnaflı canlı yapı**

## Kargo Entegrasyonu (Canlı Öncesi)

**Durum:** Mock/Sandbox test altyapısı mevcut; gerçek taşıyıcı entegrasyonu planlandı  
**Tarih:** 2026-12-25  
**Kapsam:** `apps/api/src/cargo-tracking`, `apps/web/src/app/orders`, panel kargo entegrasyonları

- Mock/Sandbox sağlayıcı yalnızca kendi akışımızı test etmek içindir; canlı gönderi/barkod/takip için gerçek taşıyıcı adapter’ı gerekir.
- Gerçek taşıyıcı seçimi, resmi API dokümanı, sandbox hesabı, barkod/etiket, desi/ağırlık, COD, iptal/iade, takip webhook/polling ve hata kodları canlı öncesi tamamlanacak.
- Detaylı plan ve kabul kriterleri: `docs/canliya-gecis-gerekli-adimlar.md` → **14. Kargo Entegrasyonu Canlıya Geçiş Planı**.
- Kısa operasyon notları: `docs/notlar.md` → **9. Kargo Entegrasyonu (Canlıya Geçiş Notları)**.

## Telefon AI Gecikme, TTS ve LLM Notları (Canlı Öncesi / İzleme)

**Durum:** Test aşamasında mevcut ayarlar korunuyor; bu notlardaki değişiklikler ertelendi.
**Tarih:** 2026-12-29
**Kapsam:** `apps/livekit-agent-pipeline`, Fish Audio, DeepSeek, canlı geçiş kontrolleri

- **Fish Audio modelleri:** `s2.1-pro` (ücretli) ve `s2.1-pro-free` (0$, fair-use) aynı S2.1 Pro alt modelini kullanır. Ücretli sürüm TTFA/DPA garantilidir; ücretsiz sürümde bu garantiler yoktur ve yalnızca varsayılan hız/ses seviyesi kabul edilir. Fish dokümanları `s2.1-pro-free` yerine yeni `s3-pro-free` adlandırmasını önerir; mevcut kod test aşamasında değiştirilmedi.
- **Mevcut test kararı:** Fish 402/kredi bitimi durumunda fallback zinciri (`Fish paid → Fish s2.1-pro-free → OpenAI TTS`) ile devam edilir; kodda değişiklik yapılmadı. Canlıya geçerken Fish bakiyesi yüklenecek veya ücretli/ücretsiz model kararı netleştirilecek; 402/401/429 fallback davranışı gerçek aramada doğrulanacak.
- **DeepSeek gecikmesi:** Şu an değişiklik yapılmadı; telefon araması tekrar edilip gözlemlenecek. Gecikme sürerse DeepSeek API/network/kota kontrolü, Gemini fallback / `PIPELINE_LLM=gemini` testi ve `llmTtftMs` / `APIConnectionError` sayılarının karşılaştırması yapılacak.
- **Deterministik post-tool cevaplar:** `confirm_order` ve `set_birthday` sonrası kısa şablon cevaplar ertelendi. Bu değişiklik yalnızca tool sonrası ikinci LLM beklemesini azaltır; `confirm_order` öncesi ilk model kararını hızlandırmaz. İleride feature flag ve telefon testiyle değerlendirilecek.
- **Event loop / EOU:** Şu an değişiklik yok. Gecikme tekrar ederse CPU profili/trace ile blok noktaları bulunacak, senkron iş yükü async'e alınacak; EOU yalnızca sık 2,5 sn gecikme görülürse erken kesme riski test edilerek ayarlanacak.
