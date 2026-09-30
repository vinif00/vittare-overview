-- ============================================================
-- 0075_v_daily_units_ops.sql — unidades do dia COM pedido pendente
--
-- `v_daily_units` / `v_order_item_margin` (0009) excluem Pending/Unshipped sem preço: no P&L
-- isso evita margem negativa fantasma. Operação de estoque é o contrário: a Amazon já reserva
-- a unidade no FBA quando o pedido nasce, mesmo sem pagamento confirmado.
--
-- Esta view NÃO alimenta o dashboard de faturamento. Só o Telegram de vendas do dia anterior.
-- Canceled fica de fora. Pending e PendingAvailability entram em units_pending.
-- ============================================================

create or replace view v_daily_units_ops
with (security_invoker = true) as
select
  oi.tenant_id,
  (o.purchase_date at time zone coalesce(s.timezone, 'America/Sao_Paulo'))::date as sale_date,
  oi.seller_sku,
  min(oi.asin)                                          as asin,
  max(coalesce(m.title, oi.title))                      as title,
  sum(oi.quantity)::bigint                              as units,
  sum(oi.quantity) filter (
    where o.status in ('Pending', 'PendingAvailability')
  )::bigint                                             as units_pending,
  sum(oi.quantity) filter (
    where o.status not in ('Pending', 'PendingAvailability')
  )::bigint                                             as units_ok,
  count(distinct o.amazon_order_id)::bigint             as orders
from amazon_order_items oi
join amazon_orders o
  on o.tenant_id = oi.tenant_id and o.amazon_order_id = oi.amazon_order_id
left join settings s on s.tenant_id = oi.tenant_id
left join sku_map m
  on m.tenant_id = oi.tenant_id and m.seller_sku = oi.seller_sku
where o.status not in ('Canceled')
  and oi.quantity > 0
group by oi.tenant_id,
         (o.purchase_date at time zone coalesce(s.timezone, 'America/Sao_Paulo'))::date,
         oi.seller_sku;

grant select on v_daily_units_ops to authenticated, service_role;

comment on view v_daily_units_ops is
  'Unidades por SKU e dia (fuso settings.timezone), incluindo Pending. Fora do P&L. Canceled excluido.';
