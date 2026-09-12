-- ============================================================
-- 0014_ads_spend_cache.sql — Cache do gasto de ads por dia
--
-- v_ads_spend_daily (0002) varre todos os financial_events com ilike '%Advertising%' a cada consulta.
-- Sob carga (sync do worker + refresh) v_daily_pnl passava dos 8 s → timeout → Visão geral "sem vendas".
-- Mesmo padrão da 0005/0006: materializa, view-porteira por tenant, refresh_dashboard() atualiza.
-- ============================================================

create materialized view if not exists mv_ads_spend_daily as
select * from public.v_ads_spend_daily;
create unique index if not exists mv_ads_spend_daily_pk on mv_ads_spend_daily (tenant_id, date);
revoke all on mv_ads_spend_daily from anon, authenticated;

create or replace view v_ads_spend_daily_cached
with (security_barrier = true) as
select *
from public.mv_ads_spend_daily
where tenant_id = current_tenant_id()
   or current_user not in ('anon', 'authenticated');
grant select on v_ads_spend_daily_cached to authenticated, service_role;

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
  from v_order_item_margin_cached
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
left join v_ads_spend_daily_cached a on a.tenant_id = s.tenant_id and a.date = s.date;

create or replace function refresh_dashboard()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  refresh materialized view concurrently public.mv_product_unit_cost;
  refresh materialized view concurrently public.mv_order_item_margin;
  refresh materialized view concurrently public.mv_ads_spend_daily;
end;
$$;
