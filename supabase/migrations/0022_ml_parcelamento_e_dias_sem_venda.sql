-- ============================================================
-- 0022_ml_parcelamento_e_dias_sem_venda.sql
--
-- Dois achados ao investigar os dias negativos de setembro/2026 no ML.
--
-- (1) ACRÉSCIMO DE PARCELAMENTO — mesmo caso do frete (0020)
--     Pedido 2000018337229014 (07/09): produto R$ 298,35, mas o comprador pagou R$ 344,87
--     (`payments[].total_paid_amount`). O ML repassa esse valor e depois debita a diferença como
--     CFONPN "Taxa de parcelamento (equivalente ao acréscimo no preço pago pelo comprador)" —
--     exatamente R$ 46,52. Conferido em 12 pedidos: o acréscimo do comprador é IGUAL à cobrança,
--     em todos, até o centavo.
--     A view descontava a taxa sem somar a entrada, e a margem saía R$ 46,52 menor. Com a correção,
--     esse pedido rende os mesmos R$ 217,67 líquidos das outras vendas do mesmo produto.
--
--     Cuidado: `total_paid_amount − transaction_amount − shipping_cost` também fica NEGATIVO quando
--     o ML dá desconto ao comprador por conta própria (visto: −R$ 60,00, comprador pagou menos e o
--     vendedor recebeu o valor cheio). Por isso o acréscimo é truncado em zero.
--
-- (2) DIA COM COBRANÇA E SEM VENDA SUMIA DO P&L
--     `v_ml_daily_pnl` partia das vendas e fazia left join nas cobranças; dia sem venda nenhuma
--     simplesmente não existia na tabela. Só entre 28/08 e 12/09 isso escondeu R$ 39,05 de
--     publicidade e armazenagem (5 dias). Agora a base de datas é a união dos dois lados.
--
-- Aditivo: coluna nova em tabela do ML e views do ML. Nada da Amazon é tocado.
-- ============================================================

alter table ml_orders add column if not exists financing_surcharge numeric(12,2) not null default 0;

comment on column ml_orders.financing_surcharge is
  'Acréscimo de parcelamento pago pelo comprador (total_paid_amount − transaction_amount − shipping_cost). '
  'O ML repassa e depois debita como CFONPN, então é receita de passagem. Nunca negativo.';

-- Backfill a partir do JSON que já está gravado (não precisa refazer o sync)
update ml_orders o
set financing_surcharge = greatest(
  coalesce((
    select sum(
      coalesce((p->>'total_paid_amount')::numeric, 0)
      - coalesce((p->>'transaction_amount')::numeric, 0)
      - coalesce((p->>'shipping_cost')::numeric, 0))
    from jsonb_array_elements(o.raw->'payments') p
  ), 0), 0)
where o.raw ? 'payments';

-- ---------- Margem: o acréscimo entra na receita, como o frete do comprador ----------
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
    -- receita = produto + frete do comprador + acréscimo de parcelamento (os dois últimos são
    -- dinheiro de passagem: entram na conta e o ML debita de volta)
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
  coalesce(
    ch.real_fees * coalesce(c.weight, 1),
    -(c.sale_fee * c.quantity)
      - (c.shipping_cost_seller + c.shipping_cost_buyer + c.financing_surcharge) * coalesce(c.weight, 1)
  )                                                                              as ml_fees,
  (ch.order_id is null)                                                          as fees_estimated,
  case when c.status = 'cancelled' then 0
       else coalesce(k.unit_cost, 0) * c.quantity end                            as acquisition_cost,
  (k.unit_cost is null)                                                          as cost_missing,
  c.taxable_c * c.tax_pct                                                        as taxes,
  c.net_revenue_c
    + coalesce(ch.real_fees * coalesce(c.weight, 1),
               -(c.sale_fee * c.quantity)
                 - (c.shipping_cost_seller + c.shipping_cost_buyer + c.financing_surcharge) * coalesce(c.weight, 1))
    - case when c.status = 'cancelled' then 0 else coalesce(k.unit_cost, 0) * c.quantity end
    - c.taxable_c * c.tax_pct                                                    as gross_margin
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

-- ---------- P&L diário: dia com cobrança e sem venda também é um dia ----------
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
),
dias as (
  select tenant_id, date from sales
  union
  select tenant_id, date from v_ml_daily_other_charges
)
select
  d.tenant_id,
  d.date,
  coalesce(s.orders, 0)             as orders,
  coalesce(s.units, 0)              as units,
  coalesce(s.net_revenue, 0)        as net_revenue,
  coalesce(s.ml_fees, 0)            as ml_fees,
  coalesce(s.acquisition_cost, 0)   as acquisition_cost,
  coalesce(s.taxes, 0)              as taxes,
  coalesce(s.gross_margin, 0)       as gross_margin,
  coalesce(o.other_charges, 0)      as other_charges,
  coalesce(o.ads_spend, 0)          as ads_spend,
  coalesce(o.storage_fees, 0)       as storage_fees,
  coalesce(s.gross_margin, 0) + coalesce(o.other_charges, 0) as net_margin,
  case when coalesce(s.net_revenue, 0) > 0
       then (coalesce(s.gross_margin, 0) + coalesce(o.other_charges, 0)) / s.net_revenue end as net_margin_pct,
  coalesce(s.has_estimates, false)  as has_estimates,
  coalesce(s.has_missing_cost, false) as has_missing_cost,
  coalesce(o.shipping_other, 0)     as shipping_other
from dias d
left join sales s                     on s.tenant_id = d.tenant_id and s.date = d.date
left join v_ml_daily_other_charges o  on o.tenant_id = d.tenant_id and o.date = d.date;

refresh materialized view public.mv_ml_order_item_margin;
