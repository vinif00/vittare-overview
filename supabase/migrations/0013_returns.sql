-- ============================================================
-- 0013_returns.sql — Devoluções FBA: devolve o custo quando o item volta vendável
--
-- Fonte: relatório GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA (job "returns", diário).
-- detailed-disposition: SELLABLE | DEFECTIVE | CUSTOMER_DAMAGED | CARRIER_DAMAGED | DAMAGED.
--
-- Regra na margem (v_order_item_margin): custo de aquisição = custo × (quantidade − unidades devolvidas VENDÁVEIS).
-- Item que volta vendável entra de novo no estoque FBA, então o custo não foi perdido. Devolução danificada/defeituosa
-- continua com o custo cheio. O reembolso ao cliente (Finances) continua descontado como antes.
-- ============================================================

create table if not exists fba_returns (
  tenant_id            uuid not null references tenants(id),
  return_id            text not null,               -- sha1(order, sku, lpn, return_date)
  return_date          timestamptz not null,
  amazon_order_id      text not null,
  seller_sku           text,
  asin                 text,
  fnsku                text,
  quantity             int not null default 1,
  disposition          text,                        -- SELLABLE | DEFECTIVE | CUSTOMER_DAMAGED | CARRIER_DAMAGED | DAMAGED
  reason               text,
  fulfillment_center   text,
  license_plate        text,
  customer_comments    text,
  raw                  jsonb,
  synced_at            timestamptz not null default now(),
  primary key (tenant_id, return_id)
);
create index if not exists fba_returns_order_idx on fba_returns (tenant_id, amazon_order_id, seller_sku);
create index if not exists fba_returns_date_idx  on fba_returns (tenant_id, return_date desc);

alter table fba_returns enable row level security;
drop policy if exists fba_returns_tenant_select on fba_returns;
create policy fba_returns_tenant_select on fba_returns for select using (tenant_id = current_tenant_id());

-- Unidades devolvidas vendáveis por (pedido, SKU)
create or replace view v_order_sku_returns
with (security_invoker = true) as
select tenant_id, amazon_order_id, seller_sku,
       sum(quantity) filter (where disposition = 'SELLABLE')  as sellable_qty,
       sum(quantity) filter (where disposition <> 'SELLABLE') as unsellable_qty,
       sum(quantity)                                          as returned_qty,
       max(return_date)                                       as last_return_at
from fba_returns
group by 1, 2, 3;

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
  -- custo de aquisição: só das unidades que não voltaram vendáveis ao estoque
  coalesce(sc.avg_unit_cost, 0) * greatest(oi.quantity - coalesce(rt.sellable_qty, 0), 0) as acquisition_cost,
  (sc.avg_unit_cost is null)                                                as cost_missing,
  -- imposto configurável sobre receita líquida
  (oi.item_price + oi.shipping_price - oi.shipping_discount - oi.promotion_discount) * coalesce(s.tax_pct,0) as taxes,
  -- margem bruta
  (oi.item_price + oi.shipping_price - oi.shipping_discount - oi.promotion_discount)
    + coalesce(fr.total_fees, -(fe.total_fee * oi.quantity), 0)
    + coalesce(fr.refund_amount, 0)
    - coalesce(sc.avg_unit_cost, 0) * greatest(oi.quantity - coalesce(rt.sellable_qty, 0), 0)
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
left join v_order_sku_returns rt
  on rt.tenant_id = oi.tenant_id and rt.amazon_order_id = oi.amazon_order_id and rt.seller_sku = oi.seller_sku
where o.status not in ('Canceled')
  and (oi.item_price > 0 or o.status not in ('Pending', 'Unshipped'));

select refresh_dashboard();
