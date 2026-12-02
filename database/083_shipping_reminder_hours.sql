-- 083: Kargoya verilmeyen sipariş hatırlatma süresi
alter table public.tenant_settings
  add column if not exists shipping_reminder_hours integer not null default 6;
