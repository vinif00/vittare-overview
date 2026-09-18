-- ============================================================
-- 0058_amazon_comissao_13_5.sql
-- Inclui 'AmazonForAllFee' (1,5% do programa Amazon Para Todos)
-- no cálculo de referral_fee / comissão percentual da Amazon.
--
-- Contexto:
-- A Amazon debita a comissão em duas linhas separadas em financial_events:
-- 1) 'Commission' = 12.0%
-- 2) 'AmazonForAllFee' = 1.5%
-- Total comissão real = 13.5%.
--
-- Anteriormente, v_order_item_fees_real filtrava apenas ('Commission', 'ReferralFee').
-- Com isso, o 1.5% caía na sobra e era somado em 'fixed_fee' (taxa FBA fixa), inflando
-- o FBA de ~R$ 6,00 para ~R$ 10,20 e exibindo a comissão como 12.0% em vez de 13.5%.
-- ============================================================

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
       max(posted_date)                                                                  as last_event_at
from financial_events
where amazon_order_id is not null
  and event_group in ('Shipment','Refund')
group by 1, 2, 3, 4;

-- Atualizar v_sku_fee_profile para refletir o comentário e garantir consistência
create or replace view v_sku_fee_profile
with (security_invoker = true) as
with real_fees as (
  select fr.tenant_id, fr.seller_sku,
         -- comissão como % do principal (Commission + AmazonForAllFee ÷ Principal = 13.5%)
         avg(case when fr.principal > 0 then -fr.referral_fee / fr.principal end)                  as commission_pct,
         -- resto das taxas (FBA puro de ~R$ 6,00, taxa de serviço, chargebacks) por unidade
         avg((-(fr.total_fees - coalesce(fr.referral_fee, 0))) / nullif(oi.quantity, 0))            as fixed_fee,
         count(*)                                                                                   as samples
  from v_order_item_fees_real fr
  join amazon_order_items oi on oi.tenant_id = fr.tenant_id and oi.order_item_id = fr.order_item_id
  join amazon_orders o on o.tenant_id = oi.tenant_id and o.amazon_order_id = oi.amazon_order_id
  where fr.principal > 0 and fr.total_fees < 0
    and o.purchase_date >= now() - interval '90 days'
  group by 1, 2
)
select m.tenant_id, m.seller_sku,
       coalesce(r.commission_pct, case when fe.price_used > 0 then fe.referral_fee / fe.price_used end, 0.135) as commission_pct,
       coalesce(r.fixed_fee, fe.fba_fee + fe.other_fees, 0)                                                 as fixed_fee,
       case when r.seller_sku is not null then 'real' when fe.seller_sku is not null then 'estimate' else 'default' end as source,
       coalesce(r.samples, 0) as samples
from sku_map m
left join real_fees r on r.tenant_id = m.tenant_id and r.seller_sku = m.seller_sku
left join fee_estimates fe on fe.tenant_id = m.tenant_id and fe.seller_sku = m.seller_sku;

-- Atualiza a materialized view de pricing com as novas comissões e taxas FBA
refresh materialized view public.mv_sku_pricing;
