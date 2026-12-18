-- Müşteri fatura bilgisi: vergi dairesi
alter table if exists customers add column if not exists tax_office text;

-- Eski Kangal Sucuk adını yeni Dana Kangal Sucuk ürününe alias olarak bağla.
insert into product_aliases (tenant_id, product_id, alias)
select p.tenant_id, p.id, 'Kangal Sucuk'
from products p
where p.product_name = 'Dana Kangal Sucuk'
  and p.active = true
  and p.deleted_at is null
on conflict (tenant_id, alias) do nothing;
