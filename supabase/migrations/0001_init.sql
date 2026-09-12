-- ============================================================
-- 0001_init.sql — Schema base do dashboard Amazon Seller
-- Rode no SQL Editor do Supabase ou via `supabase db push`.
-- Tudo é multi-tenant desde o dia 1 (coluna tenant_id em toda tabela).
-- ============================================================

create extension if not exists pgcrypto;

-- ------------------------------------------------------------
-- Tenants e perfis
-- ------------------------------------------------------------
create table if not exists tenants (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  created_at  timestamptz not null default now()
);

-- Um perfil por usuário do Supabase Auth, apontando para o tenant.
create table if not exists profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  tenant_id   uuid not null references tenants(id),
  email       text,
  role        text not null default 'owner',   -- owner | member
  created_at  timestamptz not null default now()
);

create table if not exists settings (
  tenant_id            uuid primary key references tenants(id),
  cost_method          text not null default 'stock',    -- stock | avg | last (ver 0004)
  tax_pct              numeric(6,4) not null default 0,  -- ex.: 0.06 = 6% sobre receita líquida
  refresh_hours        int not null default 2,
  lead_time_days       int not null default 30,          -- fornecedor → vendável na Amazon
  coverage_target_days int not null default 45,
  stock_alert_days     int not null default 14,
  timezone             text not null default 'America/Sao_Paulo',
  updated_at           timestamptz not null default now()
);

-- Credenciais Amazon por tenant. Em produção multi-tenant, mover refresh_token
-- para Supabase Vault. Hoje o worker lê de env vars e esta tabela fica opcional.
create table if not exists amazon_credentials (
  tenant_id       uuid primary key references tenants(id),
  seller_id       text,
  marketplace_id  text not null default 'A2Q3Y263D00KWC',
  refresh_token   text,           -- PLACEHOLDER: migrar para vault.secrets
  ads_profile_id  text,
  updated_at      timestamptz not null default now()
);

-- ------------------------------------------------------------
-- Integração com a tabela de compras JÁ EXISTENTE do usuário: public.itens_nfe
-- (uma linha por item de NF-e de entrada, com EAN, quantidade e custo final rateado)
-- ------------------------------------------------------------
-- Colunas usadas: ean, produto_id ('EAN:789...'), codigo_produto, nome_item, quantidade,
--   preco_unitario_final (custo unitário já com frete/impostos rateados), custo_total_final,
--   data_emissao, fornecedor, nota_cancelada, considerar_estoque, tipo_movimento, status_nfe.
--
-- Não existe tabela de produtos separada: o "produto" é o EAN. product_id = EAN (texto).
-- itens_nfe não tem tenant_id; enquanto houver um único tenant, as views usam o primeiro
-- tenant cadastrado. Para multi-tenant, adicionar coluna tenant_id em itens_nfe e trocar abaixo.

create or replace function default_tenant_id()
returns uuid language sql stable as $$
  select id from tenants order by created_at limit 1
$$;

-- Chave de produto: EAN; se faltar, cai para produto_id / codigo_produto
create or replace view v_purchase_items as
  select
    default_tenant_id()                                                    as tenant_id,
    coalesce(nullif(ean, ''), nullif(produto_id, ''), codigo_produto)      as product_id,
    quantidade::numeric                                                    as quantity,
    coalesce(preco_unitario_final,
             case when quantidade > 0 then custo_total_final / quantidade end,
             valor_unitario_informado)::numeric                            as unit_cost,
    data_emissao                                                           as purchased_at,
    fornecedor                                                             as supplier,
    numero_nota                                                            as invoice_number,
    chave_nfe                                                              as invoice_key,
    id                                                                     as itens_nfe_id
  from itens_nfe
  where coalesce(nota_cancelada, false) = false
    and coalesce(considerar_estoque, true) = true
    and coalesce(tipo_movimento, 'compra') = 'compra'
    and coalesce(status_nfe::text, '100') = '100'
    and coalesce(quantidade, 0) > 0;

-- Um produto por EAN, com o nome da compra mais recente
create or replace view v_products as
  select distinct on (product_id)
    tenant_id, product_id,
    case when product_id ~ '^[0-9]{8,14}$' then product_id else null end       as ean,
    name, true as active
  from (
    select default_tenant_id() as tenant_id,
           coalesce(nullif(ean, ''), nullif(produto_id, ''), codigo_produto) as product_id,
           nome_item as name, data_emissao
    from itens_nfe
    where coalesce(nota_cancelada, false) = false
  ) t
  order by product_id, data_emissao desc;

-- ------------------------------------------------------------
-- Mapa SKU ↔ ASIN ↔ EAN ↔ produto interno
-- ------------------------------------------------------------
create table if not exists sku_map (
  tenant_id            uuid not null references tenants(id),
  seller_sku           text not null,
  asin                 text,
  ean                  text,
  product_id           text,                       -- = v_products.product_id (EAN)
  title                text,
  fulfillment_channel  text,                       -- AFN (FBA) | MFN (FBM)
  status               text,
  lead_time_days       int,                        -- override por produto
  coverage_target_days int,
  updated_at           timestamptz not null default now(),
  primary key (tenant_id, seller_sku)
);
create index if not exists sku_map_asin_idx on sku_map(tenant_id, asin);

-- ------------------------------------------------------------
-- Dados brutos da Amazon (para reprocessar sem chamar a API)
-- ------------------------------------------------------------
create table if not exists raw_payloads (
  id          bigserial primary key,
  tenant_id   uuid not null references tenants(id),
  source      text not null,          -- orders | order_items | finances | report:<type> | inventory
  key         text,                   -- id natural (order id, report id...)
  payload     jsonb not null,
  fetched_at  timestamptz not null default now()
);
create index if not exists raw_payloads_src_idx on raw_payloads(tenant_id, source, fetched_at desc);

-- ------------------------------------------------------------
-- Pedidos
-- ------------------------------------------------------------
create table if not exists amazon_orders (
  tenant_id            uuid not null references tenants(id),
  amazon_order_id      text not null,
  purchase_date        timestamptz not null,
  last_updated         timestamptz not null,
  status               text not null,          -- Pending | Unshipped | Shipped | Canceled ...
  fulfillment_channel  text,                   -- AFN | MFN
  sales_channel        text,
  buyer_state          text,
  buyer_city           text,
  total_amount         numeric(12,2),
  currency             text,
  items_synced         boolean not null default false,
  raw                  jsonb,
  synced_at            timestamptz not null default now(),
  primary key (tenant_id, amazon_order_id)
);
create index if not exists amazon_orders_date_idx on amazon_orders(tenant_id, purchase_date desc);
create index if not exists amazon_orders_status_idx on amazon_orders(tenant_id, status);

create table if not exists amazon_order_items (
  tenant_id            uuid not null references tenants(id),
  order_item_id        text not null,
  amazon_order_id      text not null,
  seller_sku           text,
  asin                 text,
  title                text,
  quantity             int not null default 0,
  quantity_shipped     int not null default 0,
  item_price           numeric(12,2) not null default 0,   -- total do item (qty * unit), sem imposto
  item_tax             numeric(12,2) not null default 0,
  shipping_price       numeric(12,2) not null default 0,
  shipping_tax         numeric(12,2) not null default 0,
  promotion_discount   numeric(12,2) not null default 0,
  raw                  jsonb,
  synced_at            timestamptz not null default now(),
  primary key (tenant_id, order_item_id),
  foreign key (tenant_id, amazon_order_id) references amazon_orders(tenant_id, amazon_order_id) on delete cascade
);
create index if not exists amazon_order_items_order_idx on amazon_order_items(tenant_id, amazon_order_id);
create index if not exists amazon_order_items_asin_idx  on amazon_order_items(tenant_id, asin);

-- ------------------------------------------------------------
-- Eventos financeiros (taxas reais) — Finances API
-- ------------------------------------------------------------
create table if not exists financial_events (
  tenant_id        uuid not null references tenants(id),
  event_id         text not null,           -- hash determinístico (ver worker)
  event_group      text,                    -- Shipment | Refund | ServiceFee | Adjustment | ProductAdsPayment ...
  amazon_order_id  text,
  order_item_id    text,                    -- nem sempre disponível
  seller_sku       text,
  posted_date      timestamptz not null,
  fee_type         text not null,           -- Principal | Commission | FBAPerUnitFulfillmentFee | ShippingCharge | Promotion | Refund | CostOfAdvertising ...
  amount           numeric(12,2) not null,  -- sinal conforme a Amazon: receita +, taxa −
  currency         text,
  raw              jsonb,
  synced_at        timestamptz not null default now(),
  primary key (tenant_id, event_id)
);
create index if not exists financial_events_order_idx on financial_events(tenant_id, amazon_order_id);
create index if not exists financial_events_date_idx  on financial_events(tenant_id, posted_date desc);
create index if not exists financial_events_type_idx  on financial_events(tenant_id, fee_type);

-- ------------------------------------------------------------
-- Estimativa de taxas por SKU — Product Fees API
-- ------------------------------------------------------------
create table if not exists fee_estimates (
  tenant_id     uuid not null references tenants(id),
  seller_sku    text not null,
  price_used    numeric(12,2) not null,
  referral_fee  numeric(12,2) not null default 0,
  fba_fee       numeric(12,2) not null default 0,
  other_fees    numeric(12,2) not null default 0,
  total_fee     numeric(12,2) not null default 0,
  estimated_at  timestamptz not null default now(),
  raw           jsonb,
  primary key (tenant_id, seller_sku)
);

-- ------------------------------------------------------------
-- Tráfego e conversão por ASIN — GET_SALES_AND_TRAFFIC_REPORT
-- ------------------------------------------------------------
create table if not exists traffic_daily (
  tenant_id          uuid not null references tenants(id),
  date               date not null,
  asin               text not null,
  parent_asin        text,
  sessions           int not null default 0,
  page_views         int not null default 0,
  unit_session_pct   numeric(8,4),          -- conversão (unidades / sessões)
  buy_box_pct        numeric(8,4),
  ordered_units      int not null default 0,
  ordered_revenue    numeric(12,2) not null default 0,
  raw                jsonb,
  primary key (tenant_id, date, asin)
);

-- ------------------------------------------------------------
-- Publicidade — Amazon Ads API (Fase 4)
-- ------------------------------------------------------------
create table if not exists ads_daily (
  tenant_id      uuid not null references tenants(id),
  date           date not null,
  campaign_id    text not null,
  campaign_name  text,
  ad_group_id    text,
  asin           text not null default '',
  impressions    int not null default 0,
  clicks         int not null default 0,
  spend          numeric(12,2) not null default 0,
  sales_7d       numeric(12,2) not null default 0,
  orders_7d      int not null default 0,
  raw            jsonb,
  primary key (tenant_id, date, campaign_id, asin)
);

-- ------------------------------------------------------------
-- Estoque — FBA Inventory API / relatório
-- ------------------------------------------------------------
create table if not exists inventory_snapshots (
  tenant_id        uuid not null references tenants(id),
  snapshot_at      timestamptz not null,
  seller_sku       text not null,
  asin             text,
  fulfillable_qty  int not null default 0,
  inbound_qty      int not null default 0,   -- working + shipped + receiving
  reserved_qty     int not null default 0,
  unsellable_qty   int not null default 0,
  raw              jsonb,
  primary key (tenant_id, snapshot_at, seller_sku)
);
create index if not exists inventory_snapshots_latest_idx on inventory_snapshots(tenant_id, seller_sku, snapshot_at desc);

-- ------------------------------------------------------------
-- Log de sincronizações
-- ------------------------------------------------------------
create table if not exists sync_runs (
  id            bigserial primary key,
  tenant_id     uuid not null references tenants(id),
  job           text not null,
  started_at    timestamptz not null default now(),
  finished_at   timestamptz,
  status        text not null default 'running',   -- running | ok | error
  rows_written  int not null default 0,
  cursor        jsonb,                             -- ex.: {"lastUpdatedAfter": "..."}
  error         text
);
create index if not exists sync_runs_job_idx on sync_runs(tenant_id, job, started_at desc);

-- Cursor persistente por job (último ponto sincronizado com sucesso)
create table if not exists sync_cursors (
  tenant_id   uuid not null references tenants(id),
  job         text not null,
  cursor      jsonb not null,
  updated_at  timestamptz not null default now(),
  primary key (tenant_id, job)
);

-- ------------------------------------------------------------
-- Seed: tenant inicial + settings. Copie o uuid para TENANT_ID no .env
-- ------------------------------------------------------------
insert into tenants (name) values ('Minha loja')
  on conflict do nothing;

insert into settings (tenant_id)
  select id from tenants
  on conflict do nothing;

insert into amazon_credentials (tenant_id)
  select id from tenants
  on conflict do nothing;

-- Após criar seu usuário em Authentication → Users, rode:
-- insert into profiles (id, tenant_id, email)
--   values ('<auth.users.id>', (select id from tenants limit 1), 'seu@email.com');
