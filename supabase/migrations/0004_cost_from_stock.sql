-- ============================================================
-- 0004_cost_from_stock.sql — Custo unitário = média das últimas N unidades compradas,
-- onde N = quantidade em estoque na Amazon (disponível + reservado + a caminho).
--
-- Exemplo: 200 un. em estoque; compras (mais recente primeiro): 120 @ 10,00 | 150 @ 9,00 | 300 @ 8,00
--   → usa 120 @ 10,00 + 80 @ 9,00 (80 dos 150) → custo = (1200 + 720) / 200 = 9,60
--
-- settings.cost_method:
--   'stock'    (padrão) → lógica acima; se estoque = 0 ou desconhecido, cai para 'last'
--   'avg'               → média ponderada de todas as compras
--   'last'              → custo do último lote comprado
-- ============================================================

alter table settings alter column cost_method set default 'stock';
update settings set cost_method = 'stock' where cost_method = 'avg';

-- Estoque total por produto (EAN), somando todos os SKUs que apontam para ele
create or replace view v_product_stock
with (security_invoker = true) as
select m.tenant_id, m.product_id,
       sum(i.fulfillable_qty + i.inbound_qty + i.reserved_qty) as stock_qty,
       max(i.snapshot_at)                                      as snapshot_at
from v_inventory_latest i
join sku_map m on m.tenant_id = i.tenant_id and m.seller_sku = i.seller_sku
where m.product_id is not null
group by 1, 2;

-- Mantém as 5 primeiras colunas da versão anterior (create or replace exige) e adiciona as novas.
create or replace view v_product_unit_cost
with (security_invoker = true) as
with lots as (
  select tenant_id, product_id, quantity, unit_cost, purchased_at, itens_nfe_id,
         sum(quantity) over (partition by tenant_id, product_id
                             order by purchased_at desc, itens_nfe_id desc
                             rows between unbounded preceding and current row) as cum_qty,
         sum(quantity) over (partition by tenant_id, product_id)                as total_qty
  from v_purchase_items
),
tgt as (
  -- N = min(estoque, total comprado); null quando não há estoque conhecido
  select distinct l.tenant_id, l.product_id, l.total_qty,
         case when coalesce(s.stock_qty, 0) > 0 then least(s.stock_qty, l.total_qty) end as n
  from lots l
  left join v_product_stock s on s.tenant_id = l.tenant_id and s.product_id = l.product_id
),
covered as (
  -- quanto de cada lote (do mais recente para trás) entra nas N unidades
  select l.tenant_id, l.product_id, l.unit_cost,
         least(l.quantity, t.n - (l.cum_qty - l.quantity)) as qty_used
  from lots l
  join tgt t on t.tenant_id = l.tenant_id and t.product_id = l.product_id
  where t.n is not null
    and l.cum_qty - l.quantity < t.n
),
stock_based as (
  select tenant_id, product_id,
         sum(qty_used * unit_cost) / nullif(sum(qty_used), 0) as cost
  from covered group by 1, 2
),
last_lot as (
  select distinct on (tenant_id, product_id)
         tenant_id, product_id, unit_cost as last_cost, purchased_at as last_purchase_at
  from lots
  order by tenant_id, product_id, purchased_at desc, itens_nfe_id desc
),
all_avg as (
  select tenant_id, product_id,
         sum(quantity * unit_cost) / nullif(sum(quantity), 0) as avg_all,
         sum(quantity)                                        as total_purchased_qty
  from v_purchase_items group by 1, 2
)
select
  a.tenant_id,
  a.product_id,
  -- coluna 3: custo escolhido conforme settings.cost_method
  case coalesce(st.cost_method, 'stock')
    when 'avg'  then a.avg_all
    when 'last' then ll.last_cost
    else coalesce(sb.cost, ll.last_cost)
  end                                                        as avg_unit_cost,
  a.total_purchased_qty,
  ll.last_purchase_at,
  -- novas colunas
  case coalesce(st.cost_method, 'stock')
    when 'avg'  then 'avg'
    when 'last' then 'last'
    else case when sb.cost is not null then 'stock' else 'last' end
  end                                                        as cost_basis,
  t.n                                                        as stock_qty_used,
  sb.cost                                                    as unit_cost_stock,
  a.avg_all                                                  as unit_cost_avg,
  ll.last_cost                                               as unit_cost_last
from all_avg a
left join stock_based sb on sb.tenant_id = a.tenant_id and sb.product_id = a.product_id
left join last_lot   ll on ll.tenant_id = a.tenant_id and ll.product_id = a.product_id
left join tgt        t  on t.tenant_id  = a.tenant_id and t.product_id  = a.product_id
left join settings   st on st.tenant_id = a.tenant_id;

-- Lotes de compra por produto (para a tela de detalhe): mostra quais entraram no cálculo
create or replace view v_purchase_lots
with (security_invoker = true) as
with lots as (
  select p.tenant_id, p.product_id, p.quantity, p.unit_cost, p.purchased_at, p.supplier, p.invoice_number, p.itens_nfe_id,
         sum(p.quantity) over (partition by p.tenant_id, p.product_id
                               order by p.purchased_at desc, p.itens_nfe_id desc
                               rows between unbounded preceding and current row) as cum_qty
  from v_purchase_items p
)
select l.*,
       c.stock_qty_used,
       case when c.stock_qty_used is null then 0
            else greatest(0, least(l.quantity, c.stock_qty_used - (l.cum_qty - l.quantity))) end as qty_in_stock_cost
from lots l
left join v_product_unit_cost c on c.tenant_id = l.tenant_id and c.product_id = l.product_id;
