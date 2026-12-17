-- 0085 — a tela Produtos lia v_product_summary_30d ao vivo.
-- Com o ORDER BY e o LIMIT do PostgREST, a consulta passa de 8 s, o Postgres cancela,
-- e o site trata o erro como lista vazia ("Nenhum SKU mapeado"). Os SKUs estão no banco.
-- Mesmo desenho da 0005/0033: a regra continua numa view, a tela lê a foto.

create or replace view v_product_summary_30d_live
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

revoke all on v_product_summary_30d_live from public, anon, authenticated;
grant select on v_product_summary_30d_live to service_role;

create materialized view mv_product_summary_30d as
select * from public.v_product_summary_30d_live;

create unique index mv_product_summary_30d_pk on mv_product_summary_30d (tenant_id, seller_sku);

revoke all on mv_product_summary_30d from anon, authenticated;

-- O site já consulta este nome. Trocar a view evita esperar um deploy da Vercel.
create or replace view v_product_summary_30d
with (security_barrier = true) as
select *
from public.mv_product_summary_30d
where tenant_id = current_tenant_id()
   or current_user not in ('anon', 'authenticated');

grant select on v_product_summary_30d to authenticated, service_role;

create or replace function refresh_mv_product_summary_30d()
returns void language plpgsql security definer
set search_path = public
set statement_timeout = '10min'
as $$
begin
  refresh materialized view concurrently public.mv_product_summary_30d;
exception when feature_not_supported or object_not_in_prerequisite_state then
  refresh materialized view public.mv_product_summary_30d;
end $$;

revoke execute on function refresh_mv_product_summary_30d() from public, anon, authenticated;
grant execute on function refresh_mv_product_summary_30d() to service_role;

create or replace function refresh_dashboard()
returns void language plpgsql security definer
set search_path = public
set statement_timeout = '30min'
as $$
begin
  perform refresh_mv_product_unit_cost();
  perform refresh_mv_sale_cost();
  perform refresh_mv_order_item_margin();
  perform refresh_mv_ads_spend_daily();
  perform refresh_mv_sku_pricing();
  perform refresh_mv_product_summary_30d();
end $$;
