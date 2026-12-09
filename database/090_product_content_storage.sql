-- Ürün içeriği ve saklama bilgileri
alter table products add column if not exists ingredients text;
alter table products add column if not exists storage_note text;

-- İşletme geneli saklama talimatı (ürün bazlı storage_note önceliklidir)
alter table tenant_settings add column if not exists storage_instructions text;
