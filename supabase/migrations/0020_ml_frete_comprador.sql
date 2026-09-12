-- ============================================================
-- 0020_ml_frete_comprador.sql — Frete pago pelo comprador é receita do vendedor
--
-- Sintoma: 01/09/2026 com margem negativa. Dois pedidos idênticos do MYBABY-ROSA-VT (R$ 298,35):
--   Rio de Janeiro     taxas R$  -80,68 (27%)  margem  R$  29,33
--   Simplício Mendes/PI taxas R$ -153,67 (52%)  margem  R$ -43,66
--
-- Causa: no pedido do Piauí o comprador pagou R$ 72,99 de frete (paid_amount = 371,34), e o ML
-- cobrou do vendedor o frete INTEIRO (CXDE R$ 122,34 = 49,35 do vendedor + 72,99 repassados).
-- A view somava a cobrança cheia nas taxas mas jogava fora os R$ 72,99 que o vendedor recebeu:
-- a margem saía exatamente R$ 72,99 menor. Com a correção, o pedido volta para os mesmos R$ 29,33
-- de todas as outras vendas do SKU.
--
-- Regra nova:
--   receita         = unit_price × qtd  +  frete pago pelo comprador (rateado por item)
--   taxas estimadas = −(sale_fee × qtd) − (frete do vendedor + frete do comprador)
--   taxas reais     = faturamento, que já traz o frete cheio
--   imposto         = tax_pct × SÓ a receita do produto (o frete do comprador é dinheiro de
--                     passagem: entra e sai; decisão do dono em 12/09/2026, revisar com o contador)
-- Os dois caminhos de taxa passam a dar o mesmo número; antes só o caminho "real" errava.
--
-- Diferença consciente para a Amazon: lá `v_order_item_margin` soma `shipping_price` na receita E
-- na base do imposto. Na prática dá no mesmo, porque na Amazon o frete cobrado do comprador é
-- integralmente descontado (frete grátis FBA): R$ 59,74 cobrados e R$ 59,74 de desconto em 1.000
-- itens. No ML o valor é real, então a diferença aparece.
--
-- Aditivo: redefine só views do próprio canal ML. Nada da Amazon é tocado.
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
    (o.date_created at time zone coalesce(s.timezone, 'America/Sao_Paulo'))::date as sale_date,
    coalesce(s.tax_pct, 0) as tax_pct,
    -- peso do item dentro do pedido, para ratear o que vem no nível do pedido
    (oi.unit_price * oi.quantity) / nullif(
      sum(oi.unit_price * oi.quantity) over (partition by oi.tenant_id, oi.order_id), 0) as weight
  from ml_order_items oi
  join ml_orders o on o.tenant_id = oi.tenant_id and o.order_id = oi.order_id
  left join ml_settings s on s.tenant_id = oi.tenant_id
),
calc as (
  select
    b.*,
    -- receita: produto + frete que o comprador pagou (o ML repassa e depois cobra o frete cheio)
    case when b.status = 'cancelled' then 0
         else b.unit_price * b.quantity + b.shipping_cost_buyer * coalesce(b.weight, 1) end as net_revenue_c,
    -- base do imposto: só o produto (o frete do comprador não é faturamento seu)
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
  coalesce(
    ch.real_fees * coalesce(c.weight, 1),
    -(c.sale_fee * c.quantity)
      - (c.shipping_cost_seller + c.shipping_cost_buyer) * coalesce(c.weight, 1)
  )                                                                              as ml_fees,
  (ch.order_id is null)                                                          as fees_estimated,
  case when c.status = 'cancelled' then 0
       else coalesce(k.unit_cost, 0) * c.quantity end                            as acquisition_cost,
  (k.unit_cost is null)                                                          as cost_missing,
  c.taxable_c * c.tax_pct                                                        as taxes,
  c.net_revenue_c
    + coalesce(ch.real_fees * coalesce(c.weight, 1),
               -(c.sale_fee * c.quantity)
                 - (c.shipping_cost_seller + c.shipping_cost_buyer) * coalesce(c.weight, 1))
    - case when c.status = 'cancelled' then 0 else coalesce(k.unit_cost, 0) * c.quantity end
    - c.taxable_c * c.tax_pct                                                    as gross_margin
from calc c
left join v_ml_order_charges ch on ch.tenant_id = c.tenant_id and ch.order_id = c.order_id
left join v_ml_sku_cost k
  on k.tenant_id = c.tenant_id and k.item_id = c.item_id and k.variation_id = c.variation_id;

-- Recarrega o cache com a regra nova
refresh materialized view public.mv_ml_order_item_margin;
