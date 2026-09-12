-- ============================================================
-- 0018_ml_views.sql — Regras de negócio do canal Mercado Livre
--
-- Espelham em intenção as views da Amazon (0002/0004/0013), mas são objetos SEPARADOS, lendo só
-- tabelas ml_*. O único ponto de contato com a Amazon é `v_product_unit_cost_cached`: o preço médio
-- das notas fiscais, o mesmo número nos dois canais (é o mesmo estoque físico e a mesma compra).
--
-- REGRA DESTE ARQUIVO: aditivo. Nenhum `alter`/`create or replace` em objeto existente, e a
-- `refresh_dashboard()` da Amazon não é tocada — o ML tem a sua, `refresh_ml_dashboard()`.
--
-- Margem por item vendido:
--   receita   = unit_price × quantidade   (o ML já devolve o preço líquido de desconto)
--   taxas     = REAIS do faturamento quando o período fechou; senão estimadas (sale_fee + frete)
--   custo     = preço médio da NF-e × units_per_sku × quantidade
--   imposto   = ml_settings.tax_pct sobre a receita
--   margem    = receita + taxas(negativas) − custo − imposto
-- ============================================================

-- ---------- Custo por anúncio ----------
-- units_per_sku cobre kit/fardo (1 venda = N unidades do produto interno), igual ao sku_map (0008).
create or replace view v_ml_sku_cost
with (security_invoker = true) as
select
  i.tenant_id,
  i.item_id,
  i.variation_id,
  i.seller_sku,
  i.product_id,
  i.units_per_sku,
  c.avg_unit_cost,
  c.avg_unit_cost * i.units_per_sku as unit_cost
from ml_items i
left join v_product_unit_cost_cached c
  on c.tenant_id = i.tenant_id and c.product_id = i.product_id;

-- ---------- Taxas reais por pedido ----------
-- Cobrança vem negativa e estorno positivo (0017), então basta somar.
-- Só entram linhas ligadas a um pedido; armazenamento (CFWA) e publicidade (PADS) são do período
-- e aparecem em v_ml_daily_other_charges.
create or replace view v_ml_order_charges
with (security_invoker = true) as
select
  tenant_id,
  order_id,
  sum(amount)                                                      as real_fees,
  sum(amount) filter (where charge_type like 'CVV%')               as commission,
  sum(amount) filter (where charge_type in ('CFFE','CXDE','BFFE')) as shipping_charges,
  sum(amount) filter (where charge_type = 'CFONPN')                as installment_fee,
  count(*)                                                         as charge_lines
from ml_billing_charges
where order_id is not null
group by 1, 2;

-- ---------- Cobranças do período sem pedido (armazenamento Full, publicidade) ----------
create or replace view v_ml_daily_other_charges
with (security_invoker = true) as
select
  b.tenant_id,
  (b.charged_at at time zone coalesce(s.timezone, 'America/Sao_Paulo'))::date as date,
  sum(b.amount)                                          as other_charges,
  sum(b.amount) filter (where b.charge_type = 'PADS')    as ads_spend,
  sum(b.amount) filter (where b.charge_type like 'CFW%') as storage_fees
from ml_billing_charges b
left join ml_settings s on s.tenant_id = b.tenant_id
where b.order_id is null and b.charged_at is not null
group by 1, 2;

-- ---------- Margem por item vendido ----------
create or replace view v_ml_order_item_margin
with (security_invoker = true) as
with item_base as (
  select
    oi.tenant_id,
    oi.order_item_id,
    oi.order_id,
    oi.item_id,
    oi.variation_id,
    oi.seller_sku,
    oi.title,
    oi.quantity,
    oi.unit_price,
    oi.sale_fee,
    o.date_created,
    o.status,
    o.shipping_cost_seller,
    (o.date_created at time zone coalesce(s.timezone, 'America/Sao_Paulo'))::date as sale_date,
    coalesce(s.tax_pct, 0) as tax_pct,
    -- receita bruta do item (o ML já entrega unit_price líquido de desconto)
    case when o.status = 'cancelled' then 0 else oi.unit_price * oi.quantity end as net_revenue,
    -- peso do item dentro do pedido, para ratear taxas e frete que vêm no nível do pedido
    (oi.unit_price * oi.quantity) / nullif(
      sum(oi.unit_price * oi.quantity) over (partition by oi.tenant_id, oi.order_id), 0) as weight
  from ml_order_items oi
  join ml_orders o on o.tenant_id = oi.tenant_id and o.order_id = oi.order_id
  left join ml_settings s on s.tenant_id = oi.tenant_id
)
select
  b.tenant_id,
  b.order_id,
  b.order_item_id,
  b.date_created,
  b.sale_date,
  b.status,
  b.item_id,
  b.variation_id,
  b.seller_sku,
  b.title,
  b.quantity,
  b.net_revenue,
  -- taxas: reais quando o faturamento do período já tem o pedido; senão estimadas
  coalesce(
    ch.real_fees * coalesce(b.weight, 1),
    -(b.sale_fee * b.quantity) - b.shipping_cost_seller * coalesce(b.weight, 1)
  )                                                                              as ml_fees,
  (ch.order_id is null)                                                          as fees_estimated,
  case when b.status = 'cancelled' then 0
       else coalesce(c.unit_cost, 0) * b.quantity end                            as acquisition_cost,
  (c.unit_cost is null)                                                          as cost_missing,
  b.net_revenue * b.tax_pct                                                      as taxes,
  b.net_revenue
    + coalesce(ch.real_fees * coalesce(b.weight, 1),
               -(b.sale_fee * b.quantity) - b.shipping_cost_seller * coalesce(b.weight, 1))
    - case when b.status = 'cancelled' then 0 else coalesce(c.unit_cost, 0) * b.quantity end
    - b.net_revenue * b.tax_pct                                                  as gross_margin
from item_base b
left join v_ml_order_charges ch on ch.tenant_id = b.tenant_id and ch.order_id = b.order_id
left join v_ml_sku_cost c
  on c.tenant_id = b.tenant_id and c.item_id = b.item_id and c.variation_id = b.variation_id;

-- Cache (mesmo motivo da 0005/0006: RLS + window function estouram os 8 s do PostgREST)
create materialized view if not exists mv_ml_order_item_margin as
select * from public.v_ml_order_item_margin;
create unique index if not exists mv_ml_order_item_margin_pk on mv_ml_order_item_margin (tenant_id, order_item_id);
create index if not exists mv_ml_order_item_margin_date_idx on mv_ml_order_item_margin (tenant_id, sale_date);
revoke all on mv_ml_order_item_margin from anon, authenticated;

create or replace view v_ml_order_item_margin_cached
with (security_barrier = true) as
select *
from public.mv_ml_order_item_margin
where tenant_id = current_tenant_id()
   or current_user not in ('anon', 'authenticated');
grant select on v_ml_order_item_margin_cached to authenticated, service_role;

-- ---------- Unidades por dia e por anúncio ----------
create or replace view v_ml_daily_units
with (security_invoker = true) as
select
  tenant_id, sale_date as date, item_id, variation_id, seller_sku, max(title) as title,
  sum(quantity)      as units,
  sum(net_revenue)   as revenue,
  sum(gross_margin)  as gross_margin,
  count(distinct order_id) as orders
from v_ml_order_item_margin_cached
where status <> 'cancelled'
group by 1, 2, 3, 4, 5;

-- ---------- P&L diário do canal ----------
create or replace view v_ml_daily_pnl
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
)
select
  s.tenant_id, s.date, s.orders, s.units, s.net_revenue, s.ml_fees,
  s.acquisition_cost, s.taxes, s.gross_margin,
  coalesce(o.other_charges, 0)              as other_charges,
  coalesce(o.ads_spend, 0)                  as ads_spend,
  coalesce(o.storage_fees, 0)               as storage_fees,
  s.gross_margin + coalesce(o.other_charges, 0) as net_margin,
  case when s.net_revenue > 0
       then (s.gross_margin + coalesce(o.other_charges, 0)) / s.net_revenue end as net_margin_pct,
  s.has_estimates, s.has_missing_cost
from sales s
left join v_ml_daily_other_charges o on o.tenant_id = s.tenant_id and o.date = s.date;

-- ---------- Estoque ----------
create or replace view v_ml_inventory_latest
with (security_invoker = true) as
select distinct on (tenant_id, inventory_id)
  tenant_id, inventory_id, item_id, seller_sku, available_qty, not_available_qty, total_qty, snapshot_at
from ml_inventory_snapshots
order by tenant_id, inventory_id, snapshot_at desc;

-- Cobertura por anúncio. Full usa o estoque do fulfillment; os demais usam a quantidade do anúncio
-- (no ML só existe uma quantidade publicada, não há "estoque em casa" auditável pela API).
create or replace view v_ml_stock_coverage
with (security_invoker = true) as
with vel as (
  select
    tenant_id, item_id, variation_id,
    sum(units) filter (where date >= current_date - 7)  / 7.0  as avg7,
    sum(units) filter (where date >= current_date - 30) / 30.0 as avg30
  from v_ml_daily_units
  group by 1, 2, 3
)
select
  i.tenant_id,
  i.item_id,
  i.variation_id,
  i.seller_sku,
  i.title,
  i.thumbnail,
  i.status,
  i.logistic_type,
  (i.logistic_type = 'fulfillment')                                      as is_full,
  coalesce(inv.available_qty, i.available_quantity, 0)                   as stock_qty,
  inv.not_available_qty,
  coalesce(v.avg7, 0)                                                    as avg7,
  coalesce(v.avg30, 0)                                                   as avg30,
  (0.6 * coalesce(v.avg7, 0) + 0.4 * coalesce(v.avg30, 0))               as daily_rate,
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
  end                                                                    as level,
  greatest(
    ceil((0.6 * coalesce(v.avg7, 0) + 0.4 * coalesce(v.avg30, 0))
         * (coalesce(s.coverage_target_days, 45) + coalesce(s.lead_time_days, 30))
         - coalesce(inv.available_qty, i.available_quantity, 0)), 0)     as suggested_purchase
from ml_items i
left join ml_settings s        on s.tenant_id = i.tenant_id
left join v_ml_inventory_latest inv
       on inv.tenant_id = i.tenant_id and inv.inventory_id = i.inventory_id
left join vel v on v.tenant_id = i.tenant_id and v.item_id = i.item_id and v.variation_id = i.variation_id
where i.status <> 'closed';

-- ---------- Conversão (visitas × vendas) ----------
-- "visita única por dia" (ML) não é "sessão" (Amazon): não somar entre canais.
create or replace view v_ml_item_conversion
with (security_invoker = true) as
select
  coalesce(vi.tenant_id, u.tenant_id)          as tenant_id,
  coalesce(vi.date, u.date)                    as date,
  coalesce(vi.item_id, u.item_id)              as item_id,
  coalesce(vi.visits, 0)                       as visits,
  coalesce(u.units, 0)                         as units,
  coalesce(u.revenue, 0)                       as revenue,
  case when coalesce(vi.visits, 0) > 0
       then coalesce(u.units, 0)::numeric / vi.visits end as conversion
from ml_visits_daily vi
full join (
  select tenant_id, date, item_id, sum(units) as units, sum(revenue) as revenue
  from v_ml_daily_units group by 1, 2, 3
) u on u.tenant_id = vi.tenant_id and u.date = vi.date and u.item_id = vi.item_id;

-- ---------- Resumo por anúncio (30 dias) ----------
create or replace view v_ml_product_summary_30d
with (security_invoker = true) as
with s30 as (
  select tenant_id, item_id, variation_id,
         sum(units)        as units30,
         sum(revenue)      as revenue30,
         sum(gross_margin) as gross_margin30,
         sum(orders)       as orders30
  from v_ml_daily_units
  where date >= current_date - 30
  group by 1, 2, 3
),
v30 as (
  select tenant_id, item_id, sum(visits) as visits30
  from ml_visits_daily
  where date >= current_date - 30
  group by 1, 2
)
select
  i.tenant_id,
  i.item_id,
  i.variation_id,
  i.seller_sku,
  i.title,
  i.thumbnail,
  i.permalink,
  i.status,
  i.logistic_type,
  i.price,
  i.product_id,
  c.unit_cost,
  coalesce(s.units30, 0)      as units30,
  coalesce(s.revenue30, 0)    as revenue30,
  coalesce(s.gross_margin30, 0) as gross_margin30,
  coalesce(s.orders30, 0)     as orders30,
  case when coalesce(s.revenue30, 0) > 0 then s.gross_margin30 / s.revenue30 end as margin_pct30,
  v.visits30,
  case when coalesce(v.visits30, 0) > 0 then coalesce(s.units30, 0)::numeric / v.visits30 end as conversion30,
  cov.stock_qty,
  cov.days_left,
  cov.level as stock_level,
  cov.suggested_purchase
from ml_items i
left join s30 s   on s.tenant_id = i.tenant_id and s.item_id = i.item_id and s.variation_id = i.variation_id
left join v30 v   on v.tenant_id = i.tenant_id and v.item_id = i.item_id
left join v_ml_sku_cost c on c.tenant_id = i.tenant_id and c.item_id = i.item_id and c.variation_id = i.variation_id
left join v_ml_stock_coverage cov
       on cov.tenant_id = i.tenant_id and cov.item_id = i.item_id and cov.variation_id = i.variation_id;

-- ---------- Refresh do cache do ML (separado do da Amazon) ----------
create or replace function refresh_ml_dashboard()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  refresh materialized view concurrently public.mv_ml_order_item_margin;
exception
  when feature_not_supported or object_not_in_prerequisite_state then
    -- primeira carga (matview nunca populada) não aceita CONCURRENTLY
    refresh materialized view public.mv_ml_order_item_margin;
end $$;

grant execute on function refresh_ml_dashboard() to service_role;

-- Primeira carga
refresh materialized view public.mv_ml_order_item_margin;
