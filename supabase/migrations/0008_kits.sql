-- ============================================================
-- 0008_kits.sql — SKUs que são kits/fardos de um produto interno
--
-- Ex.: SKU "HIGIFRAL-FARDO 8" = 8 × "HIGIFRAL PROTETOR DE COLCHAO G C/05" (EAN 7898039564906).
-- sku_map.units_per_sku = quantas unidades do produto interno compõem 1 unidade vendida do SKU.
--   custo do SKU        = custo unitário do produto × units_per_sku          (v_sku_cost)
--   estoque do produto  = Σ estoque de cada SKU × units_per_sku              (v_product_stock → N do custo)
-- Cobertura em dias (v_stock_coverage) continua por SKU, em unidades do SKU — não muda.
-- ============================================================

alter table sku_map add column if not exists units_per_sku numeric not null default 1
  check (units_per_sku > 0);

-- Custo por SKU (mesmas colunas da 0006) × fator do kit
create or replace view v_sku_cost
with (security_invoker = true) as
select m.tenant_id, m.seller_sku, m.asin, m.ean, m.product_id,
       c.avg_unit_cost * m.units_per_sku as avg_unit_cost
from sku_map m
left join v_product_unit_cost_cached c on c.tenant_id = m.tenant_id and c.product_id = m.product_id;

-- Estoque em unidades do produto interno (kits contam × fator)
create or replace view v_product_stock
with (security_invoker = true) as
select m.tenant_id, m.product_id,
       -- ::bigint mantém o tipo da coluna original (create or replace view não aceita mudar o tipo)
       round(sum((i.fulfillable_qty + i.inbound_qty + i.reserved_qty) * m.units_per_sku))::bigint as stock_qty,
       max(i.snapshot_at)                                                          as snapshot_at
from v_inventory_latest i
join sku_map m on m.tenant_id = i.tenant_id and m.seller_sku = i.seller_sku
where m.product_id is not null
group by 1, 2;

-- Dado deste tenant: o fardo de 8 aponta para o Higifral C/05
update sku_map
   set product_id = '7898039564906', units_per_sku = 8, updated_at = now()
 where seller_sku = 'HIGIFRAL-FARDO 8';

select refresh_dashboard();
