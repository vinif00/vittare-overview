-- ============================================================
-- 0059_amazon_ultimo_frete_comissao.sql
-- Adota a comissão (%) e a taxa FBA/fixa (R$/un) do ÚLTIMO pedido
-- com evento financeiro real, em vez da média histórica de 90 dias.
--
-- Motivo:
-- Se a Amazon alterar a tarifa de FBA (ex: de R$ 0 para R$ 6,00 em BIC0948-VIT)
-- ou a alíquota de comissão por categoria, a média histórica de 90 dias
-- dilui a mudança e mantém custos defasados no Meu Preço, Breakeven
-- e Simulador de Recompra.
--
-- Mesma lógica aplicada com sucesso ao Mercado Livre na 0057.
-- ============================================================

create or replace view v_sku_fee_profile
with (security_invoker = true) as
with latest_orders as (
  select distinct on (fr.tenant_id, fr.seller_sku)
    fr.tenant_id,
    fr.seller_sku,
    o.purchase_date as last_order_date,
    -- comissão real como % do principal no último pedido (Commission + AmazonForAllFee ÷ Principal)
    case when fr.principal > 0 then -fr.referral_fee / fr.principal end as commission_pct,
    -- taxa FBA/fixa real por unidade no último pedido
    case when oi.quantity > 0 then (-(fr.total_fees - coalesce(fr.referral_fee, 0))) / oi.quantity end as fixed_fee
  from v_order_item_fees_real fr
  join amazon_order_items oi on oi.tenant_id = fr.tenant_id and oi.order_item_id = fr.order_item_id
  join amazon_orders o on o.tenant_id = oi.tenant_id and o.amazon_order_id = oi.amazon_order_id
  where fr.principal > 0
    and fr.total_fees < 0
    and oi.quantity > 0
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
       coalesce(lo.fixed_fee, fe.fba_fee + fe.other_fees, 0) as fixed_fee,
       case when lo.seller_sku is not null then 'real' when fe.seller_sku is not null then 'estimate' else 'default' end as source,
       coalesce(sc.samples, 0) as samples
from sku_map m
left join latest_orders lo on lo.tenant_id = m.tenant_id and lo.seller_sku = m.seller_sku
left join sample_counts sc on sc.tenant_id = m.tenant_id and sc.seller_sku = m.seller_sku
left join fee_estimates fe on fe.tenant_id = m.tenant_id and fe.seller_sku = m.seller_sku;

-- Atualiza o cache da tela de Produtos com os novos valores baseados no último pedido
refresh materialized view public.mv_sku_pricing;
