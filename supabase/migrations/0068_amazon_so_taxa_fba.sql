-- ============================================================
-- 0068_amazon_so_taxa_fba.sql
-- A taxa fixa usada no preço, na margem esperada e no breakeven
-- passa a ser só a logística FBA (FBAPerUnitFulfillmentFee).
--
-- Antes, fixed_fee era a sobra de tudo que não era comissão:
-- embrulho (GiftwrapChargeback) e estorno de frete (ShippingChargeback)
-- entravam como custo. O comprador paga esses valores e a Amazon
-- devolve o débito na mesma linha; o líquido para o vendedor é zero.
-- Caso: BIC0948-VIT no pedido 701-8795054-7667465 aparecia com
-- R$ 9,90 (FBA R$ 6,00 + embrulho R$ 3,90). CORRETOR-BOOST-G
-- aparecia com R$ 13,90 em vez dos R$ 5,00 de FBA.
-- ============================================================

create or replace view v_sku_fee_profile
with (security_invoker = true) as
with latest_orders as (
  select distinct on (fr.tenant_id, fr.seller_sku)
    fr.tenant_id,
    fr.seller_sku,
    o.purchase_date as last_order_date,
    case when fr.principal > 0 then -fr.referral_fee / fr.principal end as commission_pct,
    -- só a tarifa de logística FBA por unidade; embrulho e estorno de frete ficam de fora
    case when oi.quantity > 0 then (-coalesce(fr.fba_fee, 0)) / oi.quantity end as fixed_fee
  from v_order_item_fees_real fr
  join amazon_order_items oi on oi.tenant_id = fr.tenant_id and oi.order_item_id = fr.order_item_id
  join amazon_orders o on o.tenant_id = oi.tenant_id and o.amazon_order_id = oi.amazon_order_id
  where fr.principal > 0
    and fr.total_fees < 0
    and oi.quantity > 0
    and (oi.quantity = 1 or abs(fr.principal - oi.item_price) < 1.00)
  order by fr.tenant_id, fr.seller_sku, o.purchase_date desc, fr.last_event_at desc
),
sample_counts as (
  select fr.tenant_id, fr.seller_sku, count(*) as samples
  from v_order_item_fees_real fr
  where fr.principal > 0 and fr.total_fees < 0
  group by 1, 2
)
select m.tenant_id, m.seller_sku,
       coalesce(lo.commission_pct, case when fe.price_used > 0 then fe.referral_fee / fe.price_used end, 0.135) as commission_pct,
       coalesce(lo.fixed_fee, fe.fba_fee, 0) as fixed_fee,
       case when lo.seller_sku is not null then 'real' when fe.seller_sku is not null then 'estimate' else 'default' end as source,
       coalesce(sc.samples, 0) as samples
from sku_map m
left join latest_orders lo on lo.tenant_id = m.tenant_id and lo.seller_sku = m.seller_sku
left join sample_counts sc on sc.tenant_id = m.tenant_id and sc.seller_sku = m.seller_sku
left join fee_estimates fe on fe.tenant_id = m.tenant_id and fe.seller_sku = m.seller_sku;

refresh materialized view public.mv_sku_pricing;
