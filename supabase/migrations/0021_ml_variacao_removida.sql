-- ============================================================
-- 0021_ml_variacao_removida.sql — Custo continua valendo quando a variação some do anúncio
--
-- Sintoma: o anúncio PA2006-VITTA (MLB4209733673) foi vinculado ao produto 7898523727251
-- (AP PA AD NY F CONT PRETO PVC, CBEMED, R$ 56,27), mas as vendas continuaram com `cost_missing`.
--
-- Causa: as duas vendas são de 2025 e trazem `variation_id = 190863755067`; hoje o anúncio não tem
-- mais variações, então `ml_items` só tem a linha com `variation_id = ''`. O join do custo exigia
-- igualdade em (item_id, variation_id) e não casava. Toda venda de uma variação que o vendedor
-- removeu depois ficava sem custo, para sempre.
--
-- Correção: o custo passa a ser resolvido por LATERAL, na ordem
--   1. linha com custo e mesma variação
--   2. linha com custo do anúncio sem variação ('')
--   3. qualquer linha com custo do mesmo anúncio
--   4. nada → cost_missing continua true
-- Variações de um mesmo anúncio no ML são cor/tamanho do mesmo produto, então cair para outra
-- variação é uma aproximação aceitável; se um dia houver variações com custos diferentes de
-- verdade, o caminho é vincular cada uma em /ml/configuracoes (o passo 1 tem prioridade).
--
-- Alcance hoje: 5 itens de pedido órfãos (R$ 261,82), 2 deles recuperáveis (R$ 197,32).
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
    (oi.unit_price * oi.quantity) / nullif(
      sum(oi.unit_price * oi.quantity) over (partition by oi.tenant_id, oi.order_id), 0) as weight
  from ml_order_items oi
  join ml_orders o on o.tenant_id = oi.tenant_id and o.order_id = oi.order_id
  left join ml_settings s on s.tenant_id = oi.tenant_id
),
calc as (
  select
    b.*,
    case when b.status = 'cancelled' then 0
         else b.unit_price * b.quantity + b.shipping_cost_buyer * coalesce(b.weight, 1) end as net_revenue_c,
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
left join lateral (
  select sc.unit_cost
  from v_ml_sku_cost sc
  where sc.tenant_id = c.tenant_id
    and sc.item_id = c.item_id
  order by
    (sc.unit_cost is not null) desc,          -- 1º: alguma linha com custo
    (sc.variation_id = c.variation_id) desc,  -- 2º: a variação exata da venda
    (sc.variation_id = '') desc,              -- 3º: o anúncio sem variação
    sc.variation_id                           -- desempate estável
  limit 1
) k on true;

refresh materialized view public.mv_ml_order_item_margin;
