-- ============================================================
-- 0056_ml_frete_provisorio.sql
--
-- Problema: quando um pedido é feito no Mercado Livre, a comissão de venda (CVVML)
-- é faturada quase imediatamente, mas a linha de frete (CXDE / CFFE) só é faturada
-- pela transportadora 1 a 2 dias depois.
-- Na 0020/0022, o coalesce(ch.real_fees, ...) via que existia uma linha de cobrança
-- no faturamento (a comissão) e deixava de aplicar o frete estimado (shipping_cost_seller),
-- fazendo a margem do pedido parecer R$ 100+ maior durante essa janela de 24-48h.
--
-- Solução:
--   Se a fatura já traz cobrança de frete (CXDE, CFFE, BFFE), usa o frete real faturado.
--   Se a fatura AINDA NÃO tem frete, mas o pedido tem frete do vendedor (> 0),
--   soma o frete do vendedor (e do comprador) provisoriamente às taxas.
-- ============================================================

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
    o.shipping_cost_buyer,
    o.financing_surcharge,
    (o.date_created at time zone coalesce(s.timezone, 'America/Sao_Paulo'))::date as sale_date,
    coalesce(s.tax_pct, 0) as tax_pct,
    (oi.unit_price * oi.quantity) / nullif(
      sum(oi.unit_price * oi.quantity) over (partition by oi.tenant_id, oi.order_id), 0) as weight
  from ml_order_items oi
  join ml_orders o on o.tenant_id = oi.tenant_id and o.order_id = oi.order_id
  left join ml_settings s on s.tenant_id = oi.tenant_id
),
calc as (
  select
    b.*,
    -- receita = produto + frete do comprador + acréscimo de parcelamento (dinheiro de passagem)
    case when b.status = 'cancelled' then 0
         else b.unit_price * b.quantity
              + (b.shipping_cost_buyer + b.financing_surcharge) * coalesce(b.weight, 1) end as net_revenue_c,
    -- base do imposto: só o produto
    case when b.status = 'cancelled' then 0
         else b.unit_price * b.quantity end                                                 as taxable_c
  from item_base b
)
select
  c.tenant_id,
  c.order_id,
  c.order_item_id,
  c.date_created,
  c.sale_date,
  c.status,
  c.item_id,
  c.variation_id,
  c.seller_sku,
  c.title,
  c.quantity,
  c.net_revenue_c as net_revenue,
  -- Taxas:
  -- 1. Se tem faturamento fechado e ele já cobrou frete (shipping_charges is not null), usa o real_fees integral.
  -- 2. Se tem faturamento fechado, mas o frete ainda não entrou na fatura e o pedido tem frete (> 0), soma o frete pendente.
  -- 3. Se não tem faturamento nenhum ainda, usa as estimativas completas (sale_fee + fretes + parcelamento).
  case
    when ch.order_id is not null then
      (ch.real_fees - case when ch.shipping_charges is null
                           then (c.shipping_cost_seller + c.shipping_cost_buyer) else 0 end) * coalesce(c.weight, 1)
    else
      -(c.sale_fee * c.quantity)
        - (c.shipping_cost_seller + c.shipping_cost_buyer + c.financing_surcharge) * coalesce(c.weight, 1)
  end as ml_fees,
  (ch.order_id is null or ch.shipping_charges is null) as fees_estimated,
  case when c.status = 'cancelled' then 0
       else coalesce(k.unit_cost, 0) * c.quantity end as acquisition_cost,
  (k.unit_cost is null) as cost_missing,
  c.taxable_c * c.tax_pct as taxes,
  c.net_revenue_c
    + case
        when ch.order_id is not null then
          (ch.real_fees - case when ch.shipping_charges is null
                               then (c.shipping_cost_seller + c.shipping_cost_buyer) else 0 end) * coalesce(c.weight, 1)
        else
          -(c.sale_fee * c.quantity)
            - (c.shipping_cost_seller + c.shipping_cost_buyer + c.financing_surcharge) * coalesce(c.weight, 1)
      end
    - case when c.status = 'cancelled' then 0 else coalesce(k.unit_cost, 0) * c.quantity end
    - c.taxable_c * c.tax_pct as gross_margin
from calc c
left join v_ml_order_charges ch on ch.tenant_id = c.tenant_id and ch.order_id = c.order_id
left join lateral (
  select sc.unit_cost
  from v_ml_sku_cost sc
  where sc.tenant_id = c.tenant_id and sc.item_id = c.item_id
  order by
    (sc.unit_cost is not null) desc,
    (sc.variation_id = c.variation_id) desc,
    (sc.variation_id = '') desc,
    sc.variation_id
  limit 1
) k on true;

-- Recarrega o cache com a regra calibrada
refresh materialized view public.mv_ml_order_item_margin;
