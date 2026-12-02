-- 085: Legacy settings compatibility table (payment/business-knowledge components)
create table if not exists public.settings (
  id                       uuid primary key default gen_random_uuid(),
  tenant_id                uuid not null unique references public.tenants(id) on delete cascade,
  voice_gender             text not null default 'female',
  printer_enabled          boolean not null default false,
  whatsapp_group_enabled   boolean not null default false,
  payment_paytr            boolean not null default false,
  payment_iyzico           boolean not null default false,
  payment_website          boolean not null default false,
  website_url              text,
  callback_enabled         boolean not null default true,
  human_transfer_enabled   boolean not null default true,
  voice_recording_enabled  boolean not null default false,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);

alter table public.settings enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'settings'
      and policyname = 'tenant_isolation_settings_v2'
  ) then
    create policy tenant_isolation_settings_v2 on public.settings
      for all using (tenant_id = auth.uid()::uuid);
  end if;
end $$;
