-- ============================================================
-- 0060_amazon_remessas_completas.sql
-- Garante que a comissão e taxa FBA adotadas do último pedido
-- venham de um pedido com faturamento completo (sem distorção de
-- remessa parcial/dividida de pedidos com 2+ unidades).
--
-- Caso que revelou o problema: SKU 'CHUVA-906AZUL'
-- No pedido 702-3323166-5629042 (2 unidades a R$ 159,77 cada = R$ 319,54),
-- a Amazon lançou o evento de envio de apenas 1 das 2 unidades (Principal = R$ 159,77
-- e FBA = R$ 6,00), mas cobrou a comissão das duas unidades juntas (R$ 43,13).
-- Isso causou duas distorções graves:
-- 1) Comissão dobrou: R$ 43,13 / R$ 159,77 = 27,00% (em vez de 13,50%),
--    fazendo o Meu Preço a R$ 150 parecer ter margem negativa (-R$ 9,58).
-- 2) FBA dividiu por 2: R$ 6,00 / 2 un. = R$ 3,00 (em vez de R$ 6,00).
--
-- Solução:
-- Prioriza pedidos unitários (quantity = 1) ou pedidos onde todo o principal
-- já foi faturado (abs(fr.principal - oi.item_price) < 1.00).
-- Com isso, CHUVA-906AZUL adota o pedido completo anterior (13,50% e R$ 6,00),
-- e a margem no preço de R$ 150 fica correta (+R$ 7,66 / +5,1% positiva).
-- ============================================================

create or replace view v_sku_fee_profile
with (security_invoker = true) as
with latest_orders as (
  select distinct on (fr.tenant_id, fr.seller_sku)
    fr.tenant_id,
    fr.seller_sku,
    o.purchase_date as last_order_date,
    -- comissão real como % do principal no último pedido completo
    case when fr.principal > 0 then -fr.referral_fee / fr.principal end as commission_pct,
    -- taxa FBA/fixa real por unidade no último pedido completo
    case when oi.quantity > 0 then (-(fr.total_fees - coalesce(fr.referral_fee, 0))) / oi.quantity end as fixed_fee
  from v_order_item_fees_real fr
  join amazon_order_items oi on oi.tenant_id = fr.tenant_id and oi.order_item_id = fr.order_item_id
  join amazon_orders o on o.tenant_id = oi.tenant_id and o.amazon_order_id = oi.amazon_order_id
  where fr.principal > 0
    and fr.total_fees < 0
    and oi.quantity > 0
    -- Evita remessas parciais onde a comissão foi cobrada integral mas o frete/principal é de 1 unidade só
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
       coalesce(lo.fixed_fee, fe.fba_fee + fe.other_fees, 0) as fixed_fee,
       case when lo.seller_sku is not null then 'real' when fe.seller_sku is not null then 'estimate' else 'default' end as source,
       coalesce(sc.samples, 0) as samples
from sku_map m
left join latest_orders lo on lo.tenant_id = m.tenant_id and lo.seller_sku = m.seller_sku
left join sample_counts sc on sc.tenant_id = m.tenant_id and sc.seller_sku = m.seller_sku
left join fee_estimates fe on fe.tenant_id = m.tenant_id and fe.seller_sku = m.seller_sku;

-- Atualiza o cache da tela de Produtos
refresh materialized view public.mv_sku_pricing;
