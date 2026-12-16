# Gemini Live Alternatif Telefon Hattı — Pilot Planı

## Amaç
Mevcut Verimor SIP → LiveKit SIP → LiveKit Agents pipeline (Deepgram + DeepSeek + FishAudio) hattını bozmadan, Gemini Live realtime modelinin telefon kalitesini ayrı bir test hattında değerlendirmek.

Bu doküman uygulama talimatı değil, pilot karar dokümanıdır. Gemini Live kodu bu aşamada aktif hatta bağlanmayacak.

## Mevcut Durum
- Üretim hattı: Verimor SIP → LiveKit SIP trunk → `apps/livekit-agent-pipeline` → BVC → Silero VAD → Deepgram nova-3 → DeepSeek → FishAudio → Verimor.
- `apps/livekit-agent` içinde Gemini Live realtime kodu var:
  - `google.realtime.RealtimeModel`
  - Varsayılan model: `gemini-3.8-live`
  - Ses: `Aoede`
- Bu ajan şu an aktif değil; mevcut pipeline'ın IVR açılışı, DTMF, kayıt, watchdog, sipariş araçları ve Verimor akışı burada yok.

## Neden Ayrı Pilot?
- Realtime model STT+LLM+TTS'i tek oturumda birleştirir; gecikme avantajı olabilir.
- Buna karşılık araç çağrıları, Türkçe sipariş doğruluğu, DTMF/IVR, kesinti yönetimi, kayıt ve maliyet davranışı mevcut hattan farklıdır.
- Üretim numarası ve trunk ayarları değiştirilmeden denenmelidir.

## Önerilen Pilot Mimarisi
1. Ayrı LiveKit projesi veya ayrı ajan deployment'ı.
2. Ayrı test DID'i (Verimor üzerinden ikinci numara) veya yalnızca WebRTC test odası.
3. Gemini Live ajanı yalnızca test DID'ine bağlanır; üretim trunk'ına dokunulmaz.
4. Sipariş araçları aynı `order-ai` API'sine gider; test tenant veya test müşteri numarası kullanılır.
5. IVR/DTMF, kayıt ve watchdog davranışı Gemini ajanına ayrıca eklenmeden telefon pilotu başlatılmaz.

## Değerlendirme Kriterleri
- Türkçe STT doğruluğu: ürün adı, miktar, adres, telefon, ödeme.
- Sipariş başarı oranı ve yanlış sipariş oranı.
- Uçtan uca gecikme: kullanıcı konuşması bitti → ilk ses.
- Kesinti (barge-in) ve sıra alma davranışı.
- Araç çağrısı güvenilirliği ve hata toparlama.
- DTMF/IVR, kayıt ve watchdog uyumu.
- Dakika maliyeti ve eşzamanlı çağrı kapasitesi.
- Deepgram/OpenAI yedekli hattan gözlemlenebilirlik ve alarm üretme kolaylığı.

## Riskler
- Realtime modelin Türkçe kısa cevapları yanlış transkribe etmesi.
- Araç çağrılarının mevcut pipeline'a göre daha zor kontrol edilmesi.
- IVR/DTMF ve kayıt akışının yeniden yazılması gerekmesi.
- Maliyetin ses süresiyle doğrusal artması.
- İki hattın aynı anda bakım yükü oluşturması.

## Aşamalı Pilot
1. WebRTC test odasında yalnızca konuşma ve araç çağrısı testi.
2. Test DID ile gerçek telefon hattı testi; IVR/DTMF olmadan.
3. IVR/DTMF, kayıt ve watchdog eklenmiş test DID testi.
4. En az 20 gerçek sipariş senaryosu ve 50 çağrılık karşılaştırma.
5. Ancak tüm kriterler mevcut hattan belirgin iyi ise ayrı hat olarak canlıya alma kararı.

## Karar
Gemini Live şimdilik yalnızca alternatif pilot olarak kalır. Öncelik, mevcut pipeline'da STT yedekliliği, metrikler, alarm ve event-loop profili ile üretim güvenilirliğini artırmaktır.
