-- 084: Panel SMS kanal anahtarı (Verimor SMS)
alter table public.tenant_settings
  add column if not exists sms_enabled boolean not null default true;
