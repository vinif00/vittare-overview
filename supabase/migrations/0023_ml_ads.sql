-- ============================================================
-- 0023_ml_ads.sql — Mercado Ads (Product Ads) por anúncio e por dia
--
-- Até aqui a publicidade do ML entrava só como total diário do faturamento (tipo PADS), sem dizer
-- em quais anúncios o dinheiro foi gasto. A API de Ads (que a conta JÁ tem acesso, advertiser 993237)
-- resolve isso. Caminho real, descoberto por sondagem (a doc pública é o que é):
--
--   GET /advertising/advertisers?product_id=PADS                    → advertiser_id
--   GET /advertising/MLB/advertisers/{adv}/product_ads/campaigns/search
--   GET /advertising/MLB/advertisers/{adv}/product_ads/ads/search
--       header  Api-Version: 2
--       params  date_from, date_to (máx. 90 dias), metrics=..., metrics_summary=true
--       métricas válidas: clicks, prints, cost, acos, roas, ctr, cpc, cvr, direct_amount,
--       indirect_amount, total_amount, direct_units_quantity, indirect_units_quantity,
--       units_quantity, direct_items_quantity, indirect_items_quantity,
--       organic_units_quantity, organic_items_quantity, sov
--
-- POR QUE ISSO SUBSTITUI O PADS NO P&L: a cobrança do faturamento entra com um dia de atraso
-- (o lançamento de 12/09 05:34 UTC refere-se ao gasto de 11/09), então o gasto caía no dia errado.
-- A API dá o gasto na data certa. O faturamento continua sendo a fonte do dinheiro de verdade e
-- vira conferência mensal — v_ml_daily_pnl passa a usar a API quando existe dado, e cai para o
-- PADS quando não existe (mesmo padrão da Amazon: Ads API se houver, senão o financeiro).
--
-- Aditivo: tabelas e views novas + redefinição de views do próprio ML. Nada da Amazon é tocado.
-- ============================================================

create table if not exists ml_ads_campaigns (
  tenant_id       uuid not null references tenants(id),
  campaign_id     text not null,
  advertiser_id   text,
  name            text,
  status          text,                       -- active | paused | idle
  strategy        text,                       -- PROFITABILITY | INCREASE | VISIBILITY
  acos_target     numeric(8,2),
  roas_target     numeric(8,2),
  budget          numeric(12,2),
  daily_budget    numeric(12,2),
  channel         text,
  date_created    timestamptz,
  last_updated    timestamptz,
  raw             jsonb,
  synced_at       timestamptz not null default now(),
  primary key (tenant_id, campaign_id)
);

-- Uma linha por (dia, anúncio). O ad_group/campanha vem junto para agrupar.
create table if not exists ml_ads_daily (
  tenant_id            uuid not null references tenants(id),
  date                 date not null,
  item_id              text not null,
  campaign_id          text,
  ad_group_id          text,
  status               text,
  clicks               int not null default 0,
  prints               int not null default 0,   -- impressões
  cost                 numeric(12,2) not null default 0,
  direct_amount        numeric(12,2) not null default 0,  -- venda do próprio anúncio clicado
  indirect_amount      numeric(12,2) not null default 0,  -- venda de outro anúncio seu após o clique
  total_amount         numeric(12,2) not null default 0,
  units_quantity       int not null default 0,
  organic_units_quantity int not null default 0,
  raw                  jsonb,
  synced_at            timestamptz not null default now(),
  primary key (tenant_id, date, item_id)
);
create index if not exists ml_ads_daily_date_idx on ml_ads_daily (tenant_id, date desc);
create index if not exists ml_ads_daily_item_idx on ml_ads_daily (tenant_id, item_id);

do $$
declare t text;
begin
  foreach t in array array['ml_ads_campaigns','ml_ads_daily'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists %I_tenant_select on %I', t, t);
    execute format('create policy %I_tenant_select on %I for select using (tenant_id = current_tenant_id())', t, t);
  end loop;
end $$;

-- ---------- Gasto de publicidade por dia (fonte: API) ----------
create or replace view v_ml_ads_daily
with (security_invoker = true) as
select
  tenant_id,
  date,
  sum(cost)                   as ads_cost,
  sum(clicks)                 as clicks,
  sum(prints)                 as prints,
  sum(total_amount)           as ads_revenue,
  sum(units_quantity)         as ads_units,
  sum(organic_units_quantity) as organic_units
from ml_ads_daily
group by 1, 2;

-- ---------- Publicidade por anúncio, últimos 30 dias ----------
create or replace view v_ml_ads_item_30d
with (security_invoker = true) as
select
  a.tenant_id,
  a.item_id,
  max(a.campaign_id)          as campaign_id,
  sum(a.cost)                 as ads_cost30,
  sum(a.clicks)               as clicks30,
  sum(a.prints)               as prints30,
  sum(a.total_amount)         as ads_revenue30,
  sum(a.units_quantity)       as ads_units30,
  sum(a.organic_units_quantity) as organic_units30,
  case when sum(a.total_amount) > 0 then sum(a.cost) / sum(a.total_amount) end as acos30,
  case when sum(a.cost) > 0 then sum(a.total_amount) / sum(a.cost) end         as roas30,
  case when sum(a.clicks) > 0 then sum(a.cost) / sum(a.clicks) end             as cpc30
from ml_ads_daily a
where a.date >= current_date - 30
group by 1, 2;

-- ---------- Cobranças do período: separa publicidade do resto ----------
-- (a coluna ads_spend continua existindo, mas agora só com o que veio do FATURAMENTO)
create or replace view v_ml_daily_other_charges
with (security_invoker = true) as
select
  b.tenant_id,
  (b.charged_at at time zone coalesce(s.timezone, 'America/Sao_Paulo'))::date as date,
  sum(b.amount)                                                    as other_charges,
  sum(b.amount) filter (where b.charge_type in ('PADS', 'BPAD'))   as ads_spend,
  sum(b.amount) filter (where b.charge_type like '_FW%')           as storage_fees,
  sum(b.amount) filter (where b.charge_type like '_FCBE')          as shipping_other,
  sum(b.amount) filter (where b.charge_type not in ('PADS', 'BPAD')) as other_except_ads
from ml_billing_charges b
left join ml_settings s on s.tenant_id = b.tenant_id
where b.order_id is null and b.charged_at is not null
group by 1, 2;

-- ---------- P&L diário: publicidade pela API quando existir ----------
-- drop + create em vez de "create or replace": as colunas novas mudam a ordem, e o Postgres
-- só aceita replace quando a lista de colunas inicial é idêntica. Nenhuma view depende desta.
drop view if exists v_ml_daily_pnl;
create view v_ml_daily_pnl
with (security_invoker = true) as
with sales as (
  select
    tenant_id, sale_date as date,
    count(distinct order_id)  as orders,
    sum(quantity)             as units,
    sum(net_revenue)          as net_revenue,
    sum(ml_fees)              as ml_fees,
    sum(acquisition_cost)     as acquisition_cost,
    sum(taxes)                as taxes,
    sum(gross_margin)         as gross_margin,
    bool_or(fees_estimated)   as has_estimates,
    bool_or(cost_missing)     as has_missing_cost
  from v_ml_order_item_margin_cached
  where status <> 'cancelled'
  group by 1, 2
),
dias as (
  select tenant_id, date from sales
  union select tenant_id, date from v_ml_daily_other_charges
  union select tenant_id, date from v_ml_ads_daily
),
base as (
  select
    d.tenant_id,
    d.date,
    coalesce(s.orders, 0)           as orders,
    coalesce(s.units, 0)            as units,
    coalesce(s.net_revenue, 0)      as net_revenue,
    coalesce(s.ml_fees, 0)          as ml_fees,
    coalesce(s.acquisition_cost, 0) as acquisition_cost,
    coalesce(s.taxes, 0)            as taxes,
    coalesce(s.gross_margin, 0)     as gross_margin,
    coalesce(s.has_estimates, false)   as has_estimates,
    coalesce(s.has_missing_cost, false) as has_missing_cost,
    -- publicidade: API (data correta do gasto) e, sem ela, o lançamento do faturamento
    coalesce(-a.ads_cost, o.ads_spend, 0) as ads_spend,
    (a.date is not null)                  as ads_from_api,
    coalesce(o.other_except_ads, 0)       as other_except_ads,
    coalesce(o.storage_fees, 0)           as storage_fees,
    coalesce(o.shipping_other, 0)         as shipping_other,
    coalesce(a.clicks, 0)                 as ads_clicks,
    coalesce(a.ads_revenue, 0)            as ads_revenue
  from dias d
  left join sales s                    on s.tenant_id = d.tenant_id and s.date = d.date
  left join v_ml_daily_other_charges o on o.tenant_id = d.tenant_id and o.date = d.date
  left join v_ml_ads_daily a           on a.tenant_id = d.tenant_id and a.date = d.date
)
select
  b.*,
  (b.other_except_ads + b.ads_spend)                            as other_charges,
  (b.gross_margin + b.other_except_ads + b.ads_spend)            as net_margin,
  case when b.net_revenue > 0
       then (b.gross_margin + b.other_except_ads + b.ads_spend) / b.net_revenue end as net_margin_pct,
  case when b.net_revenue > 0 then -b.ads_spend / b.net_revenue end as tacos
from base b;

-- ---------- Resumo por anúncio: soma a publicidade ----------
create or replace view v_ml_product_summary_30d
with (security_invoker = true) as
with s30 as (
  select tenant_id, item_id, variation_id,
         sum(units) as units30, sum(revenue) as revenue30,
         sum(gross_margin) as gross_margin30, sum(orders) as orders30
  from v_ml_daily_units where date >= current_date - 30 group by 1, 2, 3
),
v30 as (
  select tenant_id, item_id, sum(visits) as visits30
  from ml_visits_daily where date >= current_date - 30 group by 1, 2
)
select
  i.tenant_id, i.item_id, i.variation_id, i.seller_sku, i.title, i.thumbnail, i.permalink,
  i.status, i.logistic_type, i.price, i.product_id,
  c.unit_cost,
  coalesce(s.units30, 0)        as units30,
  coalesce(s.revenue30, 0)      as revenue30,
  coalesce(s.gross_margin30, 0) as gross_margin30,
  coalesce(s.orders30, 0)       as orders30,
  case when coalesce(s.revenue30, 0) > 0 then s.gross_margin30 / s.revenue30 end as margin_pct30,
  v.visits30,
  case when coalesce(v.visits30, 0) > 0 then coalesce(s.units30, 0)::numeric / v.visits30 end as conversion30,
  cov.stock_qty, cov.days_left, cov.level as stock_level, cov.suggested_purchase,
  -- publicidade (a API é por anúncio, não por variação: repete na variação)
  coalesce(ads.ads_cost30, 0)   as ads_cost30,
  ads.acos30,
  ads.roas30,
  ads.clicks30,
  coalesce(ads.ads_units30, 0)  as ads_units30,
  -- margem depois da publicidade: só faz sentido na linha do anúncio sem variação
  coalesce(s.gross_margin30, 0) - coalesce(ads.ads_cost30, 0) as margin_after_ads30
from ml_items i
left join s30 s   on s.tenant_id = i.tenant_id and s.item_id = i.item_id and s.variation_id = i.variation_id
left join v30 v   on v.tenant_id = i.tenant_id and v.item_id = i.item_id
left join v_ml_sku_cost c on c.tenant_id = i.tenant_id and c.item_id = i.item_id and c.variation_id = i.variation_id
left join v_ml_stock_coverage cov on cov.tenant_id = i.tenant_id and cov.item_id = i.item_id and cov.variation_id = i.variation_id
left join v_ml_ads_item_30d ads on ads.tenant_id = i.tenant_id and ads.item_id = i.item_id;
