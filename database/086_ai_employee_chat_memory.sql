-- 086: AI Calisanim kalici sohbet hafizasi
create table if not exists public.ai_employee_chat_sessions (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  user_id     text,
  session_id  text not null,
  summary     text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (tenant_id, session_id)
);

create index if not exists idx_ai_emp_chat_sessions_tenant
  on public.ai_employee_chat_sessions(tenant_id, updated_at desc);

create table if not exists public.ai_employee_chat_messages (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  user_id       text,
  session_id    text not null,
  role          text not null check (role in ('user', 'assistant', 'tool')),
  content       text not null default '',
  tool_result   jsonb,
  natural_reply text,
  created_at    timestamptz not null default now()
);

create index if not exists idx_ai_emp_chat_messages_session
  on public.ai_employee_chat_messages(tenant_id, session_id, created_at asc);

alter table public.ai_employee_chat_sessions enable row level security;
alter table public.ai_employee_chat_messages enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'ai_employee_chat_sessions'
      and policyname = 'tenant_isolation_ai_emp_chat_sessions'
  ) then
    create policy tenant_isolation_ai_emp_chat_sessions on public.ai_employee_chat_sessions
      for all using (tenant_id = auth.uid()::uuid);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'ai_employee_chat_messages'
      and policyname = 'tenant_isolation_ai_emp_chat_messages'
  ) then
    create policy tenant_isolation_ai_emp_chat_messages on public.ai_employee_chat_messages
      for all using (tenant_id = auth.uid()::uuid);
  end if;
end $$;
