-- ============================================================
-- 0002_views.sql — Regras de negócio em SQL
-- Todas as views respeitam RLS das tabelas base (security_invoker).
-- ============================================================

-- ------------------------------------------------------------
-- Custo médio ponderado por produto
-- ------------------------------------------------------------
create or replace view v_product_unit_cost
with (security_invoker = true) as
select tenant_id, product_id,
       sum(quantity * unit_cost) / nullif(sum(quantity), 0) as avg_unit_cost,
       sum(quantity)                                        as total_purchased_qty,
       max(purchased_at)                                    as last_purchase_at
from v_purchase_items
group by 1, 2;

-- Custo por SKU (via sku_map → product)
create or replace view v_sku_cost
with (security_invoker = true) as
select m.tenant_id, m.seller_sku, m.asin, m.ean, m.product_id, c.avg_unit_cost
from sku_map m
left join v_product_unit_cost c on c.tenant_id = m.tenant_id and c.product_id = m.product_id;

-- ------------------------------------------------------------
-- Taxas reais por item de pedido (Finances API)
-- Agrupa por order_item_id quando disponível; senão rateia por pedido+SKU.
-- ------------------------------------------------------------
create or replace view v_order_item_fees_real
with (security_invoker = true) as
select tenant_id, amazon_order_id, order_item_id, seller_sku,
       sum(amount) filter (where fee_type = 'Principal')                                as principal,
       sum(amount) filter (where fee_type in ('Commission','ReferralFee'))               as referral_fee,
       sum(amount) filter (where fee_type ilike 'FBA%' or fee_type ilike '%Fulfillment%') as fba_fee,
       sum(amount) filter (where fee_type ilike '%Shipping%')                            as shipping_amount,
       sum(amount) filter (where fee_type ilike '%Promotion%')                           as promotion_amount,
       sum(amount) filter (where event_group = 'Refund')                                 as refund_amount,
       sum(amount) filter (where amount < 0 and event_group <> 'Refund')                 as total_fees,
       count(*)                                                                          as event_count,
       max(posted_date)                                                                  as last_event_at
from financial_events
where amazon_order_id is not null
  and event_group in ('Shipment','Refund')
group by 1, 2, 3, 4;

-- ------------------------------------------------------------
-- Margem por item de pedido
-- ------------------------------------------------------------
create or replace view v_order_item_margin
with (security_invoker = true) as
select
  oi.tenant_id,
  oi.amazon_order_id,
  oi.order_item_id,
  o.purchase_date,
  (o.purchase_date at time zone coalesce(s.timezone,'America/Sao_Paulo'))::date as sale_date,
  o.status,
  o.fulfillment_channel,
  oi.seller_sku,
  oi.asin,
  oi.title,
  oi.quantity,
  -- receita líquida do que o comprador pagou (sem imposto destacado)
  (oi.item_price + oi.shipping_price - oi.promotion_discount)              as net_revenue,
  -- taxas: real se existir evento financeiro, senão estimada
  coalesce(fr.total_fees, -(fe.total_fee * oi.quantity), 0)                 as amazon_fees,
  (fr.order_item_id is null)                                                as fees_estimated,
  coalesce(fr.refund_amount, 0)                                             as refund_amount,
  -- custo de aquisição
  coalesce(sc.avg_unit_cost, 0) * oi.quantity                               as acquisition_cost,
  (sc.avg_unit_cost is null)                                                as cost_missing,
  -- imposto configurável sobre receita líquida
  (oi.item_price + oi.shipping_price - oi.promotion_discount) * coalesce(s.tax_pct,0) as taxes,
  -- margem bruta
  (oi.item_price + oi.shipping_price - oi.promotion_discount)
    + coalesce(fr.total_fees, -(fe.total_fee * oi.quantity), 0)
    + coalesce(fr.refund_amount, 0)
    - coalesce(sc.avg_unit_cost, 0) * oi.quantity
    - (oi.item_price + oi.shipping_price - oi.promotion_discount) * coalesce(s.tax_pct,0)
                                                                            as gross_margin
from amazon_order_items oi
join amazon_orders o
  on o.tenant_id = oi.tenant_id and o.amazon_order_id = oi.amazon_order_id
left join settings s on s.tenant_id = oi.tenant_id
left join v_order_item_fees_real fr
  on fr.tenant_id = oi.tenant_id and fr.order_item_id = oi.order_item_id
left join fee_estimates fe
  on fe.tenant_id = oi.tenant_id and fe.seller_sku = oi.seller_sku
left join v_sku_cost sc
  on sc.tenant_id = oi.tenant_id and sc.seller_sku = oi.seller_sku
where o.status not in ('Canceled');

-- ------------------------------------------------------------
-- Unidades vendidas por produto por dia
-- ------------------------------------------------------------
create or replace view v_daily_units
with (security_invoker = true) as
select tenant_id, asin, seller_sku, sale_date as date,
       sum(quantity)     as units,
       sum(net_revenue)  as revenue,
       sum(gross_margin) as gross_margin,
       count(distinct amazon_order_id) as orders
from v_order_item_margin
group by 1, 2, 3, 4;

-- ------------------------------------------------------------
-- Gasto de Ads por dia: Ads API se existir, senão Finances ("Cost of Advertising")
-- ------------------------------------------------------------
create or replace view v_ads_spend_daily
with (security_invoker = true) as
with from_ads as (
  select tenant_id, date, sum(spend) as spend, 'ads_api'::text as source
  from ads_daily group by 1, 2
),
from_fin as (
  select tenant_id,
         (posted_date at time zone 'America/Sao_Paulo')::date as date,
         -sum(amount) as spend, 'finances'::text as source
  from financial_events
  where fee_type ilike '%Advertising%' or event_group = 'ProductAdsPayment'
  group by 1, 2
)
select coalesce(a.tenant_id, f.tenant_id) as tenant_id,
       coalesce(a.date, f.date)           as date,
       coalesce(a.spend, f.spend, 0)      as spend,
       coalesce(a.source, f.source)       as source
from from_ads a
full outer join from_fin f on f.tenant_id = a.tenant_id and f.date = a.date;

-- ------------------------------------------------------------
-- P&L diário
-- ------------------------------------------------------------
create or replace view v_daily_pnl
with (security_invoker = true) as
with sales as (
  select tenant_id, sale_date as date,
         count(distinct amazon_order_id)          as orders,
         sum(quantity)                            as units,
         sum(net_revenue)                         as net_revenue,
         sum(amazon_fees)                         as amazon_fees,
         sum(acquisition_cost)                    as acquisition_cost,
         sum(taxes)                               as taxes,
         sum(refund_amount)                       as refunds,
         sum(gross_margin)                        as gross_margin,
         bool_or(fees_estimated)                  as has_estimates,
         bool_or(cost_missing)                    as has_missing_cost
  from v_order_item_margin
  group by 1, 2
)
select s.tenant_id, s.date, s.orders, s.units, s.net_revenue, s.amazon_fees,
       s.acquisition_cost, s.taxes, s.refunds, s.gross_margin,
       coalesce(a.spend, 0)                      as ads_spend,
       s.gross_margin - coalesce(a.spend, 0)     as net_margin,
       case when s.net_revenue > 0
            then (s.gross_margin - coalesce(a.spend,0)) / s.net_revenue end as net_margin_pct,
       case when s.net_revenue > 0
            then coalesce(a.spend,0) / s.net_revenue end                    as tacos,
       s.has_estimates, s.has_missing_cost
from sales s
left join v_ads_spend_daily a on a.tenant_id = s.tenant_id and a.date = s.date;

-- ------------------------------------------------------------
-- Último snapshot de estoque por SKU
-- ------------------------------------------------------------
create or replace view v_inventory_latest
with (security_invoker = true) as
select distinct on (tenant_id, seller_sku)
       tenant_id, seller_sku, asin, snapshot_at,
       fulfillable_qty, inbound_qty, reserved_qty, unsellable_qty
from inventory_snapshots
order by tenant_id, seller_sku, snapshot_at desc;

-- ------------------------------------------------------------
-- Cobertura de estoque
-- ------------------------------------------------------------
create or replace view v_stock_coverage
with (security_invoker = true) as
with sales as (
  select tenant_id, seller_sku,
         coalesce(sum(units) filter (where date >= current_date - 7),  0) / 7.0  as avg7,
         coalesce(sum(units) filter (where date >= current_date - 30), 0) / 30.0 as avg30,
         coalesce(sum(units) filter (where date >= current_date - 30), 0)        as units30
  from v_daily_units
  group by 1, 2
)
select
  i.tenant_id, i.seller_sku, i.asin,
  m.title, m.ean, m.fulfillment_channel,
  i.snapshot_at,
  i.fulfillable_qty, i.inbound_qty, i.reserved_qty,
  i.fulfillable_qty + i.inbound_qty                              as stock_total,
  round(coalesce(s.avg7, 0), 3)                                  as avg7,
  round(coalesce(s.avg30, 0), 3)                                 as avg30,
  coalesce(s.units30, 0)                                         as units30,
  round(0.6 * coalesce(s.avg7, 0) + 0.4 * coalesce(s.avg30, 0), 3) as avg_used,
  case when (0.6 * coalesce(s.avg7,0) + 0.4 * coalesce(s.avg30,0)) > 0
       then round((i.fulfillable_qty + i.inbound_qty)
                  / (0.6 * coalesce(s.avg7,0) + 0.4 * coalesce(s.avg30,0)), 1)
  end                                                            as days_left,
  case when (0.6 * coalesce(s.avg7,0) + 0.4 * coalesce(s.avg30,0)) > 0
       then current_date + ((i.fulfillable_qty + i.inbound_qty)
                  / (0.6 * coalesce(s.avg7,0) + 0.4 * coalesce(s.avg30,0)))::int
  end                                                            as stockout_date,
  greatest(0, ceil(
      (0.6 * coalesce(s.avg7,0) + 0.4 * coalesce(s.avg30,0))
      * (coalesce(m.lead_time_days, st.lead_time_days, 30)
         + coalesce(m.coverage_target_days, st.coverage_target_days, 45))
      - (i.fulfillable_qty + i.inbound_qty)))::int              as suggested_purchase_qty,
  case
    when (0.6 * coalesce(s.avg7,0) + 0.4 * coalesce(s.avg30,0)) = 0 then 'no_sales'
    when (i.fulfillable_qty + i.inbound_qty)
         / (0.6 * coalesce(s.avg7,0) + 0.4 * coalesce(s.avg30,0)) < coalesce(st.stock_alert_days,14) then 'critical'
    when (i.fulfillable_qty + i.inbound_qty)
         / (0.6 * coalesce(s.avg7,0) + 0.4 * coalesce(s.avg30,0)) < 30 then 'warning'
    else 'ok'
  end                                                            as level
from v_inventory_latest i
left join sku_map m  on m.tenant_id = i.tenant_id and m.seller_sku = i.seller_sku
left join settings st on st.tenant_id = i.tenant_id
left join sales s    on s.tenant_id = i.tenant_id and s.seller_sku = i.seller_sku;

-- ------------------------------------------------------------
-- Resumo por produto (tela Produtos)
-- ------------------------------------------------------------
create or replace view v_product_summary_30d
with (security_invoker = true) as
with sales as (
  select tenant_id, seller_sku, asin,
         sum(units) as units, sum(revenue) as revenue, sum(gross_margin) as gross_margin,
         sum(orders) as orders
  from v_daily_units where date >= current_date - 30
  group by 1, 2, 3
),
traffic as (
  select tenant_id, asin, sum(sessions) as sessions, sum(page_views) as page_views,
         case when sum(sessions) > 0 then sum(ordered_units)::numeric / sum(sessions) end as conversion,
         avg(buy_box_pct) as buy_box_pct
  from traffic_daily where date >= current_date - 30
  group by 1, 2
)
select m.tenant_id, m.seller_sku, m.asin, m.ean, m.title, m.fulfillment_channel,
       coalesce(s.units,0) as units30, coalesce(s.revenue,0) as revenue30,
       coalesce(s.gross_margin,0) as gross_margin30, coalesce(s.orders,0) as orders30,
       case when s.revenue > 0 then s.gross_margin / s.revenue end as margin_pct30,
       t.sessions, t.page_views, t.conversion, t.buy_box_pct,
       c.avg_unit_cost,
       cov.stock_total, cov.days_left, cov.level as stock_level
from sku_map m
left join sales   s   on s.tenant_id = m.tenant_id and s.seller_sku = m.seller_sku
left join traffic t   on t.tenant_id = m.tenant_id and t.asin = m.asin
left join v_sku_cost c on c.tenant_id = m.tenant_id and c.seller_sku = m.seller_sku
left join v_stock_coverage cov on cov.tenant_id = m.tenant_id and cov.seller_sku = m.seller_sku;
