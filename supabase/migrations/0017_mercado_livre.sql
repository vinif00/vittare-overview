-- ============================================================
-- 0017_mercado_livre.sql — Canal Mercado Livre: tabelas próprias, apartadas da Amazon
--
-- Plano completo: docs/PLANO_MERCADO_LIVRE.md
--
-- REGRA DESTE ARQUIVO: é ADITIVO. Só `create table/index/policy` com nome novo.
-- Nenhum `alter table` em tabela existente, nenhum `create or replace view` de view existente,
-- nenhuma alteração em refresh_dashboard(). Aplicar isto em produção não muda uma linha do que
-- a Amazon lê hoje — as tabelas ficam vazias e ninguém as consulta enquanto o site não tiver a flag.
--
-- O que o ML compartilha com a Amazon: SÓ o custo das notas fiscais
--   (itens_nfe → v_purchase_items / v_products / v_product_unit_cost_cached), sempre em leitura.
-- Tudo o mais é duplicado: ml_settings (não usa settings), ml_items (não usa sku_map),
-- ml_orders/ml_order_items (não usam amazon_orders), ml_billing_charges (não usa financial_events).
--
-- As views de margem/cobertura/conversão ficam na 0018_ml_views.sql (Fase C/D).
-- ============================================================

-- ---------- Credenciais OAuth ----------
-- O refresh token do ML é de USO ÚNICO: cada renovação devolve um novo e invalida o anterior.
-- Por isso ele mora aqui (e não no .env, como o da Amazon): o worker precisa reescrevê-lo.
-- updated_at serve de lock otimista contra duas renovações concorrentes.
create table if not exists ml_credentials (
  tenant_id      uuid primary key references tenants(id),
  ml_user_id     text,                                  -- id numérico do vendedor (GET /users/me)
  access_token   text,
  refresh_token  text,
  expires_at     timestamptz,                           -- access_token dura 6 h
  scopes         text,
  updated_at     timestamptz not null default now()
);

-- ---------- Configurações do canal (cópia independente de `settings`) ----------
-- Mudar o imposto/lead time do ML não pode mexer no da Amazon, e vice-versa.
create table if not exists ml_settings (
  tenant_id            uuid primary key references tenants(id),
  cost_method          text not null default 'stock',   -- stock | avg | last (mesma semântica da 0004)
  tax_pct              numeric(6,4) not null default 0,
  lead_time_days       int not null default 30,
  coverage_target_days int not null default 45,
  stock_alert_days     int not null default 14,
  timezone             text not null default 'America/Sao_Paulo',
  updated_at           timestamptz not null default now()
);

-- ---------- Anúncios (é o "sku_map" do ML: mapeia anúncio → produto/EAN) ----------
create table if not exists ml_items (
  tenant_id           uuid not null references tenants(id),
  item_id             text not null,                    -- MLB...
  variation_id        text not null default '',         -- '' quando o anúncio não tem variações
  seller_sku          text,                             -- SKU do vendedor (pode vir vazio no ML)
  inventory_id        text,                             -- código do item no Full (estoque)
  product_id          text,                             -- = v_products.product_id (EAN) — vínculo com o custo
  units_per_sku       numeric not null default 1,       -- kit/fardo, igual ao sku_map.units_per_sku (0008)
  title               text,
  status              text,                             -- active | paused | closed
  sub_status          text,
  listing_type_id     text,                             -- gold_pro (clássico/premium) etc.
  logistic_type       text,                             -- fulfillment (Full) | self_service (Flex) | drop_off | ...
  condition           text,
  price               numeric(12,2),
  base_price          numeric(12,2),
  available_quantity  int,
  sold_quantity       int,
  catalog_product_id  text,
  permalink           text,
  thumbnail           text,
  raw                 jsonb,
  synced_at           timestamptz not null default now(),
  primary key (tenant_id, item_id, variation_id)
);
create index if not exists ml_items_sku_idx     on ml_items (tenant_id, seller_sku);
create index if not exists ml_items_product_idx on ml_items (tenant_id, product_id);
create index if not exists ml_items_inv_idx     on ml_items (tenant_id, inventory_id);

-- ---------- Pedidos ----------
create table if not exists ml_orders (
  tenant_id            uuid not null references tenants(id),
  order_id             text not null,
  date_created         timestamptz not null,
  date_closed          timestamptz,
  last_updated         timestamptz,
  status               text,                            -- confirmed | payment_required | paid | cancelled
  status_detail        text,
  pack_id              text,                            -- carrinho: vários pedidos num envio
  shipping_id          text,
  buyer_nickname       text,
  total_amount         numeric(12,2),                   -- produtos, sem frete
  paid_amount          numeric(12,2),                   -- o que o comprador pagou (com frete)
  coupon_amount        numeric(12,2) not null default 0,
  shipping_cost_buyer  numeric(12,2) not null default 0,
  shipping_cost_seller numeric(12,2) not null default 0,-- /shipments/{id}/costs → senders[].cost
  shipping_status      text,
  shipping_synced      boolean not null default false,  -- frete já buscado? (evita rebuscar shipment)
  tags                 text[],
  raw                  jsonb,
  synced_at            timestamptz not null default now(),
  primary key (tenant_id, order_id)
);
create index if not exists ml_orders_date_idx    on ml_orders (tenant_id, date_created desc);
create index if not exists ml_orders_updated_idx on ml_orders (tenant_id, last_updated desc);

create table if not exists ml_order_items (
  tenant_id        uuid not null references tenants(id),
  order_item_id    text not null,                       -- order_id:item_id:variation_id
  order_id         text not null,
  item_id          text,
  variation_id     text not null default '',
  seller_sku       text,
  title            text,
  quantity         int not null default 0,
  unit_price       numeric(12,2) not null default 0,
  full_unit_price  numeric(12,2),                       -- preço sem desconto/cupom
  sale_fee         numeric(12,2) not null default 0,    -- comissão POR UNIDADE (o ML devolve assim)
  listing_type_id  text,
  raw              jsonb,
  synced_at        timestamptz not null default now(),
  primary key (tenant_id, order_item_id),
  foreign key (tenant_id, order_id) references ml_orders(tenant_id, order_id) on delete cascade
);
create index if not exists ml_order_items_sku_idx   on ml_order_items (tenant_id, seller_sku);
create index if not exists ml_order_items_item_idx  on ml_order_items (tenant_id, item_id);
create index if not exists ml_order_items_order_idx on ml_order_items (tenant_id, order_id);

-- ---------- Faturamento (taxas reais do fechamento mensal) ----------
-- Equivalente ao financial_events da Amazon. charge_id = id do ML quando existir,
-- senão sha1 determinístico (stableId) de período+documento+linha.
create table if not exists ml_billing_charges (
  tenant_id    uuid not null references tenants(id),
  charge_id    text not null,
  period_key   date,                                    -- primeiro dia do período (2026-09-01)
  document_id  text,
  order_id     text,
  item_id      text,
  charge_type  text,                                    -- comissão | tarifa por venda | envio | bonificação | imposto
  detail       text,
  amount       numeric(12,2) not null default 0,        -- negativo = custo do vendedor
  currency     text not null default 'BRL',
  charged_at   timestamptz,
  raw          jsonb,
  synced_at    timestamptz not null default now(),
  primary key (tenant_id, charge_id)
);
create index if not exists ml_billing_order_idx  on ml_billing_charges (tenant_id, order_id);
create index if not exists ml_billing_period_idx on ml_billing_charges (tenant_id, period_key desc);

-- ---------- Estoque Full ----------
create table if not exists ml_inventory_snapshots (
  tenant_id            uuid not null references tenants(id),
  snapshot_at          timestamptz not null,
  inventory_id         text not null,
  item_id              text,
  seller_sku           text,
  available_qty        int not null default 0,          -- disponível para venda
  not_available_qty    int not null default 0,          -- danificado, em transferência, perdido...
  total_qty            int not null default 0,
  not_available_detail jsonb,
  raw                  jsonb,
  primary key (tenant_id, snapshot_at, inventory_id)
);
create index if not exists ml_inventory_latest_idx on ml_inventory_snapshots (tenant_id, snapshot_at desc);

-- ---------- Visitas por anúncio ----------
-- /items/{id}/visits/time_window: visitas ÚNICAS por dia, atraso de até 48 h, janela máxima de 150 dias.
-- Não confundir nem somar com traffic_daily (sessões da Amazon) — métricas diferentes, canais diferentes.
create table if not exists ml_visits_daily (
  tenant_id  uuid not null references tenants(id),
  date       date not null,
  item_id    text not null,
  visits     int not null default 0,
  synced_at  timestamptz not null default now(),
  primary key (tenant_id, date, item_id)
);
create index if not exists ml_visits_date_idx on ml_visits_daily (tenant_id, date desc);

-- ---------- RLS (mesmo formato da 0003) ----------
do $$
declare t text;
begin
  foreach t in array array[
    'ml_settings','ml_items','ml_orders','ml_order_items',
    'ml_billing_charges','ml_inventory_snapshots','ml_visits_daily'
  ] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists %I_tenant_select on %I', t, t);
    execute format(
      'create policy %I_tenant_select on %I for select using (tenant_id = current_tenant_id())', t, t);
  end loop;
end $$;

-- Escrita pela UI só onde faz sentido (configurações do canal e vínculo anúncio → produto)
drop policy if exists ml_settings_tenant_update on ml_settings;
create policy ml_settings_tenant_update on ml_settings
  for update using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());

drop policy if exists ml_items_tenant_update on ml_items;
create policy ml_items_tenant_update on ml_items
  for update using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());

-- ml_credentials: RLS ligada e SEM policy — nem o usuário logado lê o token. Só o service_role (worker).
alter table ml_credentials enable row level security;

-- Linha de configuração para os tenants existentes (idempotente)
insert into ml_settings (tenant_id)
select id from tenants
on conflict (tenant_id) do nothing;
