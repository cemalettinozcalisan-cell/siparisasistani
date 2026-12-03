-- 087: WhatsApp konuşma mesaj sayacı RPC'si
-- Yeni Supabase projesinde eksik olan fonksiyonu idempotent şekilde ekler.
-- Mevcut mesaj/konuşma kayıtlarını değiştirmez; sadece yeni mesajlarda sayaç artar.

create or replace function public.increment_message_count(conv_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update whatsapp_conversations
     set message_count = coalesce(message_count, 0) + 1
   where id = conv_id;
$$;

grant execute on function public.increment_message_count(uuid) to authenticated, service_role;
