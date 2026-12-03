-- 088: channel_health bildirim tipi
-- Kanal sağlığı uyarıları notifications tablosuna yazılırken kullanılır.
-- Additive migration: mevcut enum değerleri ve veriler korunur.

alter type notification_type add value if not exists 'channel_health';
