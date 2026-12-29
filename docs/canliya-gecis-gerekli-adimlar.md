# Canlıya Geçişte Gerekli Adımlar

> Son güncelleme: 21.12.2026  
> Kapsam: 4 esnaf pilotu → 20 esnaf üretim hedefi  
> Bu doküman, canlıya geçiş öncesi altyapı, kod, sağlayıcı, güvenlik, ölçüm ve operasyon adımlarını tek listede toplar. Mevcut `docs/canliya-gecis-kontrol-listesi.md` temel kontrol listesidir; bu dosya kapasite, VPS, çoklu esnaf, ölçüm ve ölçeklenebilirlik eksiklerini tamamlar.

---

## Başlangıç: Ölçüm Altyapısı Uygulama Planı (Faz M0–M7)

> İlk 4 esnaf pilotunda maliyet, performans ve sipariş doğruluğunu ölçebilmek için önce bu bölümdeki ölçüm altyapısı tamamlanır. Aksi halde Deepgram/DeepSeek/Fish Audio gerçek maliyeti, telefon AI maliyeti ve mesaj başına AI maliyeti güvenilir şekilde raporlanamaz.

### Amaç
İlk 4 esnaf pilotunda esnaf, kanal ve gün bazında şu metrikleri güvenilir biçimde ölçmek:
- Günlük çağrı adedi, toplam görüşme dakikası, ortalama görüşme süresi
- Aynı anda gelen çağrı sayısı (ortalama ve tepe)
- Aynı anda işlenen mesaj sayısı (ortalama ve tepe)
- Deepgram, DeepSeek, Fish Audio/OpenAI TTS ve LiveKit/Verimor gerçek maliyeti
- Telefon AI maliyeti (çağrı başına ve dakika başına)
- WhatsApp / Instagram / SMS mesaj başına AI maliyeti
- Yanıt gecikmesi (p50/p95), başarısız çağrı/mesaj oranı ve hata nedenleri
- Siparişin doğru alınma oranı (teknik başarı + insan örneklemi)
- Kanal bazında dönüşüm: görüşme/mesaj → sipariş

### Faz M0 — Mevcut Verilerle Başlangıç Raporu
- [ ] `conversation_sessions`, `ai_audit_logs`, `orders`, `whatsapp_messages`, `instagram_messages`, `channel_health` tablolarından 4 esnaf için günlük rapor sorguları hazırlanır.
- [ ] `admin.controller.ts`, `ai-audit-center.controller.ts` ve `DeepSeekProvider` içindeki maliyet sabitleri tek fiyat tablosunda birleştirilir; mevcut çelişkili maliyet hesapları düzeltilir.
- [ ] `conversation_sessions.session_data.metrics` içindeki telefon metrikleri (`durationMs`, `llmTtftMs`, `llmDurationMs`, `ttsAudioMs`, `sttAudioMs`, `orderCreated`, `toolErrors`) raporlanabilir hale getirilir.
- [ ] Bu fazda kod değişikliği minimum tutulur; amaç pilot başlamadan mevcut verinin ne kadarının görülebildiğini doğrulamaktır.

### Faz M1 — Merkezi Kullanım ve Maliyet Tablosu
Eklenecek/oluşturulacak tablolar:
- [ ] `usage_events`
  - `tenant_id`, `channel`, `session_id`, `external_session_id`, `batch_id`, `message_id`, `order_id`
  - `service` (`deepseek`, `deepgram`, `fish_tts`, `openai_tts`, `livekit`, `verimor`, `whatsapp`, `instagram`, `sms`)
  - `provider`, `model`, `input_tokens`, `output_tokens`, `cache_hit_tokens`, `cache_miss_tokens`
  - `audio_ms`, `tts_chars`, `request_count`, `latency_ms`, `success`, `error_code`
  - `unit_cost_usd`, `total_cost_usd`, `occurred_at`, `created_at`
  - İndeksler: `(tenant_id, occurred_at)`, `(tenant_id, channel, occurred_at)`, `(service, occurred_at)`, `(session_id)`
- [ ] `provider_prices`
  - `provider`, `service`, `model`, `unit`, `unit_price_usd`, `effective_from`, `active`
  - DeepSeek, Deepgram, Fish Audio (ücretli/ücretsiz), OpenAI TTS, LiveKit, Verimor, Meta, SMS fiyatları sürümlü tutulur.
- [ ] `pilot_order_reviews` (sipariş doğruluk örneklemi)
  - `order_id`, `tenant_id`, `reviewer`, `is_correct`, `error_type`, `notes`, `reviewed_at`
- [ ] `usage_daily` view/özet tablosu: esnaf + kanal + gün bazında çağrı, dakika, mesaj, token, maliyet, gecikme, hata.

### Faz M2 — Metin Kanalları (WhatsApp / Instagram / SMS)
- [ ] `ai_audit_logs` zaten `token_prompt`, `token_completion`, `latency_ms`, `model`, `provider`, `success` tutuyor; `session_id` → `conversation_sessions.channel` ile kanal ayrımı yapılır.
- [ ] Batch’e giren birden fazla mesajın tek AI çağrısına gitmesi nedeniyle `batch_id` / `message_ids` eşleşmesi eklenir; maliyet mesaj başına orantılı dağıtılır.
- [ ] Deterministik cevaplar (`provider='system'`) 0 maliyetli ayrı event olarak işaretlenir.
- [ ] Sağlayıcı cache hit/miss alanları döndürüyorsa `usage_events` ve `ai_audit_logs` içine yazılır.
- [ ] WhatsApp/Instagram/SMS mesaj sayıları mesaj tablolarından; AI maliyeti audit/usage eşleşmesinden hesaplanır.

### Faz M3 — Telefon Pipeline Token ve Sağlayıcı Telemetrisi
- [ ] LiveKit agent’ın DeepSeek çağrılarında `prompt_tokens`, `completion_tokens`, `total_tokens` ve varsa cache alanları yakalanır.
- [ ] Tool çağrısı sonrası yapılan ek LLM turları ayrı `request_count` olarak sayılır.
- [ ] Her çağrı için ayrıca kaydedilir:
  - `call_duration_ms`, `userTurnCount`, `assistantTurnCount`, `tool_call_count`
  - `stt_provider`, `stt_audio_ms`
  - `tts_provider_actual` (Fish paid / Fish free / OpenAI), `tts_audio_ms`, `tts_chars`
  - `orderCreated`, `status`, `failure_reason`
- [ ] `recordMetrics` ve `recordTranscript` içindeki “son 50/30 oturumu tara” mantığı yerine `external_session_id` üzerinden doğrudan eşleşme/index kullanılır.
- [ ] Telefon AI maliyeti: `LLM kullanım maliyeti + Deepgram süre maliyeti + TTS maliyeti + LiveKit/Verimor dakika maliyeti` olarak hesaplanır.

### Faz M4 — Eşzamanlılık, Gecikme ve Başarısızlık Ölçümü
- [ ] Çağrı eşzamanlılığı: session/job `started_at`–`ended_at` aralıklarından günlük ortalama ve tepe değer; gerekirse 15 saniyelik örnekleme.
- [ ] Mesaj eşzamanlılığı: webhook alma, batch başlama ve yanıt bitiş event’leri.
- [ ] Gecikme: LLM TTFT, toplam AI yanıt süresi, TTS TTFA, EOU; günlük p50/p95.
- [ ] Hata kodları: `FAILED_STT`, `FAILED_LLM`, `FAILED_TTS`, `NO_ANSWER`, `TOOL_ERROR`, `CUSTOMER_HANGUP`, `SIP_ERROR`, `DUPLICATE`.
- [ ] Kanal sağlık ve sağlayıcı kota alarmları bu metriklerle beslenir.

### Faz M5 — Sipariş Doğruluk Ölçümü
- [ ] Otomatik teknik metrik: görüşme/mesaj → oluşan sipariş oranı, iptal/düzenleme oranı, tekrar arama/şikayet.
- [ ] İnsan örneklemi: ilk 4 esnafta günde 10–20 sipariş transkripti/özeti incelenir; ürün, miktar, adres, telefon, ödeme, alıcı adı doğruluğu işaretlenir.
- [ ] Panelde küçük bir “Pilot Sipariş İnceleme” ekranı veya CSV formu.
- [ ] Rapor: `doğru sipariş oranı = doğru işaretlenen / incelenen`.

### Faz M6 — Raporlama ve Pilot Paneli
- [ ] API endpoint’leri:
  - `GET /usage/summary?tenantId=&from=&to=&channel=`
  - `GET /usage/daily?tenantId=&from=&to=`
  - `GET /admin/pilot-metrics`
  - CSV export
- [ ] Rapor içeriği:
  - Esnaf/gün: çağrı adedi, toplam dakika, tepe eşzamanlı çağrı
  - WhatsApp/Instagram/SMS mesaj adedi ve mesaj başına AI maliyeti
  - Telefon AI maliyeti (çağrı başına ve dakika başına)
  - Deepgram / DeepSeek / TTS / LiveKit / Verimor maliyet kırılımı
  - Yanıt gecikmesi p50/p95, başarısız çağrı oranı, sipariş doğruluk oranı
- [ ] Günlük otomatik rapor (panel/CSV/e-posta) ve eşik alarmları.

### Faz M7 — 4 Esnaf Pilotu ve 20 Esnaf Ölçek Testi
- [ ] 4 esnafla 2–4 hafta pilot; günlük rapor ve haftalık değerlendirme.
- [ ] Pilot kabul kriterleri: cevaplanan çağrı ≥ %99, AI hata < %1, sipariş doğruluk ≥ %98, maliyet raporu sağlayıcı faturasıyla ±%10 uyumlu.
- [ ] Sonrasında 20 esnaf için 60 çağrı + 200 mesaj (1.5×: 90 + 300) yük testi; `usage_events` yükü ve rapor doğruluğu kontrol edilir.

### Ölçüm Altyapısı Riskleri ve Önlemler
- **Çağrı akışını yavaşlatma:** Usage event yazımı asenkron/kuyruk veya oturum sonunda toplu yazım olmalı; çağrı yolunda senkron DB yazımı yapılmamalı.
- **LiveKit LLM usage yakalama:** Plugin/wrapper değişikliği gerekebilir; önce test ortamında doğrulanmalı, telefon hattı bozulmamalı.
- **Fiyat değişikliği:** `provider_prices` sürümlenmeli; gerçek fatura ile mutabakat yapılmalı.
- **Mesaj başına maliyet dağıtımı:** Batch eşleşmesi doğru kurulmalı; aksi halde maliyet yanlış dağılır.
- **KVKK/PII:** Usage tablolarına prompt/transkript gibi PII yazılmamalı; sadece kimlik ve kullanım alanları tutulmalı.
- **Regresyon:** Ölçüm altyapısı eklenirken mevcut sipariş doğruluğu ve kanal akışları regresyon testinden geçirilmeli.

---

## 0. Hedef Kapasite ve Varsayımlar

### Pilot ve üretim hedefi

| Aşama | Esnaf | Eşzamanlı telefon | Eşzamanlı mesaj (WA + IG + SMS toplam) |
|---|---:|---:|---:|
| İlk pilot | 4 | 4 × 3 = 12 | 4 × 10 = 40 |
| Üretim hedefi | 20 | 20 × 3 = 60 | 20 × 10 = 200 |
| Emniyet payı (1.5×) | 20 | 90 | 300 |

Varsayım:
- 1 esnaf için hedef **3 eşzamanlı telefon görüşmesi + 10 eşzamanlı WhatsApp/Instagram/SMS AI yanıtı**.
- “10 mesaj” üç kanalın toplamıdır.
- Eğer her kanal için ayrı ayrı 10 mesaj istenirse: 1 esnaf = 30, 20 esnaf = 600 eşzamanlı mesaj olur; API, Redis, LLM ve Meta limitleri buna göre 3 katına çıkarılmalıdır.
- Telefon görüşmeleri ortalama 2–5 dakika; mesaj yanıtları LLM gecikmesine bağlı olarak saniyeler sürer.
- Zirve anında tüm esnafların aynı anda tam yükte olması ihtimaline karşı 1.5× kapasite hedeflenir.

---

## 1. Mevcut Dokümanlar ve Eksikler

| Doküman | Durum | Bu dokümandaki rolü |
|---|---|---|
| `docs/canliya-gecis-kontrol-listesi.md` | Temel canlıya geçiş kontrol listesi var | Genel kontrol maddeleri korunur; kapasite/ölçüm/çoklu esnaf maddeleri bu dokümanda detaylandırılır |
| `docs/OLCEKLEME_GUVENILIRLIK_REHBERI.md` | 10–100 esnaf için izleme, destek, RLS, prompt sürümleme, maliyet | Operasyon ve izleme tasarımı için referans |
| `docs/supabase-production-capacity-plan.md` | 30–50 esnaf, egress/storage/retention odaklı | Supabase Pro, egress, storage, retention için referans; eşzamanlılık ve LLM maliyeti bu dokümanda güncellenir |
| `docs/DR_BACKUP_REHBERI.md` | Yedek/geri dönüş rehberi | Yedekleme ve restore tatbikatı için referans |
| `docs/esnaf-whatsapp-sms-kurulum.md` | Esnaf başına WhatsApp/SMS kurulumu | Tenant onboarding için referans |
| `docs/esnaf-instagram-kurulum.md` | Esnaf başına Instagram kurulumu | Tenant onboarding için referans |
| `docs/Deployment.md` | Genel deployment notları | Güncel VPS/systemd/Docker düzeni bu dokümanda esas alınır |

### Kapatılan / kapatılacak eksikler
- [ ] Eski kontrol listesindeki “sunucu kapasitesi yeterli” maddesi sayısal VPS ve eşzamanlılık hedefiyle değiştirildi.
- [ ] Token/maliyet ölçümü, telefon LLM token telemetrisi ve 4 esnaf pilot ölçüm planı eklendi.
- [ ] Çok esnaflı onboarding, DID→tenant eşleşmesi, sağlayıcı limitleri ve dağıtık kuyruk ihtiyacı eklendi.
- [ ] Worker sağlık izleme, TTS fallback, alarm ve kesinti tatbikatı eklendi.

---

## 2. Hedef Mimari

```
Telefon (Verimor SIP) ──> LiveKit Cloud ──> LiveKit Agent Worker Havuzu
WhatsApp / Instagram Webhook ──> Reverse Proxy (TLS) ──> NestJS API
Panel (Next.js) ──> Reverse Proxy ──> NestJS API
                                         │
                                         ├── Redis / BullMQ (kuyruk + dağıtık kilit)
                                         ├── Supabase PostgreSQL + Storage
                                         ├── DeepSeek / OpenAI (LLM)
                                         ├── Deepgram (STT)
                                         ├── Fish Audio / OpenAI (TTS fallback)
                                         ├── Meta WhatsApp / Instagram API
                                         └── SMS sağlayıcı
```

### Mimari kurallar
- Telefon worker’ları LiveKit Cloud’a outbound WebSocket ile bağlanır; SIP hattı Verimor → LiveKit Cloud akışındadır.
- API ve web aynı VPS’te veya ayrı VPS’lerde çalışabilir; dışarıya yalnızca reverse proxy (80/443) açılır.
- API ve worker süreçleri birden fazla örnek olacaksa WhatsApp/Instagram debounce ve konuşma kilitleri **Redis/BullMQ + dağıtık kilit** kullanmalıdır; bellek içi `Map` yeterli değildir.
- Her worker ayrı container/process olmalı; aynı host’ta iki worker için port çakışması engellenmelidir.
- Prod’da worker `tsx` ile değil derlenmiş JS ile çalıştırılmalıdır.

---

## 3. Sunucu / VPS Gereksinimleri

### 3.1 İlk 4 esnaf pilotu

| Bileşen | Minimum | Önerilen |
|---|---|---|
| Uygulama VPS (API + web + reverse proxy) | 4 vCPU / 8 GB / 100 GB NVMe | 8 vCPU / 16 GB / 160 GB NVMe |
| Worker VPS | 8 vCPU / 16 GB / 160 GB NVMe | 8 vCPU / 16 GB, 2 worker container |
| Redis | 2 vCPU / 4 GB | Yönetilen Redis veya ayrı küçük VPS |
| İzleme | Harici SaaS | Ayrı 2 vCPU / 4 GB VPS + harici uptime |
| Supabase | Pro plan | Pro + Small/Medium compute (bağlantı/egress ölçümüne göre) |

Tek VPS ile başlanacaksa minimum **8 vCPU / 16 GB / 160 GB NVMe**; ancak API ve worker’ı ayırmak kesinti riskini azaltır.

### 3.2 20 esnaf üretim (3 telefon + 10 mesaj / esnaf)

| Rol | Adet | Özellik |
|---|---:|---|
| Worker VPS | 3 | 8 vCPU dedicated / 16 GB RAM / 160 GB NVMe (alternatif: 2 × 16 vCPU/32 GB) |
| Uygulama VPS | 2 | 8 vCPU / 16 GB / 160 GB NVMe (API + web; reverse proxy) |
| Redis / kuyruk | 1 | 2 vCPU / 4–8 GB veya yönetilen Redis |
| İzleme | 1 / SaaS | 2 vCPU / 4 GB veya harici servis |
| Supabase | — | Pro plan + en az Small/Medium compute; PgBouncer/connection pool |
| Toplam başlangıç | — | ~40 vCPU / 80 GB RAM (worker + app), yatay büyütülebilir |

Not:
- Kapasite birimi varsayımı: aktif çağrı başına ~0.15–0.25 vCPU ve ~200–300 MB RAM. Bu değer **yük testiyle ölçülmelidir**; ölçüm sonrası worker sayısı artırılabilir.
- 200 eşzamanlı mesaj için LLM/DB tarafı ayrıca 2 API örneği + Redis kuyruk gerektirir.
- Tüm VPS’lerde dedicated vCPU, KVM, NVMe, 1 Gbps ağ, snapshot/yedek ve DDoS koruması tercih edilmelidir.
- Ubuntu 24.04 LTS + Node.js 22 LTS önerilir.
- Worker ve API süreçleri systemd veya Docker Compose ile `Restart=always` çalışmalı; log rotation zorunlu.

### 3.3 VPS seçim kriterleri
- [ ] Paylaşımlı/oversold CPU değil, dedicated vCPU.
- [ ] NVMe disk ve yeterli IOPS.
- [ ] Türkiye’ye ve LiveKit Cloud bölgesine düşük gecikme.
- [ ] Sağlayıcı SLA’sı, snapshot, otomatik yedek ve DDoS koruması.
- [ ] Canlı öncesi LiveKit, Deepgram, DeepSeek, Fish/OpenAI’ye latency testi.
- [ ] Windows VPS yerine Linux tercih edilir; mevcut PowerShell watchdog Linux’ta systemd/container healthcheck’e taşınır.

---

## 4. Sağlayıcı Limitleri ve Sözleşmeler

Canlıya geçmeden önce yazılı olarak doğrulanmalı:

| Sağlayıcı | Gerekli kontrol | 20 esnaf hedefi |
|---|---|---|
| Verimor | SIP kanal sayısı, DID→tenant eşleşmesi, aylık dakika, kesinti prosedürü | ≥ 90 eşzamanlı kanal (60 + headroom), 20+ DID |
| LiveKit Cloud | Agent job/oda kapasitesi, SIP trunk, worker sayısı, bölge, kota | ≥ 90 eşzamanlı ajan job |
| Deepgram | Eşzamanlı stream limiti, ping/timeout davranışı | ≥ 90 stream (60 çağrı + headroom) |
| DeepSeek / LLM | RPM/TPM, bağlam limiti, fatura, cache durumu | 200 mesaj + 60 çağrı; token maliyeti ayrıca izlenir |
| Fish Audio / OpenAI TTS | Kredi, 402/401/429, fallback limiti, karakter limiti | 60 çağrı + AI Çalışanım sesli bildirimleri |
| Meta WhatsApp | Her esnafın WABA/Phone Number ID’si, kalıcı token, kalite/tier | 20 ayrı esnaf hesabı |
| Meta Instagram | Her esnafın app/IG hesabı, page token, webhook, 24 saat penceresi | 20 ayrı esnaf hesabı |
| SMS | Başlık/numara, saniyelik limit, kredi | 20 esnaf |
| Supabase | Pro plan, compute, connection limit, egress, storage | Pro + ölçüme göre Small/Medium |

Ek kontroller:
- [ ] Fish Audio kredisi bittiğinde fallback’in (Fish ücretsiz → OpenAI) çalıştığı doğrulandı.
- [ ] Kullanılmayan/hatalı pasif API anahtarları temizlendi.
- [ ] Tüm sağlayıcılar için kota ve hata alarmı tanımlı.
- [ ] Sağlayıcı kesintisinde müşteriye/size bilgi verecek runbook hazır.

---

## 5. Token, Prompt ve Maliyet Analizi

### 5.1 Mevcut bulgular
- Metin kanalı (WhatsApp/Instagram) DeepSeek kayıtlarında son 200 kayıt:
  - Ortalama prompt: **16.526 token**
  - Maksimum prompt: **18.456 token**
  - Ortalama completion: **331 token**
- Bir oturumda ilk LLM çağrısı **15.806 prompt token**, `system_prompt` uzunluğu **37.240 karakter**; 11. çağrıda **17.568 prompt token**.
- Yani 17.000 tokenın yaklaşık **%90’ı sabit sistem promptu + output format**; konuşma geçmişi küçük bir bölüm.
- DeepSeek API’si stateless olduğu için **sistem promptu her istekte yeniden gönderilir**; tek seferlik değildir.
- Telefon pipeline’ında `/api/order-ai/agent/prompt` çıktısı ~**40.165 karakter**; ayrıca tool tanımları ve tool çağrısı turları vardır. Telefon LLM token kullanımı şu an loglanmıyor.
- `getStructuredHistory` son 8 `ai_audit_logs` satırını kullanır; asistan geçmişine `JSON.stringify(parsed)` tamamı konur. Token bazlı sınır yoktur.
- Admin ve AI Audit Center maliyet tabloları ile `DeepSeekProvider` maliyet sabitleri birbirinden farklıdır; tek maliyet motoru gerekir.

### 5.2 Prompt bölümleri (yaklaşık)

| Bölüm | Karakter | Yaklaşık token |
|---|---:|---:|
| Firma bilgisi | 299 | ~130 |
| Ürün kataloğu | 4.358 | ~1.850 |
| SAP sucuk seçenekleri | 4.383 | ~1.860 |
| Web sitesi | 1.521 | ~645 |
| Ödeme + kampanya + satış koçu + kapsam | 12.658 | ~5.370 |
| Müşteri geçmişi | 47 | ~20 |
| Konuşma kuralları | 3.421 | ~1.450 |
| Müşteri bağlamı | 68 | ~30 |
| Görev tanımı + output format | 10.532 | ~4.460 |
| **Toplam** | **37.287** | **~15.800** |

### 5.3 Optimizasyon planı (sipariş doğruluğunu bozmadan)
- [ ] System prompt’u sadeleştirmek; tekrarlanan kuralları tek yerde toplamak.
- [ ] Output JSON şemasını küçültmek (4.392 karakter → hedef ~1.500–2.000 karakter).
- [ ] Ürün kataloğu ve SAP bölümündeki tekrarlı `ai_rules` metinlerini azaltmak.
- [ ] Tenant bazında derlenmiş statik promptu cache’lemek; ürün/ayar/prompt değişince invalidate etmek.
- [ ] Konuşma geçmişini son 5–6 tur / maksimum 1.500–2.000 token ile sınırlamak.
- [ ] Asistan geçmişine tam `parsed_json` yerine sadece `reply` + kritik state alanlarını koymak.
- [ ] Telefon tarafında tool açıklamalarını kısaltmak, gereksiz tool turlarını azaltmak.
- [ ] DeepSeek cache hit/miss metriklerini (sağlayıcı döndürüyorsa) loglamak.
- [ ] `ai_audit_logs` içinde her satırda 37k karakterlik prompt kopyası tutmak yerine prompt versiyonu/hash + dinamik alanlar saklamak.
- [ ] Optimizasyon sonrası ürün/fiyat/birim/adres/ödeme/sipariş doğruluk testlerini tekrar çalıştırmak.

### 5.4 Maliyet uyarısı
- 10.000 dakikalık aylık telefon trafiğinde, mevcut ~17k token/istek ve kodda tanımlı DeepSeek sabitleriyle kaba tahmin: **~$150–$400/ay** (dakikadaki LLM çağrı sayısına ve tool turlarına göre).
- Buna telefon dışı WhatsApp/Instagram/SMS AI maliyeti, STT, TTS, LiveKit, Verimor ve Supabase dahil değildir.
- Kesin maliyet için telefon token telemetrisi zorunludur.

---

## 6. İlk 4 Esnaf Pilotu — Ölçüm Planı

### 6.1 Ölçülecek metrikler
1. Esnaf başına günlük çağrı adedi.
2. Esnaf başına toplam görüşme dakikası ve ortalama görüşme süresi.
3. Aynı anda gelen çağrı sayısı (ortalama ve tepe).
4. Aynı anda işlenen mesaj sayısı (ortalama ve tepe).
5. Deepgram gerçek maliyeti (dakika/stream).
6. DeepSeek gerçek maliyeti (prompt/completion token).
7. Fish Audio / OpenAI TTS gerçek maliyeti (karakter/saniye/sağlayıcı).
8. Telefon AI maliyeti (çağrı başına ve dakika başına).
9. WhatsApp mesaj başına AI maliyeti.
10. Instagram mesaj başına AI maliyeti.
11. SMS mesaj başına AI maliyeti.
12. Siparişin doğru alınma oranı (teknik başarı + insan örneklemi).
13. Yanıt gecikmesi (p50/p95; LLM TTFT, toplam yanıt, TTS).
14. Başarısız çağrı/mesaj oranı ve hata nedenleri.
15. Kanal bazında dönüşüm: görüşme → sipariş, mesaj → sipariş.

### 6.2 Mevcut sistemde ölçülebilenler
- Telefon çağrı sayısı/süresi: `conversation_sessions` (`channel='phone'`, `session_data.metrics.durationMs`) ile kısmen.
- Telefon gecikme/başarı: `session_data.metrics` (`llmTtftMs`, `llmDurationMs`, `ttsTtfbMs`, `eouMs`, `orderCreated`, `toolErrors`).
- WhatsApp/Instagram mesaj sayısı: `whatsapp_messages`, `instagram_messages`.
- Metin AI token/maliyeti: `ai_audit_logs` (`token_prompt`, `token_completion`, `latency_ms`, `model`, `provider`) + `conversation_sessions.channel` ile kısmen.
- Sipariş/ciro/iptal: `orders`.
- Kanal sağlığı: `channel_health`.

### 6.3 Eklenmesi gereken ölçüm altyapısı
- [ ] Merkezi `usage_events` / `usage_daily` tablosu.
- [ ] Telefon pipeline’ında DeepSeek token kullanımı ve tool turu sayısı.
- [ ] Gerçek TTS sağlayıcısı (Fish paid/free/OpenAI), audio ms/karakter sayısı.
- [ ] Deepgram audio ms/dakika ve hata/retry sayısı.
- [ ] LiveKit/Verimor/SIP dakika ve job bilgisi.
- [ ] Eşzamanlı çağrı/mesaj takibi için başlangıç-bitiş event’leri.
- [ ] Mesaj→audit→maliyet eşleştirmesi.
- [ ] Sipariş doğruluk örnekleme formu/raporu.
- [ ] Günlük esnaf bazlı CSV/panel raporu.

### 6.4 Pilot kabul kriterleri (öneri)
- Cevaplanan çağrı oranı ≥ %99.
- AI yanıt hatası < %1.
- Başarısız çağrı oranı < %1.
- Sipariş doğruluk oranı ≥ %98 (insan örneklemi).
- Worker kayıt/bağlantı kesintisi otomatik toparlanma < 60 sn.
- Esnaf başına aylık AI maliyeti hedeflenen paket katkısının altında.
- Veri kaybı/çift sipariş/tenant karışması: 0.

---

## 7. Kod ve Altyapı Kontrol Listesi

### 7.1 Kritik / P0 (pilot öncesi)
- [ ] `TEXT_TEST_RESET_NO_MEMORY=false`, `TEST_FORCE_BIRTHDAY_ON_NEW_SESSION=false`, `NODE_ENV=production`.
- [ ] Test verileri, test oturumları, test müşterileri ve geçici secret’lar temizlendi.
- [ ] `INSTAGRAM_TEST_SECRET` canlıda kapalı.
- [ ] API ve web için `/health` endpoint’i 200 dönüyor; dış uptime izleme bağlı.
- [ ] Worker systemd/Docker altında; health-aware watchdog + heartbeat + otomatik restart.
- [ ] Worker’lar derlenmiş JS ile çalışıyor; `tsx` kullanılmıyor.
- [ ] En az 2 worker (pilot için 2, üretim için 3+) ve LiveKit’te `registered worker` doğrulandı.
- [ ] TTS fallback zinciri (Fish paid → Fish free → OpenAI) test edildi; 402/401 alarmı var.
- [ ] WhatsApp/Instagram batch ve konuşma kilitleri çok API örneği için Redis/BullMQ’ya taşındı veya API tek örnek çalışacak şekilde açıkça sınırlandı.
- [ ] API cron’ları (outbound worker, alert router vb.) çok örnekte çift çalışmayacak şekilde lider/kuyruk modeline alındı.
- [ ] Verimor DID→tenant eşleşmesi 4 pilot esnaf için yapıldı.
- [ ] Her esnafın WhatsApp/Instagram/SMS credential ve webhook’ları ayrı ayrı test edildi.
- [ ] Supabase yedeği alındı; restore testi yapıldı.
- [ ] RLS/tenant izolasyonu test edildi; service key sadece backend’de.
- [ ] Backup, disk/CPU/RAM, kanal sağlık ve sağlayıcı kota alarmları kuruldu.
- [ ] Rollback planı ve sorumlu kişi listesi hazır.

### 7.2 Yüksek / P1
- [ ] Prompt token optimizasyonu ve tenant bazlı prompt cache.
- [ ] Telefon token telemetrisi + maliyet raporu.
- [ ] Mesaj başına AI maliyeti raporu.
- [ ] Sipariş doğruluk örnekleme süreci.
- [ ] 60 çağrı + 200 mesaj simülasyon yük testi (1.5× emniyet ile 90/300).
- [ ] Hata enjeksiyonu: worker kill, VPS/network kesintisi, TTS 402, DeepSeek rate-limit, Deepgram disconnect.
- [ ] Log rotation / merkezi log / PII maskeleme.
- [ ] KVKK retention: ses kaydı 14 gün, transcript/audit/mesaj saklama süreleri onaylı.
- [ ] 20 esnaf onboarding kontrol listesi ve eğitim dokümanı.
- [ ] Maliyet/kota raporu ve esnaf bazlı limitler.

---

## 8. İzleme ve Alarm

- [ ] Worker: kayıtlı worker sayısı, son job zamanı, bağlantı kopma/restart sayısı.
- [ ] Çağrı: gelen, cevaplanan, cevapsız, ortalama süre, tepe eşzamanlılık, SIP hata kodları.
- [ ] Mesaj: gelen/giden, kuyruk gecikmesi, AI yanıt süresi, hata oranı, 24 saat pencere hataları.
- [ ] AI: DeepSeek token/gecikme/rate-limit, Deepgram süre/hata, TTS 401/402/429, fallback sayısı.
- [ ] Altyapı: CPU, RAM, disk, ağ, event loop gecikmesi, Supabase latency/egress/storage.
- [ ] İş: sipariş dönüşüm oranı, iptal/düzenleme oranı, sipariş doğruluk örneklemi.
- [ ] Alarm kanalı: Telegram/WhatsApp/SMS/e-posta; test alarmı gönderildi.
- [ ] Alarm eşikleri: worker 60 sn kayıtsız, cevapsız çağrı > %1, kuyruk > N, TTS 402, disk %80, API 5xx > %1.

---

## 9. Canlıya Geçiş Aşamaları

### Aşama 0 — Hazırlık
- [ ] P0 maddeleri tamam.
- [ ] VPS/systemd/Docker kurulumu tamam.
- [ ] 4 esnaf için DID, Meta, SMS, ürün ve prompt hazır.
- [ ] Ölçüm altyapısı (en az temel metrikler) hazır.
- [ ] Yedek/restore ve kesinti tatbikatı yapıldı.

### Aşama 1 — 4 esnaf pilotu
- [ ] Her esnaf için smoke test: telefon, WhatsApp, Instagram, SMS, panel, sipariş.
- [ ] Günlük ölçüm raporu: çağrı/dakika, eşzamanlılık, kanal maliyetleri, doğruluk, gecikme, hata.
- [ ] Haftalık değerlendirme; sorun varsa trafik artırılmaz.
- [ ] Pilot kabul kriterleri sağlanana kadar 20 esnafa geçilmez.

### Aşama 2 — 20 esnaf üretim
- [ ] Worker/API/Redis kapasitesi 1.5× emniyet payıyla büyütüldü.
- [ ] 20 esnaf onboarding tamamlandı; tenant izolasyonu doğrulandı.
- [ ] Yük testi 60 çağrı + 200 mesaj (hedef 90 + 300) başarılı.
- [ ] Sağlayıcı limitleri yazılı olarak teyit edildi.
- [ ] Canlı izleme, alarm, nöbet/eskalasyon ve rollback aktif.
- [ ] Canlıya geçiş onayı verildi.

### Geri dönüş (rollback)
1. Yeni trafiği durdur / webhook’ları bakım moduna al.
2. Hatalı deploy’u önceki sürüme al.
3. Gerekirse son Supabase yedeğini geri yükle.
4. WhatsApp/Instagram webhook callback’lerini doğrula.
5. Worker’ları yeniden başlat, `registered worker` doğrula.
6. Olay raporunu ve müşteri iletişimini tamamla.

---

## 10. Risk Kaydı

| Risk | Etki | Önlem |
|---|---|---|
| Tek VPS/tek worker kesintisi | Çağrı cevapsız kalır | En az 2 worker, 2 app VPS, dış alarm, otomatik restart |
| Worker LiveKit bağlantısı kopar | Telefon çalar, AI cevap vermez | Health-aware watchdog + heartbeat + alarm |
| API bellek içi batch/kilidi | Mesaj kaybı/çift cevap | Redis/BullMQ + dağıtık kilit |
| LLM rate-limit/kota | Gecikme/cevapsız | Kuyruk, concurrency limiti, fallback, kota alarmı |
| TTS 402/kota | Ses gelmez | Fish→Fish free→OpenAI fallback, kredi alarmı |
| Prompt token şişmesi | Yüksek maliyet/gecikme | Prompt cache, sıkılaştırma, history token limiti |
| Supabase egress/storage | Maliyet/kesinti | Retention, sorgu optimizasyonu, R2/S3 planı |
| Tenant karışması | Veri güvenliği | RLS, tenant_id zorunluluğu, testler |
| Yanlış sipariş | Müşteri kaybı | Doğruluk testleri, prompt sürümleme, örneklem QA |
| Sağlayıcı kesintisi | Kanal durur | Durum izleme, fallback, runbook, iletişim planı |

---

## 11. Açık Kararlar
- [ ] Mesaj hedefi 10 toplam mı, her kanal için ayrı 10 mu?
- [ ] 4 esnaf pilotunda hangi esnaflar olacak?
- [ ] Pilot süresi ve günlük örneklem sayısı (öneri: 14–28 gün, günde 10–20 sipariş incelemesi).
- [ ] VPS sağlayıcısı/bölgesi ve aylık bütçe.
- [ ] Verimor 90 SIP kanalı ve 20 DID teyidi.
- [ ] Supabase Pro compute seviyesi (Small/Medium).
- [ ] Fish Audio ücretli model mi, ücretsiz model mi kalıcı olacak?
- [ ] Ses kaydı/transcript/audit/mesaj retention süreleri.

---

## 12. Ölçüm Altyapısı Uygulama Planı
Bu plan, dokümanın başındaki **“Başlangıç: Ölçüm Altyapısı Uygulama Planı (Faz M0–M7)”** bölümünde ayrıntılı olarak yer alır. Uygulama sırası:
1. Faz M0 — Mevcut verilerle başlangıç raporu
2. Faz M1 — Merkezi `usage_events` / `provider_prices` tabloları
3. Faz M2 — Metin kanalları (WhatsApp / Instagram / SMS) maliyet eşleşmesi
4. Faz M3 — Telefon token, STT/TTS ve çağrı telemetrisi
5. Faz M4 — Eşzamanlılık, gecikme ve hata ölçümü
6. Faz M5 — Sipariş doğruluk örneklemi
7. Faz M6 — Günlük pilot raporu ve alarmlar
8. Faz M7 — 4 esnaf pilotu ve 20 esnaf ölçek testi

---

## 13. Çok Esnaflı WhatsApp Grup Köprüsü Planı (Canlı Öncesi Zorunlu)

### 13.1 Mevcut durum ve neden yetersiz?
- Şu an `apps/whatsapp-group-bridge` **tek oturumlu** çalışır:
  - Tek `BRIDGE_AUTH_DIR` ve tek WhatsApp Web bağlantısı vardır.
  - API tek `WHATSAPP_GROUP_API_URL` kullanır.
  - Panelde yalnızca tenant bazlı `tenant_settings.whatsapp_group_id` alanı vardır.
- Bu yapı demo/test için yeterlidir; ancak 30 esnaflı canlıda uygun değildir:
  - Tek köprü hesabının 30 ayrı gruba üye olması gerekir.
  - Bir esnafın grubu ile diğerinin grubu aynı WhatsApp hesabı üzerinden yönetilir; tenant izolasyonu ve hesap güvenliği zayıflar.
  - Bir hesabın kısıtlanması tüm esnafların grup bildirimini etkiler.
- Meta Cloud API normal WhatsApp gruplarına gönderim desteklemez; köprü zorunludur (Baileys/WhatsApp Web).

### 13.2 Hedef mimari
Her esnaf (tenant) kendi WhatsApp hesabı ve kendi grubuyla izole çalışmalı:

- **Merkezi çok oturumlu köprü (önerilen):**
  - `apps/whatsapp-group-bridge` içinde `tenantId` başına ayrı Baileys oturumu ve ayrı `auth/<tenantId>/` klasörü.
  - Bellekte `Map<tenantId, WASocket>`; her oturum kendi QR/bağlantı durumunu yönetir.
  - Bir oturumun kopması diğer esnafların oturumunu etkilemez.
- **Alternatif:** Esnaf başına ayrı köprü servisi/instance; API tenant ayarındaki köprü URL'sine gönderir. Operasyon yükü daha fazladır; pilot sonrası değerlendirilir.
- **Esnaf hesabı:** Her esnaf kendi normal WhatsApp numarasını panelden QR ile bağlar; müşteriye ait Meta Cloud API numarası köprüye bağlanmaz.
- **Grup üyeliği:** Esnafın köprü hesabı kendi bildirim grubunda üye olmalıdır; çalışanlar/ortaklar gruba eklenir. Bir esnafın köprü hesabı başka esnafın grubuna eklenmez.
- **Grup seçimi:** Esnaf panelde QR bağlantısı sonrası kendi gruplarını listeden seçer; `...@g.us` JID'si otomatik kaydedilir. Manuel JID girişi yalnızca yedek/admin seçeneği olarak kalır.

### 13.3 Planlanan endpoint/DB/panel değişiklikleri
- Bridge:
  - `POST /sessions/:tenantId/connect` → o esnaf için QR/oturum başlatır.
  - `GET /sessions/:tenantId/status` → bağlantı durumu (`connected`, `qr_required`, hata).
  - `GET /sessions/:tenantId/groups` → yalnız o esnaf hesabının grupları (JID + ad).
  - `POST /sessions/:tenantId/logout` → esnafın oturumunu kapatır, auth klasörünü temizler.
  - `POST /send` → `{ tenantId, groupId, message }`; tenantId'ye ait soketle gönderir; başka tenant soketi kullanmaz.
  - API key/tenant yetkilendirmesi; yanıtlarda PII/secret döndürülmez.
- Vault/DB:
  - `tenant_settings`: `whatsapp_group_enabled`, `whatsapp_group_id` yanında `whatsapp_bridge_status`, `whatsapp_bridge_connected_at`, `whatsapp_bridge_last_error`, `whatsapp_group_name` gibi durum alanları (şifre/token saklanmaz).
  - Bridge oturumları kalıcı diskte ayrı klasörlerde; yedekleme/şifreleme ve erişim kontrolü.
- API:
  - `WhatsAppGroupProvider` tenant bazlı durum/URL çözümü; oturum yoksa net hata (`WHATSAPP_GROUP_SESSION_NOT_CONNECTED`).
  - Panel için API endpoint'leri: QR başlat, durum, grupları listele, seçili grubu kaydet, logout.
- Panel:
  - **Ayarlar → Bildirimler → WhatsApp Grubu** altında "QR ile Bağlan", "Durum", "Grupları Getir" ve grup seçici.
  - Esnaf yalnızca kendi hesabının gruplarını görebilir; başka tenant grubu listelenmez.
- Zamanlayıcı/operasyon:
  - Oturum başına yeniden bağlanma, QR yenileme, hata logu; health alanı.
  - 30+ oturum için bellek/CPU/disk kapasite testi; oturum sayısı ve disk kullanımı izleme.
  - Esnaf ayrıldığında logout/auth temizliği ve panelden erişim kaldırma.

### 13.4 Güvenlik ve riskler
- Baileys resmi Meta Cloud API değildir; WhatsApp Web tabanlıdır. Hesap kısıtlanma/ban riski vardır.
- Her esnaf için ayrı WhatsApp numarası/hesabı kullanılmalı; ana müşteri hattı veya başka esnafın hesabı köprüye bağlanmamalı.
- Testte arkadaş hesabı kullanılacaksa yalnızca test grubu ve açık rıza ile; test sonunda cihaz bağlantısı kaldırılmalı.
- Auth klasörleri git'e eklenmez; diskte yalnızca yetkili servis erişebilmeli; yedekler şifreli tutulmalı.
- Grup bildirimleri müşteri adı/adresi gibi kişisel veri içerebilir; sadece esnafın kendi ekibiyle paylaşılır, KVKK/retention kurallarına uyulur.
- Bir tenant'ın `groupId`'si ile başka tenant oturumu üzerinden gönderim yapılmasını engelleyen testler zorunlu.

### 13.5 Uygulama fazları
- **Faz A (tamamlandı):** Tek oturumlu test köprüsü, QR + `/groups` + `/send` + API provider.
- **Faz B (canlı öncesi):** Çok oturumlu köprü, tenant bazlı auth/QR/status/groups/logout, API panel endpoint'leri, grup seçici.
- **Faz C (pilot):** 4 esnafla QR bağlama, grup seçimi, izolasyon ve reconnect testi; yedekleme/rollback tatbikatı.
- **Faz D (ölçek):** 20-30 esnaf oturum yükü, disk/CPU izleme, kısıtlanma/ yeniden bağlanma runbook'u.

### 13.6 Kabul kriterleri
- [ ] Her esnaf yalnızca kendi QR'ı ile kendi hesabını bağlayabiliyor.
- [ ] Bir esnafın `/groups` çıktısında başka esnafın grubu görünmüyor.
- [ ] `POST /send` yalnızca aynı tenant oturumunu kullanıyor; çapraz tenant gönderimi reddediliyor.
- [ ] Bir oturumun bağlantısı kesildiğinde diğer oturumlar etkilenmiyor.
- [ ] QR yenileme, reconnect, logout ve auth temizliği çalışıyor.
- [ ] API key/secret ve auth klasörleri git'e girmiyor; loglarda secret/PII yok.
- [ ] Pilot esnaflarda sipariş → grup bildirimi smoke testi başarılı; `ai_events` durumu `sent`.
- [ ] Bu maddeler tamamlanmadan 30 esnaflı canlı grup bildirimi açılmıyor.

---

## 14. Kargo Entegrasyonu Canlıya Geçiş Planı (Canlı Öncesi Zorunlu)

### 14.1 Mevcut durum
- `MockCargoProvider` (`mock` / "Test Kargo (Sandbox)") panel → kargo gönderimi → müşteri bildirimi → takip durumu → teslim akışını ücretsiz test etmek için kullanılabilir.
- Mock sağlayıcı API anahtarı istemez; `createShipment` `MOCK-...` takip numarası üretir, `checkStatus` her sorguda durumu ilerletir.
- Mock yalnızca geliştirme/test içindir; gerçek gönderi, barkod, taşıyıcı entegrasyonu veya canlı müşteri bildirimi yerine geçmez.
- Gerçek taşıyıcı adapter’ları (`yurtici`, `mng`, `aras`, `surat`, `ptt`, `dhl`) henüz resmi API sözleşmeleriyle doğrulanmış değildir; canlıda doğrudan kullanılmamalıdır.
- Sipariş durumu DB enum’unda `shipped` küçük harftir; kargo güncellemeleri bu değeri kullanmalı ve DB update hatası sessizce yutulmamalıdır.

### 14.2 Canlıya geçmeden yapılacaklar
- [ ] İlk gerçek taşıyıcı/entegratör seçilecek (öneri: MNG ApiZone / sandbox; alternatif: Navlungo test ortamı veya sözleşmeli taşıyıcı).
- [ ] Resmi API dokümanı, test ortamı bilgileri ve hata kodu listesi taşıyıcıdan yazılı alınacak.
- [ ] Adapter resmi protokole göre yeniden yazılacak: kimlik doğrulama/token, gönderi oluşturma, barkod/etiket, iptal, takip.
- [ ] Test ortamı kimlik bilgileri `cargo_integrations` içinde tenant bazlı saklanacak; canlı anahtarlar ayrı tutulacak.
- [ ] Gönderi alanları doğrulanacak: alıcı adı/telefon/adres, il/ilçe, ağırlık/desi, ürün adedi, sipariş referansı, COD tutarı.
- [ ] COD dışı siparişlerde `payment_status` yanlışlıkla `paid` yapılmayacak; sipariş durumu ve ödeme durumu ayrı kurallarla yönetilecek.
- [ ] Taşıyıcı durumları uygulama durumlarına doğru maplenecek: `pending`, `in_transit`, `at_branch`, `out_for_delivery`, `delivered`, `failed`.
- [ ] Sipariş oluşturma ve durum güncellemeleri idempotent olacak; çift tıklama/tekrar denemede mükerrer gönderi oluşmayacak.
- [ ] DB update başarısızsa müşteriye kargo mesajı gönderilmeyecek, modalda hata gösterilecek ve log/alarm üretilecek.
- [ ] Durum sorgulama için polling ve/veya webhook akışı; imza doğrulaması, tekrar deneme ve oran sınırı eklenecek.
- [ ] Gerçek takip URL’si taşıyıcıya göre üretilecek; mock için boş kalacak.
- [ ] Müşteri kargo mesajında esnaf imzası `tenants.company_name` üzerinden yazılacak; boşsa güvenli fallback kullanılacak.
- [ ] WhatsApp müşteri bildirimi için Meta Live mod, izinli/test alıcı listesi ve 24 saat dışı template kuralları tamamlanacak.
- [ ] Instagram bildirimi için 24 saat penceresi ve fallback davranışı test edilecek.
- [ ] Kargo mesajındaki `Takip No` ve esnaf imzası canlı öncesi müşteriye giden örnek mesajda doğrulanacak.

### 14.3 Uygulama fazları
- **Faz A (tamamlandı):** Mock/Sandbox sağlayıcı, panel seçimi, gönderim, takip simülasyonu, müşteri bildirimi.
- **Faz B (canlı öncesi):** Sipariş status/update hata düzeltmeleri, modal özeti, esnaf imzası, bildirim hata görünürlüğü.
- **Faz C (entegrasyon):** Seçilen taşıyıcının resmi adapter’ı + sandbox’ta gönderi/barkod/takip testi.
- **Faz D (pilot):** 1-2 test siparişiyle gerçek takip, teslim, iade/iptal ve hata senaryoları.
- **Faz E (canlı):** Tenant bazlı gerçek kimlik bilgileri, alarm/izleme ve runbook ile açılış.

### 14.4 Kabul kriterleri
- [ ] Mock dışı gerçek bir taşıyıcı sandbox’ında gönderi oluşturulup takip numarası alınabiliyor.
- [ ] Sipariş `shipped` durumuna geçiyor, aktif listeden çıkıp geçmiş siparişlerde görünüyor.
- [ ] Başarısız DB güncellemesinde müşteriye yanlış kargo bildirimi gitmiyor.
- [ ] Kargola modalında canlı kargo firma adı, il/ilçe, ürün özeti, ödeme bilgisi ve başarılı takip numarası görünüyor.
- [ ] Müşteri mesajının sonunda esnafın işletme adı yazıyor.
- [ ] Gerçek takip durumları panel/dashboard ve müşteri bildirimlerine doğru yansıyor.
- [ ] COD, iptal/iade ve taşıyıcı hata senaryoları test edilmiş.
- [ ] Canlı API anahtarları repoda yok; loglarda secret/PII yok.

### 14.5 Operasyonel bildirim notları
- Otomatik fiş yalnızca `ORDER_CREATED` için kuyruğa alınır; diğer sipariş olayları otomatik fiş üretmez. `print_jobs` idempotent olmalı; gerçek yazıcı worker'ı canlı öncesi ayrıca tamamlanmalıdır.
- Aynı sipariş için tekrar Kargola çağrısı yeni gönderi/bildirim oluşturmamalı; mevcut takip numarası dönmelidir.
- Kargo müşteri bildirimi başarısızsa modalda uyarı gösterilmeli; WhatsApp/SMS fallback sonuçları loglanmalıdır.
- Instagram standardı 24 saattir; süre uzatılamaz. `HUMAN_AGENT` yalnızca insan temsilcinin manuel cevabı içindir; otomatik kargo bildirimi için kullanılamaz. 24 saat dışında Instagram atlanır, WhatsApp onaylı şablon/SMS/telefon fallback uygulanır.
- Verimor SMS gönderimi `GET /v2/send` yerine `POST /v2/send.json` JSON gövdesiyle yapılır; GET 31.12.2026 itibarıyla kapatılacaktır. Şifre URL'e yazılmaz; hata yanıtları düz metin olarak işlenir.
- Telefon `add_item` aracında ekleme için `mode: "add"`, toplam miktar değişimi için `mode: "set"` kullanılır; mevcut ürün adedi yanlışlıkla sıfırlanmamalıdır.

### 14.6 Telefon AI / TTS / LLM Canlı Öncesi Notları
- Fish Audio `s2.1-pro` ve `s2.1-pro-free` aynı S2.1 Pro modelidir; ücretli sürüm TTFA/DPA garantili, ücretsiz sürüm 0$ / fair-use ve garantisizdir. Test aşamasında fallback zinciri (`Fish paid → Fish free → OpenAI TTS`) korunuyor.
- [ ] Canlıya geçerken Fish Audio bakiyesi yüklendi veya ücretli/ücretsiz model kararı verildi; Fish 402/401/429 fallback davranışı gerçek aramada doğrulandı.
- [ ] DeepSeek gecikmesi tekrar ederse API/network/kota kontrolü yapıldı; Gemini fallback / `PIPELINE_LLM=gemini` testi ve `llmTtftMs` / `APIConnectionError` karşılaştırması kaydedildi.
- [ ] `confirm_order` / `set_birthday` sonrası deterministik kısa cevap ihtiyacı gözden geçirildi (şu an ertelendi; tool öncesi ilk LLM beklemesini çözmediği unutulmamalı).
- [ ] Event loop blokları (`eventLoopBlockedCount` / `eventLoopMaxLagMs`) ve EOU süreleri (`eouMs`) canlı izleme panosunda takip ediliyor; tekrar ederse CPU profili/async iş yükü planı uygulanacak.
