-- 0090 — o custo do produto reembolsado que não voltou vendável aparece em Reemb.
--
-- A 0089 tirou a receita e deixou em Reemb. só a taxa retida (20% da comissão + FBA).
-- O custo FIFO da unidade que não voltou SELLABLE continuava na coluna Custo.
--
-- Agora, no item reembolsado:
--   * Custo fica só com as unidades que a venda manteve;
--   * Reemb. soma a taxa retida e o custo das unidades que não voltaram vendáveis.
-- A margem do dia não muda: o valor só troca de coluna.

create or replace view v_order_item_margin
with (security_invoker = true) as
with base as (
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
    (oi.item_price + oi.shipping_price - oi.shipping_discount - oi.promotion_discount) as revenue_bruta,
    coalesce(fr.total_fees, -(fe.total_fee * oi.quantity), 0) as fees_venda,
    (fr.order_item_id is null) as fees_estimated,
    coalesce(fr.refund_amount, 0) as refund_bruto,
    coalesce(fr.refund_revenue, 0) as refund_revenue,
    coalesce(fr.refund_fee_adjust, 0) as refund_fee_adjust,
    coalesce(sc.total_cost, 0) as custo_fifo,
    (sc.sale_key is null or sc.cost_missing) as cost_missing,
    coalesce(s.tax_pct, 0) as tax_pct,
    coalesce(rt.sellable_qty, 0) as sellable_qty
  from amazon_order_items oi
  join amazon_orders o
    on o.tenant_id = oi.tenant_id and o.amazon_order_id = oi.amazon_order_id
  left join settings s on s.tenant_id = oi.tenant_id
  left join v_order_item_fees_real fr
    on fr.tenant_id = oi.tenant_id and fr.order_item_id = oi.order_item_id
  left join fee_estimates fe
    on fe.tenant_id = oi.tenant_id and fe.seller_sku = oi.seller_sku
  left join v_sale_cost_cached sc
    on sc.tenant_id = oi.tenant_id and sc.channel = 'amazon' and sc.sale_key = oi.order_item_id
  left join v_order_sku_returns rt
    on rt.tenant_id = oi.tenant_id
   and rt.amazon_order_id = oi.amazon_order_id
   and rt.seller_sku = oi.seller_sku
  where o.status not in ('Canceled')
    and (oi.item_price > 0 or o.status not in ('Pending', 'Unshipped'))
),
calc as (
  select
    b.*,
    (b.revenue_bruta + b.refund_revenue) as revenue_liquida,
    (b.fees_venda + b.refund_fee_adjust) as fees_depois_estorno,
    case
      when b.refund_bruto = 0 then 1::numeric
      when b.revenue_bruta > 0 then greatest(b.revenue_bruta + b.refund_revenue, 0) / b.revenue_bruta
      else 0::numeric
    end as parte_que_ficou,
    greatest(b.quantity - b.sellable_qty, 0) as unidades_fora
  from base b
),
split as (
  select
    c.*,
    -- Custo FIFO já ignora unidade que voltou SELLABLE. O que sobra é rateado:
    -- venda que ficou continua em Custo; unidade reembolsada que não voltou vai para Reemb.
    case
      when c.unidades_fora <= 0 then 0::numeric
      else c.custo_fifo
           * greatest(c.unidades_fora - c.quantity * c.parte_que_ficou, 0)
           / c.unidades_fora
    end as custo_reembolsado
  from calc c
)
select
  tenant_id,
  amazon_order_id,
  order_item_id,
  purchase_date,
  sale_date,
  status,
  fulfillment_channel,
  seller_sku,
  asin,
  title,
  quantity,
  revenue_liquida as net_revenue,
  fees_depois_estorno * parte_que_ficou as amazon_fees,
  fees_estimated,
  fees_depois_estorno * (1 - parte_que_ficou) - custo_reembolsado as refund_amount,
  custo_fifo - custo_reembolsado as acquisition_cost,
  cost_missing,
  revenue_liquida * tax_pct as taxes,
  revenue_liquida
    + fees_depois_estorno
    - custo_fifo
    - revenue_liquida * tax_pct as gross_margin
from split;
