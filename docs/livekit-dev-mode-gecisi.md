# LiveKit Dev Mode Geçişi

Durum: **İleride yapılacak / şu an uygulanmadı**
Tarih: 2026-12-03
Kapsam: `apps/livekit-agent-pipeline`

## Amaç

Telefon agent'ı başlatılırken görülen şu uyarıyı kaldırmak:

```text
dev mode is deprecated and will be removed in a future release;
use `lk agent dev` instead
```

Uyarı hata değildir; mevcut agent çalışmaya devam eder. Amaç yalnızca başlatma yöntemini güncellemek.

## Kesin sınırlar

- **SDK sürümünü hemen yükseltme.**
- Önce sadece başlatma yöntemini değiştirip test et.
- Böylece gereksiz bağımlılık değişikliklerinden kaçın.
- Mevcut çalışan sesli asistan mimarisini bozma.
- `src/agent.ts` içindeki mevcut `cli.runApp()` yapısını koru.
- İlk aşamada `start` script'ine dokunma; yalnızca `dev` başlatma yöntemini değiştir.

## Mevcut durum

`apps/livekit-agent-pipeline/package.json` içindeki mevcut script:

```json
"dev": "tsx src/agent.ts dev"
```

Çalışan agent şu şekilde başlatılıyor:

```text
npm run dev
  -> tsx src/agent.ts dev
```

LiveKit SDK sürümü:

```text
@livekit/agents 1.9.3
```

Uyarı, SDK'nın eski `dev` başlatma modunu bırakmasından kaynaklanıyor. Önerilen yeni yöntem `lk agent dev`.

## Değişiklik öncesi kontroller

1. LiveKit CLI kurulu mu?
2. `lk --version` komutu çalışıyor mu?
3. `src/agent.ts` içerisinde mevcut `cli.runApp()` yapısı korunuyor mu?
4. `.env` dosyasındaki API anahtarları yüklenmeye devam ediyor mu?
5. `lk agent dev --help` ile doğru komut kullanımı doğrulandı mı?
6. CLI doğru LiveKit projesine/agent'a bağlı mı?
7. Değişiklik sırasında aktif telefon görüşmesi olmadığı doğrulandı mı?

## Ek kontrol listesi

- Eski agent process ağacı tamamen durdurulmalı.
- Sadece ana `npm` process'ini durdurmak yeterli değildir; `tsx`, worker ve job child process'leri de kapanmalı.
- Yeni başlatmada çift worker oluşmamalı.
- Logda şu satırlar görülmeli:
  - `connected to LiveKit server`
  - `registered worker`
- `.env` yüklenmesi CLI'nin çalışma dizininden etkilenmemeli.
- `API_BASE_URL`, LiveKit anahtarları, STT/TTS ayarları aynı kalmalı.
- Windows'ta npm script ve path quoting sorun çıkarmamalı.
- Telefon testinde sipariş akışı, TTS sesi ve SIP bağlantısı bozulmamalı.
- Sipariş sonrası TTS'te "hayırlı olsun" yerine "afiyet olsun" kuralı korunmalı.

## Uygulama planı

1. `apps/livekit-agent-pipeline/package.json` içindeki `dev` script'inin mevcut halini yedekle.
2. `lk agent dev` komutunun doğru varyantını `--help` ile doğrula.
3. Sadece `dev` script'ini değiştir; `start` script'ini ilk aşamada değiştirme.
4. SDK ve diğer bağımlılıkları güncelleme.
5. Aktif çağrı yokken eski agent process ağacını durdur.
6. Yeni komutla agent'ı başlat.
7. Logda worker kaydını kontrol et.
8. Telefonla kısa bir sipariş testi yap.

## Doğrulama

- `lk --version` başarılı.
- Agent logunda `registered worker` görünüyor.
- Logda yeni başlatma hatası yok.
- Tek worker var; eski process kalmamış.
- Telefon görüşmesi açılıyor.
- Sipariş akışı tamamlanıyor.
- TTS sesi çalışıyor.
- Sipariş sonunda "afiyet olsun" kullanılıyor.

## Geri alma planı

Yeni başlatma sorun çıkarırsa:

1. `dev` script'ini eski haline döndür:
   ```json
   "dev": "tsx src/agent.ts dev"
   ```
2. Yeni agent process'ini durdur.
3. Eski komutla agent'ı yeniden başlat.
4. Logda `registered worker` kontrolü yap.

SDK veya başka bağımlılık değiştirilmediği için geri dönüş düşük risklidir.

## Riskler

- Yanlış CLI komutu agent'ı başlatmayabilir.
- CLI farklı çalışma dizini kullandığı için `.env` yüklenmeyebilir.
- Eski worker tamamen kapatılmazsa çift worker oluşabilir.
- Değişiklik sırasında aktif çağrı varsa görüşme kesilebilir.

## Not

Bu iş şu an uygulanmadı. Öncelik mevcut sesli asistanı çalışır tutmak. Dev-mode geçişi ayrı ve kontrollü bir bakım adımı olarak yapılacak.
