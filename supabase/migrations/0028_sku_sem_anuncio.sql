-- ============================================================
-- 0028_sku_sem_anuncio.sql — SKUs que venderam mas não têm anúncio ativo
--
-- Achado em 13/09/2026, logo depois que a 0026 destravou as matviews e o P&L passou a enxergar o
-- ano inteiro: 743 vendas da Amazon entram na margem com custo ZERO — R$ 73,2 mil de receita
-- gerando R$ 46,6 mil de margem fantasma. Três causas diferentes:
--
--   1. (R$ 28,9 mil) SKUs que NÃO EXISTEM em sku_map: BUBA-TAPETEARCOIRIS, BUBA-BENTOBOX,
--      BUBA-TAPETEBABYDINO, BUBA-TAPETEMAR-VT, OU-GUARDABAMBU-VT, HIPBANDFL64-VIT.
--      O job `listings` só traz anúncio ATIVO; anúncio encerrado some do relatório, mas as vendas
--      ficam. Como o custo nasce de sku_map → product_id → lote, essas vendas nunca teriam custo,
--      e a tela de Configurações nem conseguia mostrá-las para vincular à mão.
--   2. 6 SKUs em sku_map com product_id nulo (ADIP-SUPER-FBA, DOHLER-BRANCA, DOHLER-ROSA-CLARO,
--      DOHLER-ROSA-ESCURO, …) — esses já eram vinculáveis pela tela; é decisão de cadastro.
--   3. 19 vendas com vínculo certo mas fila FIFO esgotada (vendeu antes da primeira nota, ou mais
--      do que comprou) — resíduo esperado, não é bug.
--
-- Esta migration resolve a (1) para o histórico. O worker passa a semear sozinho daqui em diante
-- (`seedSkuMap` em apps/worker/src/jobs/orders.ts), então isto roda uma vez só.
--
-- `status = 'sem_anuncio'` distingue esses SKUs dos que vieram do relatório de listagens. Eles
-- entram SEM product_id de propósito: o vínculo é decisão do dono, feito em Configurações — e a
-- sugestão automática por título (apps/web/lib/match.ts) agora alcança eles, o que antes não
-- acontecia porque não estavam na tabela.
-- ============================================================

insert into sku_map (tenant_id, seller_sku, asin, title, status, updated_at)
select distinct on (oi.tenant_id, oi.seller_sku)
       oi.tenant_id,
       oi.seller_sku,
       oi.asin,
       oi.title,
       'sem_anuncio',
       now()
  from amazon_order_items oi
 where oi.seller_sku is not null
 order by oi.tenant_id, oi.seller_sku, oi.synced_at desc   -- o título mais recente do SKU
on conflict (tenant_id, seller_sku) do nothing;            -- nunca toca em SKU já cadastrado

-- Conferência — o que ficou sem vínculo e quanto isso representa.
-- Esperado depois desta migration: os 6 novos + os 6 que já existiam com product_id nulo.
create or replace view v_sku_sem_vinculo
with (security_invoker = true) as
select m.tenant_id,
       m.seller_sku,
       m.status,
       m.asin,
       m.title,
       count(*)                     as vendas,
       sum(g.quantity)              as unidades,
       sum(g.net_revenue)           as receita,
       sum(g.gross_margin)          as margem_sem_custo
  from sku_map m
  join v_order_item_margin_cached g
    on g.tenant_id = m.tenant_id and g.seller_sku = m.seller_sku
 where m.product_id is null
 group by m.tenant_id, m.seller_sku, m.status, m.asin, m.title
 order by sum(g.net_revenue) desc;

grant select on v_sku_sem_vinculo to authenticated, service_role;
