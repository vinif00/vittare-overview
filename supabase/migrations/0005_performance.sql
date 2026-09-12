-- ============================================================
-- 0005_performance.sql — Desempenho das views de margem
--
-- Problema: v_order_item_margin agrega 38k+ eventos financeiros e recalcula o custo em toda consulta.
-- v_daily_pnl passava de 8 s → "canceling statement due to statement timeout" (limite da API do Supabase)
-- → Visão geral / Produtos / Vendas diárias vazias no site.
--
-- Solução: materializar a margem por item (mv_order_item_margin) e atualizá-la ao fim de cada job do
-- worker via refresh_dashboard(). As views de leitura passam a ler da materialização por uma view
-- que filtra pelo tenant do usuário (materialized views não suportam RLS).
-- Regras de negócio continuam na v_order_item_margin (0002) — a materialização é só cache.
-- ============================================================

-- ---------- Funções com search_path fixo ----------
-- default_tenant_id() (0001) era inlined sem search_path → "relation tenants does not exist" ao criar a
-- materialização / rodar refresh_dashboard(). Schema qualificado + search_path fixo resolve.
create or replace function public.default_tenant_id()
returns uuid
language sql stable
set search_path = public
as $$
  select id from public.tenants order by created_at limit 1
$$;

create or replace function public.current_tenant_id()
returns uuid
language sql stable security definer
set search_path = public
as $$
  select tenant_id from public.profiles where id = auth.uid()
$$;

-- ---------- Índices que faltavam ----------
create index if not exists financial_events_item_idx
  on financial_events (tenant_id, order_item_id)
  where amazon_order_id is not null and event_group in ('Shipment', 'Refund');
create index if not exists amazon_order_items_sku_idx on amazon_order_items (tenant_id, seller_sku);
create index if not exists traffic_daily_date_idx     on traffic_daily (tenant_id, date);
create index if not exists ads_daily_date_idx         on ads_daily (tenant_id, date);

-- ---------- Materialização da margem por item ----------
create materialized view if not exists mv_order_item_margin as
select * from public.v_order_item_margin;

create unique index if not exists mv_order_item_margin_pk on mv_order_item_margin (tenant_id, order_item_id);
create index if not exists mv_order_item_margin_date_idx on mv_order_item_margin (tenant_id, sale_date);
create index if not exists mv_order_item_margin_sku_idx  on mv_order_item_margin (tenant_id, seller_sku);

-- Só o dono (postgres) e o service_role enxergam a materialização diretamente.
revoke all on mv_order_item_margin from anon, authenticated;

-- View "porteira": roda como owner (sem security_invoker) e filtra pelo tenant do usuário logado.
create or replace view v_order_item_margin_cached
with (security_barrier = true) as
select *
from public.mv_order_item_margin
where tenant_id = current_tenant_id()
   or auth.role() = 'service_role';
grant select on v_order_item_margin_cached to authenticated, service_role;

-- ---------- Views de leitura passam a usar o cache ----------
create or replace view v_daily_units
with (security_invoker = true) as
select tenant_id, asin, seller_sku, sale_date as date,
       sum(quantity)     as units,
       sum(net_revenue)  as revenue,
       sum(gross_margin) as gross_margin,
       count(distinct amazon_order_id) as orders
from v_order_item_margin_cached
group by 1, 2, 3, 4;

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
left join v_ads_spend_daily a on a.tenant_id = s.tenant_id and a.date = s.date;

-- ---------- Atualização (chamada pelo worker ao fim de cada job) ----------
create or replace function refresh_dashboard()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  refresh materialized view concurrently public.mv_order_item_margin;
end;
$$;
revoke execute on function refresh_dashboard() from public, anon, authenticated;
grant  execute on function refresh_dashboard() to service_role;
