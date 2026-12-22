-- 0089 — reembolso sai da receita do dia da venda.
--
-- Antes: a receita ficava cheia e a coluna Reemb. trazia o líquido do estorno
-- (principal de volta, comissão devolvida, taxa de reembolso). O imposto de 9,5%
-- continuava sobre a venda reembolsada.
--
-- Agora, no dia da venda:
--   * a receita cai o valor estornado ao cliente;
--   * o imposto incide só sobre o que ficou;
--   * a comissão volta e a Amazon retém 20% dela (RefundCommission) + o FBA;
--   * Reemb. mostra só essa taxa retida;
--   * o custo FIFO já zera quando a unidade volta SELLABLE (0013/0024).
-- A margem muda só pelo imposto que deixa de ser cobrado no reembolso.

create or replace view v_order_item_fees_real
with (security_invoker = true) as
select tenant_id, amazon_order_id, order_item_id, seller_sku,
       sum(amount) filter (where fee_type = 'Principal')                                as principal,
       sum(amount) filter (where fee_type in ('Commission','ReferralFee','AmazonForAllFee')) as referral_fee,
       sum(amount) filter (where fee_type ilike 'FBA%' or fee_type ilike '%Fulfillment%') as fba_fee,
       sum(amount) filter (where fee_type ilike '%Shipping%')                            as shipping_amount,
       sum(amount) filter (where fee_type ilike '%Promotion%')                           as promotion_amount,
       sum(amount) filter (where event_group = 'Refund')                                 as refund_amount,
       -- Promotion fica de fora: o desconto (frete grátis ou cupom) já foi abatido da receita via Orders API
       sum(amount) filter (where amount < 0 and event_group <> 'Refund' and fee_type not ilike 'Promotion%') as total_fees,
       count(*)                                                                          as event_count,
       max(posted_date)                                                                  as last_event_at,
       -- Colunas novas no fim: CREATE OR REPLACE VIEW não troca a ordem das antigas.
       -- Dinheiro devolvido ao cliente: principal, frete, embrulho, promoção e imposto da nota.
       sum(amount) filter (
         where event_group = 'Refund'
           and fee_type in (
             'Principal', 'ShippingCharge', 'GiftWrap',
             'Promotion:PromotionMetaDataDefinitionValue',
             'Tax', 'ShippingTax', 'GiftWrapTax'
           )
       ) as refund_revenue,
       -- O resto do estorno: comissão devolvida, 20% retido, chargeback de frete/embrulho.
       sum(amount) filter (
         where event_group = 'Refund'
           and fee_type not in (
             'Principal', 'ShippingCharge', 'GiftWrap',
             'Promotion:PromotionMetaDataDefinitionValue',
             'Tax', 'ShippingTax', 'GiftWrapTax'
           )
       ) as refund_fee_adjust
from financial_events
where amazon_order_id is not null
  and event_group in ('Shipment','Refund')
group by 1, 2, 3, 4;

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
    coalesce(sc.total_cost, 0) as acquisition_cost,
    (sc.sale_key is null or sc.cost_missing) as cost_missing,
    coalesce(s.tax_pct, 0) as tax_pct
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
    end as parte_que_ficou
  from base b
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
  fees_depois_estorno * (1 - parte_que_ficou) as refund_amount,
  acquisition_cost,
  cost_missing,
  revenue_liquida * tax_pct as taxes,
  revenue_liquida
    + fees_depois_estorno
    - acquisition_cost
    - revenue_liquida * tax_pct as gross_margin
from calc;
