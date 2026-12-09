-- 0083 — ciclo de preço da Kelogel, só no worker, sem tela.
--
-- A cada minuto o job olha a oferta em destaque. Se esse preço tem margem positiva
-- e está abaixo do nosso, desce até ele, fica 2 horas e volta para o piso
-- (sugerido da Medforma × 0,90), o mínimo que a marca deixa. Depois espera 1 hora
-- no piso antes de poder descer de novo. Anúncio inativo não entra.

create table if not exists kelogel_dips (
  tenant_id         uuid not null references tenants(id),
  seller_sku        text not null,
  asin              text not null,
  floor_price       numeric(12,2) not null,
  hold_minutes      int not null default 120,
  rest_minutes      int not null default 60,
  enabled           boolean not null default true,
  phase             text not null default 'rest',
  phase_started_at  timestamptz,
  last_set_price    numeric(12,2),
  last_set_at       timestamptz,
  last_error        text,
  updated_at        timestamptz not null default now(),
  primary key (tenant_id, seller_sku),
  constraint kelogel_dips_phase check (phase in ('rest', 'low')),
  constraint kelogel_dips_floor check (floor_price > 0),
  constraint kelogel_dips_tempo check (hold_minutes between 30 and 240 and rest_minutes between 30 and 240)
);

alter table kelogel_dips enable row level security;
grant select, insert, update, delete on kelogel_dips to service_role;

insert into kelogel_dips (tenant_id, seller_sku, asin, floor_price)
select m.tenant_id, m.seller_sku, m.asin, v.floor_price
from sku_map m
join (values
  ('KELOGEL-AREOLAR', 114.21),
  ('KELOGEL-TMAMA', 269.01),
  ('KELOGEL3X70', 121.91),
  ('TAPESILICONE4X1,5', 94.41)
) as v(seller_sku, floor_price) on v.seller_sku = m.seller_sku
where m.asin is not null
on conflict (tenant_id, seller_sku) do nothing;
