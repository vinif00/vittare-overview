-- ============================================================
-- 0057_ml_ultimo_frete_pedido.sql
--
-- Expõe na view v_ml_product_summary_30d as métricas do ÚLTIMO pedido
-- realizado de cada anúncio:
--   - last_order_date: data da venda mais recente
--   - last_shipping_seller: frete pago pelo vendedor no último pedido
--   - last_commission_pct: comissão percentual do ML no último pedido
--
-- Motivo: para calcular a margem unitária esperada hoje e o breakeven
-- no card "Preço Atual" e no "Simulador de Recompra", deve-se usar
-- o custo de frete ATUAL/mais recente (e não a média histórica dos 30d,
-- que fica defasada se a transportadora/ML alterar o valor de frete).
-- ============================================================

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
),
latest_order as (
  select distinct on (oi.tenant_id, oi.item_id, coalesce(oi.variation_id, ''))
    oi.tenant_id,
    oi.item_id,
    coalesce(oi.variation_id, '') as variation_id,
    o.date_created as last_order_date,
    o.shipping_cost_seller as last_shipping_seller,
    case when oi.unit_price > 0 then oi.sale_fee / oi.unit_price else null end as last_commission_pct
  from ml_order_items oi
  join ml_orders o on o.tenant_id = oi.tenant_id and o.order_id = oi.order_id
  where o.status <> 'cancelled'
  order by oi.tenant_id, oi.item_id, coalesce(oi.variation_id, ''), o.date_created desc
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
  -- publicidade
  coalesce(ads.ads_cost30, 0)   as ads_cost30,
  ads.acos30,
  ads.roas30,
  ads.clicks30,
  coalesce(ads.ads_units30, 0)  as ads_units30,
  coalesce(s.gross_margin30, 0) - coalesce(ads.ads_cost30, 0) as margin_after_ads30,
  -- Última venda do anúncio (frete e comissão vigentes):
  lo.last_order_date,
  lo.last_shipping_seller,
  lo.last_commission_pct
from ml_items i
left join s30 s   on s.tenant_id = i.tenant_id and s.item_id = i.item_id and s.variation_id = i.variation_id
left join v30 v   on v.tenant_id = i.tenant_id and v.item_id = i.item_id
left join v_ml_sku_cost c on c.tenant_id = i.tenant_id and c.item_id = i.item_id and c.variation_id = i.variation_id
left join v_ml_stock_coverage cov on cov.tenant_id = i.tenant_id and cov.item_id = i.item_id and cov.variation_id = i.variation_id
left join v_ml_ads_item_30d ads on ads.tenant_id = i.tenant_id and ads.item_id = i.item_id
left join latest_order lo on lo.tenant_id = i.tenant_id and lo.item_id = i.item_id and lo.variation_id = i.variation_id;
