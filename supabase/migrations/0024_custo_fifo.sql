-- ============================================================
-- 0024_custo_fifo.sql — Custo histórico por FIFO (calcula e compara; NÃO troca as telas)
--
-- Hoje existe UM custo por produto — "média das últimas N compradas, N = estoque atual" (0004) —
-- aplicado a todas as vendas, inclusive as de meses atrás, e que muda quando entra nota nova.
-- Serve para decidir preço (custo de reposição); é ruim para dizer quanto se ganhou em janeiro.
--
-- O FIFO resolve isso: cada venda consome as unidades do lote mais antigo ainda disponível e
-- congela aquele custo. Duas regras que vieram da conversa com o dono:
--
--   1. A FILA É UMA SÓ POR PRODUTO (EAN). Amazon e Mercado Livre consomem dela em ordem
--      cronológica — é o mesmo estoque físico, comprado na mesma nota. Os dashboards continuam
--      separados; a fila não tem como ser.
--   2. Kits consomem `units_per_sku` unidades por venda (fardo de 8 tira 8 da fila).
--
-- Casos tratados:
--   - devolução vendável na Amazon (0013) já não consome estoque;
--   - venda anterior a qualquer nota → `uncovered_units`, custo cai para o de reposição e a linha
--     fica marcada (é o que sobra dos produtos sem histórico completo de compras);
--   - lote comprado DEPOIS da venda → `backdated = true`: o FIFO posicional casou com um lote
--     futuro, sinal de que faltava nota naquele momento.
--
-- Este arquivo é só leitura: cria views novas e uma comparação. Nada existente é redefinido.
-- A troca do que aparece nas telas está na 0025, para ser aplicada depois de conferir.
-- ============================================================

-- ---------- Saídas de estoque dos dois canais, na mesma linha do tempo ----------
create or replace view v_stock_outflow
with (security_invoker = true) as
select
  'amazon'::text                                    as channel,
  oi.tenant_id,
  m.product_id,
  o.purchase_date                                   as sold_at,
  oi.order_item_id                                  as sale_key,
  -- unidades que realmente saíram do estoque (devolução vendável volta para a prateleira)
  greatest(oi.quantity - coalesce(rt.sellable_qty, 0), 0) * coalesce(m.units_per_sku, 1) as units
from amazon_order_items oi
join amazon_orders o
  on o.tenant_id = oi.tenant_id and o.amazon_order_id = oi.amazon_order_id
join sku_map m
  on m.tenant_id = oi.tenant_id and m.seller_sku = oi.seller_sku
left join v_order_sku_returns rt
  on rt.tenant_id = oi.tenant_id and rt.amazon_order_id = oi.amazon_order_id and rt.seller_sku = oi.seller_sku
where m.product_id is not null
  and o.status not in ('Canceled')
  and (oi.item_price > 0 or o.status not in ('Pending', 'Unshipped'))

union all

select
  'ml'::text,
  oi.tenant_id,
  k.product_id,
  o.date_created,
  oi.order_item_id,
  oi.quantity * coalesce(k.units_per_sku, 1)
from ml_order_items oi
join ml_orders o
  on o.tenant_id = oi.tenant_id and o.order_id = oi.order_id
join lateral (
  -- mesma cascata da 0021: variação exata > anúncio sem variação > qualquer variação do anúncio
  select mi.product_id, mi.units_per_sku
  from ml_items mi
  where mi.tenant_id = oi.tenant_id and mi.item_id = oi.item_id and mi.product_id is not null
  order by (mi.variation_id = oi.variation_id) desc, (mi.variation_id = '') desc, mi.variation_id
  limit 1
) k on true
where o.status <> 'cancelled';

-- ---------- Fila FIFO: casa cada venda com os lotes por posição acumulada ----------
create or replace view v_sale_cost_fifo
with (security_invoker = true) as
with saidas as (
  select
    o.*,
    sum(o.units) over (partition by o.tenant_id, o.product_id
                       order by o.sold_at, o.sale_key
                       rows between unbounded preceding and current row) as cum_end
  from v_stock_outflow o
  where o.units > 0
),
s as (select saidas.*, cum_end - units as cum_start from saidas),
lotes as (
  select
    l.tenant_id, l.product_id, l.quantity, l.unit_cost, l.purchased_at,
    sum(l.quantity) over (partition by l.tenant_id, l.product_id
                          order by l.purchased_at, l.itens_nfe_id
                          rows between unbounded preceding and current row) as lot_end
  from v_purchase_lots l
),
lo as (select lotes.*, lot_end - quantity as lot_start from lotes),
casado as (
  select
    s.tenant_id, s.channel, s.sale_key, s.product_id, s.units, s.sold_at,
    lo.unit_cost, lo.purchased_at,
    least(s.cum_end, lo.lot_end) - greatest(s.cum_start, lo.lot_start) as qty
  from s
  join lo
    on lo.tenant_id = s.tenant_id
   and lo.product_id = s.product_id
   and lo.lot_start < s.cum_end
   and lo.lot_end   > s.cum_start
)
select
  tenant_id,
  channel,
  sale_key,
  product_id,
  max(units)                                        as units,
  sum(qty)                                          as covered_units,
  sum(qty * unit_cost)                              as covered_cost,
  sum(qty * unit_cost) / nullif(sum(qty), 0)        as fifo_unit_cost,
  -- lote comprado depois da venda: o casamento posicional pegou estoque que ainda não existia
  bool_or(purchased_at > (sold_at at time zone 'America/Sao_Paulo')::date) as backdated,
  min(purchased_at)                                 as first_lot_at,
  max(purchased_at)                                 as last_lot_at
from casado
group by 1, 2, 3, 4;

-- ---------- Custo final por venda (com o que a fila não cobriu) ----------
-- Unidade não coberta (venda anterior a qualquer nota) cai para o custo de reposição e fica marcada.
create or replace view v_sale_cost
with (security_invoker = true) as
select
  o.tenant_id,
  o.channel,
  o.sale_key,
  o.product_id,
  o.sold_at,
  o.units,
  coalesce(f.covered_units, 0)                                        as covered_units,
  o.units - coalesce(f.covered_units, 0)                              as uncovered_units,
  coalesce(f.covered_cost, 0)
    + (o.units - coalesce(f.covered_units, 0)) * coalesce(c.avg_unit_cost, 0) as total_cost,
  case when o.units > 0 then
    (coalesce(f.covered_cost, 0)
      + (o.units - coalesce(f.covered_units, 0)) * coalesce(c.avg_unit_cost, 0)) / o.units end as unit_cost,
  (o.units > coalesce(f.covered_units, 0))                            as has_uncovered,
  coalesce(f.backdated, false)                                        as backdated,
  (c.avg_unit_cost is null and coalesce(f.covered_units, 0) = 0)      as cost_missing,
  c.avg_unit_cost                                                     as replacement_unit_cost
from v_stock_outflow o
left join v_sale_cost_fifo f
  on f.tenant_id = o.tenant_id and f.channel = o.channel and f.sale_key = o.sale_key
left join v_product_unit_cost_cached c
  on c.tenant_id = o.tenant_id and c.product_id = o.product_id
where o.units > 0;

-- ---------- Comparação: FIFO x regra atual ----------
create or replace view v_cost_compare_monthly
with (security_invoker = true) as
select
  sc.tenant_id,
  sc.channel,
  to_char((sc.sold_at at time zone 'America/Sao_Paulo')::date, 'YYYY-MM') as mes,
  count(*)                                              as vendas,
  sum(sc.units)                                         as unidades,
  sum(sc.total_cost)                                    as custo_fifo,
  sum(sc.units * coalesce(sc.replacement_unit_cost, 0)) as custo_atual,
  sum(sc.units * coalesce(sc.replacement_unit_cost, 0))
    - sum(sc.total_cost)                                as diferenca,
  sum(sc.uncovered_units)                               as unidades_sem_lastro,
  count(*) filter (where sc.backdated)                  as vendas_com_lote_futuro
from v_sale_cost sc
group by 1, 2, 3;

create or replace view v_cost_compare_product
with (security_invoker = true) as
select
  sc.tenant_id,
  sc.product_id,
  p.name                                                as produto,
  sum(sc.units)                                         as unidades,
  sum(sc.total_cost)                                    as custo_fifo,
  sum(sc.units * coalesce(sc.replacement_unit_cost, 0)) as custo_atual,
  sum(sc.units * coalesce(sc.replacement_unit_cost, 0))
    - sum(sc.total_cost)                                as diferenca,
  max(sc.replacement_unit_cost)                         as custo_reposicao,
  sum(sc.total_cost) / nullif(sum(sc.units), 0)         as custo_fifo_medio,
  sum(sc.uncovered_units)                               as unidades_sem_lastro
from v_sale_cost sc
left join v_products p on p.tenant_id = sc.tenant_id and p.product_id = sc.product_id
group by 1, 2, 3;

-- ---------- Saúde do vínculo anúncio → produto ----------
-- O cruzamento que achou os dois vínculos trocados em 12/09/2026 (barra de apoio e estetoscópio).
-- Vira consulta fixa para rodar sempre, em vez de investigação manual.
create or replace view v_product_link_health
with (security_invoker = true) as
with vendido as (
  select tenant_id, product_id, sum(units) as vendidas
  from v_stock_outflow group by 1, 2
),
comprado as (
  select tenant_id, product_id, sum(quantity) as compradas
  from v_purchase_lots group by 1, 2
)
select
  coalesce(v.tenant_id, c.tenant_id)          as tenant_id,
  coalesce(v.product_id, c.product_id)        as product_id,
  p.name                                      as produto,
  coalesce(v.vendidas, 0)                     as vendidas,
  coalesce(c.compradas, 0)                    as compradas,
  greatest(coalesce(v.vendidas, 0) - coalesce(c.compradas, 0), 0) as sem_lastro,
  case
    when coalesce(v.vendidas, 0) > coalesce(c.compradas, 0) then 'vende_mais_que_compra'
    when coalesce(v.vendidas, 0) = 0 and coalesce(c.compradas, 0) > 0 then 'comprado_sem_venda'
    else 'ok'
  end                                         as situacao,
  (coalesce(c.compradas, 0) - coalesce(v.vendidas, 0))
    * coalesce(uc.avg_unit_cost, 0)           as capital_parado
from vendido v
full join comprado c on c.tenant_id = v.tenant_id and c.product_id = v.product_id
left join v_products p
  on p.tenant_id = coalesce(v.tenant_id, c.tenant_id) and p.product_id = coalesce(v.product_id, c.product_id)
left join v_product_unit_cost_cached uc
  on uc.tenant_id = coalesce(v.tenant_id, c.tenant_id) and uc.product_id = coalesce(v.product_id, c.product_id);
