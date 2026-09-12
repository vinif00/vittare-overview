-- ============================================================
-- 0011_shipping_discount.sql — Frete grátis do FBA
--
-- A Amazon registra o frete grátis como ShippingPrice (+8,90) e ShippingDiscount (−8,90) no item do pedido,
-- e como ShippingCharge (+8,90) e Promotion (−8,90) nos eventos financeiros. O cliente paga zero de frete.
-- Até aqui a receita somava o frete (+8,90) e as taxas incluíam a Promotion (−8,90): a margem batia, mas
-- receita e taxas ficavam infladas e o imposto (9,5%) era calculado sobre 8,90 a mais por item (493 de 500 itens).
--
-- Correção:
--   receita líquida = item_price + shipping_price − shipping_discount − promotion_discount   (o que o cliente pagou)
--   taxas reais     = eventos negativos exceto Promotion (descontos já estão netados na receita pela Orders API)
-- ============================================================

alter table amazon_order_items add column if not exists shipping_discount numeric(12,2) not null default 0;

-- Backfill a partir do JSON bruto já gravado (o worker passa a preencher nos próximos syncs)
update amazon_order_items
   set shipping_discount = coalesce((raw -> 'ShippingDiscount' ->> 'Amount')::numeric, 0)
 where raw ? 'ShippingDiscount';

create or replace view v_order_item_fees_real
with (security_invoker = true) as
select tenant_id, amazon_order_id, order_item_id, seller_sku,
       sum(amount) filter (where fee_type = 'Principal')                                as principal,
       sum(amount) filter (where fee_type in ('Commission','ReferralFee'))               as referral_fee,
       sum(amount) filter (where fee_type ilike 'FBA%' or fee_type ilike '%Fulfillment%') as fba_fee,
       sum(amount) filter (where fee_type ilike '%Shipping%')                            as shipping_amount,
       sum(amount) filter (where fee_type ilike '%Promotion%')                           as promotion_amount,
       sum(amount) filter (where event_group = 'Refund')                                 as refund_amount,
       -- Promotion fica de fora: o desconto (frete grátis ou cupom) já foi abatido da receita via Orders API
       sum(amount) filter (where amount < 0 and event_group <> 'Refund' and fee_type not ilike 'Promotion%') as total_fees,
       count(*)                                                                          as event_count,
       max(posted_date)                                                                  as last_event_at
from financial_events
where amazon_order_id is not null
  and event_group in ('Shipment','Refund')
group by 1, 2, 3, 4;

create or replace view v_order_item_margin
with (security_invoker = true) as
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
  -- receita líquida = o que o comprador pagou (frete grátis e promoções já abatidos)
  (oi.item_price + oi.shipping_price - oi.shipping_discount - oi.promotion_discount)   as net_revenue,
  -- taxas: real se existir evento financeiro, senão estimada
  coalesce(fr.total_fees, -(fe.total_fee * oi.quantity), 0)                 as amazon_fees,
  (fr.order_item_id is null)                                                as fees_estimated,
  coalesce(fr.refund_amount, 0)                                             as refund_amount,
  -- custo de aquisição
  coalesce(sc.avg_unit_cost, 0) * oi.quantity                               as acquisition_cost,
  (sc.avg_unit_cost is null)                                                as cost_missing,
  -- imposto configurável sobre receita líquida
  (oi.item_price + oi.shipping_price - oi.shipping_discount - oi.promotion_discount) * coalesce(s.tax_pct,0) as taxes,
  -- margem bruta
  (oi.item_price + oi.shipping_price - oi.shipping_discount - oi.promotion_discount)
    + coalesce(fr.total_fees, -(fe.total_fee * oi.quantity), 0)
    + coalesce(fr.refund_amount, 0)
    - coalesce(sc.avg_unit_cost, 0) * oi.quantity
    - (oi.item_price + oi.shipping_price - oi.shipping_discount - oi.promotion_discount) * coalesce(s.tax_pct,0)
                                                                            as gross_margin
from amazon_order_items oi
join amazon_orders o
  on o.tenant_id = oi.tenant_id and o.amazon_order_id = oi.amazon_order_id
left join settings s on s.tenant_id = oi.tenant_id
left join v_order_item_fees_real fr
  on fr.tenant_id = oi.tenant_id and fr.order_item_id = oi.order_item_id
left join fee_estimates fe
  on fe.tenant_id = oi.tenant_id and fe.seller_sku = oi.seller_sku
left join v_sku_cost sc
  on sc.tenant_id = oi.tenant_id and sc.seller_sku = oi.seller_sku
where o.status not in ('Canceled')
  and (oi.item_price > 0 or o.status not in ('Pending', 'Unshipped'));

select refresh_dashboard();
