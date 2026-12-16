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
