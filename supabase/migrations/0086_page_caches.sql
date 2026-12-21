-- 0086 — as telas liam views que recalculam a cada visita.
-- Medido em 21/12/2026, com o tenant filtrado:
--   v_stock_coverage          6,2 s  (varre 51.579 snapshots para achar o último de cada SKU)
--   v_ml_daily_pnl            0,9 s
--   v_ml_product_summary_30d  0,7 s
--   sync_runs (toda página)   0,4 s  (seq scan de 21 mil linhas)
-- Produtos já lê foto (0085) e responde em ~2 ms. O mesmo desenho: a regra fica na view viva,
-- a tela lê a matview, o worker refresca depois do sync.

-- Toda página pergunta o último sync ok. Sem este índice o Postgres ordena a tabela inteira.
create index if not exists sync_runs_ok_finished_idx
  on sync_runs (tenant_id, finished_at desc)
  where status = 'ok' and finished_at is not null;

-- ---------- Amazon: unidades e P&L por dia ----------
create or replace view v_daily_units_live
with (security_invoker = true) as
select tenant_id, asin, seller_sku, sale_date as date,
       sum(quantity) as units,
       sum(net_revenue) as revenue,
       sum(gross_margin) as gross_margin,
       count(distinct amazon_order_id) as orders
from v_order_item_margin_cached
group by tenant_id, asin, seller_sku, sale_date;

create or replace view v_daily_pnl_live
with (security_invoker = true) as
with sales as (
  select tenant_id, sale_date as date,
         count(distinct amazon_order_id) as orders,
         sum(quantity) as units,
         sum(net_revenue) as net_revenue,
         sum(amazon_fees) as amazon_fees,
         sum(acquisition_cost) as acquisition_cost,
         sum(taxes) as taxes,
         sum(refund_amount) as refunds,
         sum(gross_margin) as gross_margin,
         bool_or(fees_estimated) as has_estimates,
         bool_or(cost_missing) as has_missing_cost
  from v_order_item_margin_cached
  group by tenant_id, sale_date
)
select s.tenant_id, s.date, s.orders, s.units, s.net_revenue, s.amazon_fees,
       s.acquisition_cost, s.taxes, s.refunds, s.gross_margin,
       coalesce(a.spend, 0) as ads_spend,
       s.gross_margin - coalesce(a.spend, 0) as net_margin,
       case when s.net_revenue > 0
            then (s.gross_margin - coalesce(a.spend, 0)) / s.net_revenue end as net_margin_pct,
       case when s.net_revenue > 0
            then coalesce(a.spend, 0) / s.net_revenue end as tacos,
       s.has_estimates, s.has_missing_cost
from sales s
left join v_ads_spend_daily_cached a on a.tenant_id = s.tenant_id and a.date = s.date;

-- ---------- Amazon: cobertura de estoque ----------
-- Lê a view viva de unidades, não a foto: o refresh da cobertura não depende da ordem das fotos.
create or replace view v_stock_coverage_live
with (security_invoker = true) as
with sales as (
  select tenant_id, seller_sku,
         coalesce(sum(units) filter (where date >= current_date - 7), 0) / 7.0 as avg7,
         coalesce(sum(units) filter (where date >= current_date - 30), 0) / 30.0 as avg30,
         coalesce(sum(units) filter (where date >= current_date - 30), 0) as units30
  from v_daily_units_live
  group by tenant_id, seller_sku
)
select i.tenant_id, i.seller_sku, i.asin, m.title, m.ean, m.fulfillment_channel,
       i.snapshot_at, i.fulfillable_qty, i.inbound_qty, i.reserved_qty,
       i.fulfillable_qty + i.inbound_qty as stock_total,
       round(coalesce(s.avg7, 0), 3) as avg7,
       round(coalesce(s.avg30, 0), 3) as avg30,
       coalesce(s.units30, 0) as units30,
       round(0.6 * coalesce(s.avg7, 0) + 0.4 * coalesce(s.avg30, 0), 3) as avg_used,
       case when (0.6 * coalesce(s.avg7, 0) + 0.4 * coalesce(s.avg30, 0)) > 0
            then round((i.fulfillable_qty + i.inbound_qty)::numeric
                       / (0.6 * coalesce(s.avg7, 0) + 0.4 * coalesce(s.avg30, 0)), 1) end as days_left,
       case when (0.6 * coalesce(s.avg7, 0) + 0.4 * coalesce(s.avg30, 0)) > 0
            then current_date + ((i.fulfillable_qty + i.inbound_qty)::numeric
                       / (0.6 * coalesce(s.avg7, 0) + 0.4 * coalesce(s.avg30, 0)))::integer end as stockout_date,
       greatest(0::numeric, ceil((0.6 * coalesce(s.avg7, 0) + 0.4 * coalesce(s.avg30, 0))
            * (coalesce(m.lead_time_days, st.lead_time_days, 30)
               + coalesce(m.coverage_target_days, st.coverage_target_days, 45))::numeric
            - (i.fulfillable_qty + i.inbound_qty)::numeric))::integer as suggested_purchase_qty,
       case
         when (0.6 * coalesce(s.avg7, 0) + 0.4 * coalesce(s.avg30, 0)) = 0 then 'no_sales'
         when ((i.fulfillable_qty + i.inbound_qty)::numeric
               / (0.6 * coalesce(s.avg7, 0) + 0.4 * coalesce(s.avg30, 0)))
              < coalesce(st.stock_alert_days, 14) then 'critical'
         when ((i.fulfillable_qty + i.inbound_qty)::numeric
               / (0.6 * coalesce(s.avg7, 0) + 0.4 * coalesce(s.avg30, 0))) < 30 then 'warning'
         else 'ok'
       end as level
from v_inventory_latest i
left join sku_map m on m.tenant_id = i.tenant_id and m.seller_sku = i.seller_sku
left join settings st on st.tenant_id = i.tenant_id
left join sales s on s.tenant_id = i.tenant_id and s.seller_sku = i.seller_sku;

-- ---------- Mercado Livre ----------
create or replace view v_ml_daily_units_live
with (security_invoker = true) as
select tenant_id, sale_date as date, item_id, variation_id, seller_sku, max(title) as title,
       sum(quantity) as units, sum(net_revenue) as revenue, sum(gross_margin) as gross_margin,
       count(distinct order_id) as orders
from v_ml_order_item_margin_cached
where status <> 'cancelled'
group by tenant_id, sale_date, item_id, variation_id, seller_sku;

create or replace view v_ml_daily_pnl_live
with (security_invoker = true) as
with sales as (
  select tenant_id, sale_date as date,
         count(distinct order_id) as orders,
         sum(quantity) as units,
         sum(net_revenue) as net_revenue,
         sum(ml_fees) as ml_fees,
         sum(acquisition_cost) as acquisition_cost,
         sum(taxes) as taxes,
         sum(gross_margin) as gross_margin,
         bool_or(fees_estimated) as has_estimates,
         bool_or(cost_missing) as has_missing_cost
  from v_ml_order_item_margin_cached
  where status <> 'cancelled'
  group by tenant_id, sale_date
), dias as (
  select tenant_id, date from sales
  union
  select tenant_id, date from v_ml_daily_other_charges
  union
  select tenant_id, date from v_ml_ads_daily
), base as (
  select d.tenant_id, d.date,
         coalesce(s.orders, 0) as orders,
         coalesce(s.units, 0) as units,
         coalesce(s.net_revenue, 0) as net_revenue,
         coalesce(s.ml_fees, 0) as ml_fees,
         coalesce(s.acquisition_cost, 0) as acquisition_cost,
         coalesce(s.taxes, 0) as taxes,
         coalesce(s.gross_margin, 0) as gross_margin,
         coalesce(s.has_estimates, false) as has_estimates,
         coalesce(s.has_missing_cost, false) as has_missing_cost,
         coalesce(-a.ads_cost, o.ads_spend, 0) as ads_spend,
         a.date is not null as ads_from_api,
         coalesce(o.other_except_ads, 0) as other_except_ads,
         coalesce(o.storage_fees, 0) as storage_fees,
         coalesce(o.shipping_other, 0) as shipping_other,
         coalesce(a.clicks, 0) as ads_clicks,
         coalesce(a.ads_revenue, 0) as ads_revenue
  from dias d
  left join sales s on s.tenant_id = d.tenant_id and s.date = d.date
  left join v_ml_daily_other_charges o on o.tenant_id = d.tenant_id and o.date = d.date
  left join v_ml_ads_daily a on a.tenant_id = d.tenant_id and a.date = d.date
)
select tenant_id, date, orders, units, net_revenue, ml_fees, acquisition_cost, taxes, gross_margin,
       has_estimates, has_missing_cost, ads_spend, ads_from_api, other_except_ads, storage_fees,
       shipping_other, ads_clicks, ads_revenue,
       other_except_ads + ads_spend as other_charges,
       gross_margin + other_except_ads + ads_spend as net_margin,
       case when net_revenue > 0 then (gross_margin + other_except_ads + ads_spend) / net_revenue end as net_margin_pct,
       case when net_revenue > 0 then (-ads_spend) / net_revenue end as tacos
from base;

create or replace view v_ml_stock_coverage_live
with (security_invoker = true) as
with vel as (
  select tenant_id, item_id, variation_id,
         sum(units) filter (where date >= current_date - 7) / 7.0 as avg7,
         sum(units) filter (where date >= current_date - 30) / 30.0 as avg30
  from v_ml_daily_units_live
  group by tenant_id, item_id, variation_id
)
select i.tenant_id, i.item_id, i.variation_id, i.seller_sku, i.title, i.thumbnail, i.status, i.logistic_type,
       (i.logistic_type = 'fulfillment') as is_full,
       coalesce(inv.available_qty, i.available_quantity, 0) as stock_qty,
       inv.not_available_qty,
       coalesce(v.avg7, 0) as avg7,
       coalesce(v.avg30, 0) as avg30,
       (0.6 * coalesce(v.avg7, 0) + 0.4 * coalesce(v.avg30, 0)) as daily_rate,
       case when (0.6 * coalesce(v.avg7, 0) + 0.4 * coalesce(v.avg30, 0)) > 0
            then coalesce(inv.available_qty, i.available_quantity, 0)
                 / (0.6 * coalesce(v.avg7, 0) + 0.4 * coalesce(v.avg30, 0)) end as days_left,
       case
         when (0.6 * coalesce(v.avg7, 0) + 0.4 * coalesce(v.avg30, 0)) = 0 then 'no_sales'
         when coalesce(inv.available_qty, i.available_quantity, 0)
              / (0.6 * coalesce(v.avg7, 0) + 0.4 * coalesce(v.avg30, 0))
              < coalesce(s.stock_alert_days, 14) then 'critical'
         when coalesce(inv.available_qty, i.available_quantity, 0)
              / (0.6 * coalesce(v.avg7, 0) + 0.4 * coalesce(v.avg30, 0))
              < coalesce(s.coverage_target_days, 45) then 'warning'
         else 'ok'
       end as level,
       greatest(ceil((0.6 * coalesce(v.avg7, 0) + 0.4 * coalesce(v.avg30, 0))
            * (coalesce(s.coverage_target_days, 45) + coalesce(s.lead_time_days, 30))
            - coalesce(inv.available_qty, i.available_quantity, 0)), 0) as suggested_purchase
from ml_items i
left join ml_settings s on s.tenant_id = i.tenant_id
left join v_ml_inventory_latest inv on inv.tenant_id = i.tenant_id and inv.inventory_id = i.inventory_id
left join vel v on v.tenant_id = i.tenant_id and v.item_id = i.item_id and v.variation_id = i.variation_id
where i.status <> 'closed';

create or replace view v_ml_product_summary_30d_live
with (security_invoker = true) as
with s30 as (
  select tenant_id, item_id, variation_id,
         sum(units) as units30, sum(revenue) as revenue30,
         sum(gross_margin) as gross_margin30, sum(orders) as orders30
  from v_ml_daily_units_live
  where date >= current_date - 30
  group by tenant_id, item_id, variation_id
), v30 as (
  select tenant_id, item_id, sum(visits) as visits30
  from ml_visits_daily
  where date >= current_date - 30
  group by tenant_id, item_id
), latest_order as (
  select distinct on (oi.tenant_id, oi.item_id, coalesce(oi.variation_id, ''))
         oi.tenant_id, oi.item_id, coalesce(oi.variation_id, '') as variation_id,
         o.date_created as last_order_date, o.shipping_cost_seller as last_shipping_seller,
         case when oi.unit_price > 0 then oi.sale_fee / oi.unit_price end as last_commission_pct
  from ml_order_items oi
  join ml_orders o on o.tenant_id = oi.tenant_id and o.order_id = oi.order_id
  where o.status <> 'cancelled'
  order by oi.tenant_id, oi.item_id, coalesce(oi.variation_id, ''), o.date_created desc
)
select i.tenant_id, i.item_id, i.variation_id, i.seller_sku, i.title, i.thumbnail, i.permalink,
       i.status, i.logistic_type, i.price, i.product_id, c.unit_cost,
       coalesce(s.units30, 0) as units30, coalesce(s.revenue30, 0) as revenue30,
       coalesce(s.gross_margin30, 0) as gross_margin30, coalesce(s.orders30, 0) as orders30,
       case when coalesce(s.revenue30, 0) > 0 then s.gross_margin30 / s.revenue30 end as margin_pct30,
       v.visits30,
       case when coalesce(v.visits30, 0) > 0 then coalesce(s.units30, 0) / v.visits30 end as conversion30,
       cov.stock_qty, cov.days_left, cov.level as stock_level, cov.suggested_purchase,
       coalesce(ads.ads_cost30, 0) as ads_cost30, ads.acos30, ads.roas30, ads.clicks30,
       coalesce(ads.ads_units30, 0) as ads_units30,
       coalesce(s.gross_margin30, 0) - coalesce(ads.ads_cost30, 0) as margin_after_ads30,
       lo.last_order_date, lo.last_shipping_seller, lo.last_commission_pct
from ml_items i
left join s30 s on s.tenant_id = i.tenant_id and s.item_id = i.item_id and s.variation_id = i.variation_id
left join v30 v on v.tenant_id = i.tenant_id and v.item_id = i.item_id
left join v_ml_sku_cost c on c.tenant_id = i.tenant_id and c.item_id = i.item_id and c.variation_id = i.variation_id
left join v_ml_stock_coverage_live cov on cov.tenant_id = i.tenant_id and cov.item_id = i.item_id and cov.variation_id = i.variation_id
left join v_ml_ads_item_30d ads on ads.tenant_id = i.tenant_id and ads.item_id = i.item_id
left join latest_order lo on lo.tenant_id = i.tenant_id and lo.item_id = i.item_id and lo.variation_id = i.variation_id;

revoke all on v_daily_units_live, v_daily_pnl_live, v_stock_coverage_live,
              v_ml_daily_units_live, v_ml_daily_pnl_live, v_ml_stock_coverage_live,
              v_ml_product_summary_30d_live
  from public, anon, authenticated;
grant select on v_daily_units_live, v_daily_pnl_live, v_stock_coverage_live,
                v_ml_daily_units_live, v_ml_daily_pnl_live, v_ml_stock_coverage_live,
                v_ml_product_summary_30d_live
  to service_role;

-- ---------- Fotos ----------
create materialized view mv_daily_units as select * from public.v_daily_units_live;
create unique index mv_daily_units_pk on mv_daily_units (tenant_id, date, asin, seller_sku) nulls not distinct;
create index mv_daily_units_date_idx on mv_daily_units (tenant_id, date);

create materialized view mv_daily_pnl as select * from public.v_daily_pnl_live;
create unique index mv_daily_pnl_pk on mv_daily_pnl (tenant_id, date);

create materialized view mv_stock_coverage as select * from public.v_stock_coverage_live;
create unique index mv_stock_coverage_pk on mv_stock_coverage (tenant_id, seller_sku);

create materialized view mv_ml_daily_units as select * from public.v_ml_daily_units_live;
create unique index mv_ml_daily_units_pk on mv_ml_daily_units (tenant_id, date, item_id, variation_id, seller_sku) nulls not distinct;

create materialized view mv_ml_daily_pnl as select * from public.v_ml_daily_pnl_live;
create unique index mv_ml_daily_pnl_pk on mv_ml_daily_pnl (tenant_id, date);

create materialized view mv_ml_stock_coverage as select * from public.v_ml_stock_coverage_live;
create unique index mv_ml_stock_coverage_pk on mv_ml_stock_coverage (tenant_id, item_id, variation_id) nulls not distinct;

create materialized view mv_ml_product_summary_30d as select * from public.v_ml_product_summary_30d_live;
create unique index mv_ml_product_summary_30d_pk on mv_ml_product_summary_30d (tenant_id, item_id, variation_id) nulls not distinct;

revoke all on mv_daily_units, mv_daily_pnl, mv_stock_coverage,
              mv_ml_daily_units, mv_ml_daily_pnl, mv_ml_stock_coverage, mv_ml_product_summary_30d
  from anon, authenticated;

-- O site já consulta estes nomes. Trocar a view evita esperar o deploy.
create or replace view v_daily_units with (security_barrier = true) as
select * from public.mv_daily_units
where tenant_id = current_tenant_id() or current_user not in ('anon', 'authenticated');

create or replace view v_daily_pnl with (security_barrier = true) as
select * from public.mv_daily_pnl
where tenant_id = current_tenant_id() or current_user not in ('anon', 'authenticated');

create or replace view v_stock_coverage with (security_barrier = true) as
select * from public.mv_stock_coverage
where tenant_id = current_tenant_id() or current_user not in ('anon', 'authenticated');

create or replace view v_ml_daily_units with (security_barrier = true) as
select * from public.mv_ml_daily_units
where tenant_id = current_tenant_id() or current_user not in ('anon', 'authenticated');

create or replace view v_ml_daily_pnl with (security_barrier = true) as
select * from public.mv_ml_daily_pnl
where tenant_id = current_tenant_id() or current_user not in ('anon', 'authenticated');

create or replace view v_ml_stock_coverage with (security_barrier = true) as
select * from public.mv_ml_stock_coverage
where tenant_id = current_tenant_id() or current_user not in ('anon', 'authenticated');

create or replace view v_ml_product_summary_30d with (security_barrier = true) as
select * from public.mv_ml_product_summary_30d
where tenant_id = current_tenant_id() or current_user not in ('anon', 'authenticated');

grant select on v_daily_units, v_daily_pnl, v_stock_coverage,
                v_ml_daily_units, v_ml_daily_pnl, v_ml_stock_coverage, v_ml_product_summary_30d
  to authenticated, service_role;

-- ---------- Refresh ----------
create or replace function refresh_mv_daily_units()
returns void language plpgsql security definer set search_path = public set statement_timeout = '10min' as $$
begin
  refresh materialized view concurrently public.mv_daily_units;
exception when feature_not_supported or object_not_in_prerequisite_state then
  refresh materialized view public.mv_daily_units;
end $$;

create or replace function refresh_mv_daily_pnl()
returns void language plpgsql security definer set search_path = public set statement_timeout = '10min' as $$
begin
  refresh materialized view concurrently public.mv_daily_pnl;
exception when feature_not_supported or object_not_in_prerequisite_state then
  refresh materialized view public.mv_daily_pnl;
end $$;

create or replace function refresh_mv_stock_coverage()
returns void language plpgsql security definer set search_path = public set statement_timeout = '10min' as $$
begin
  refresh materialized view concurrently public.mv_stock_coverage;
exception when feature_not_supported or object_not_in_prerequisite_state then
  refresh materialized view public.mv_stock_coverage;
end $$;

create or replace function refresh_mv_ml_daily_units()
returns void language plpgsql security definer set search_path = public set statement_timeout = '10min' as $$
begin
  refresh materialized view concurrently public.mv_ml_daily_units;
exception when feature_not_supported or object_not_in_prerequisite_state then
  refresh materialized view public.mv_ml_daily_units;
end $$;

create or replace function refresh_mv_ml_daily_pnl()
returns void language plpgsql security definer set search_path = public set statement_timeout = '10min' as $$
begin
  refresh materialized view concurrently public.mv_ml_daily_pnl;
exception when feature_not_supported or object_not_in_prerequisite_state then
  refresh materialized view public.mv_ml_daily_pnl;
end $$;

create or replace function refresh_mv_ml_stock_coverage()
returns void language plpgsql security definer set search_path = public set statement_timeout = '10min' as $$
begin
  refresh materialized view concurrently public.mv_ml_stock_coverage;
exception when feature_not_supported or object_not_in_prerequisite_state then
  refresh materialized view public.mv_ml_stock_coverage;
end $$;

create or replace function refresh_mv_ml_product_summary_30d()
returns void language plpgsql security definer set search_path = public set statement_timeout = '10min' as $$
begin
  refresh materialized view concurrently public.mv_ml_product_summary_30d;
exception when feature_not_supported or object_not_in_prerequisite_state then
  refresh materialized view public.mv_ml_product_summary_30d;
end $$;

revoke execute on function refresh_mv_daily_units() from public, anon, authenticated;
revoke execute on function refresh_mv_daily_pnl() from public, anon, authenticated;
revoke execute on function refresh_mv_stock_coverage() from public, anon, authenticated;
revoke execute on function refresh_mv_ml_daily_units() from public, anon, authenticated;
revoke execute on function refresh_mv_ml_daily_pnl() from public, anon, authenticated;
revoke execute on function refresh_mv_ml_stock_coverage() from public, anon, authenticated;
revoke execute on function refresh_mv_ml_product_summary_30d() from public, anon, authenticated;
grant execute on function refresh_mv_daily_units() to service_role;
grant execute on function refresh_mv_daily_pnl() to service_role;
grant execute on function refresh_mv_stock_coverage() to service_role;
grant execute on function refresh_mv_ml_daily_units() to service_role;
grant execute on function refresh_mv_ml_daily_pnl() to service_role;
grant execute on function refresh_mv_ml_stock_coverage() to service_role;
grant execute on function refresh_mv_ml_product_summary_30d() to service_role;

create or replace function refresh_dashboard()
returns void language plpgsql security definer
set search_path = public set statement_timeout = '30min' as $$
begin
  perform refresh_mv_product_unit_cost();
  perform refresh_mv_sale_cost();
  perform refresh_mv_order_item_margin();
  perform refresh_mv_ads_spend_daily();
  perform refresh_mv_sku_pricing();
  perform refresh_mv_daily_units();
  perform refresh_mv_daily_pnl();
  perform refresh_mv_stock_coverage();
  perform refresh_mv_product_summary_30d();
end $$;

create or replace function refresh_ml_dashboard()
returns void language plpgsql security definer
set search_path = public set statement_timeout = '30min' as $$
begin
  perform refresh_mv_sale_cost();
  perform refresh_mv_ml_order_item_margin();
  perform refresh_mv_ml_daily_units();
  perform refresh_mv_ml_daily_pnl();
  perform refresh_mv_ml_stock_coverage();
  perform refresh_mv_ml_product_summary_30d();
end $$;
