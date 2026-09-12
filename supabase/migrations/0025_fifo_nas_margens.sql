-- ============================================================
-- 0025_fifo_nas_margens.sql — Troca o custo das margens para FIFO (aplicar DEPOIS de conferir a 0024)
--
-- A 0024 calcula o FIFO e deixa a comparação pronta (`v_cost_compare_monthly`,
-- `v_cost_compare_product`). Esta migration é a virada de chave: as margens dos DOIS canais passam
-- a usar o custo do lote que cada venda realmente consumiu, em vez do custo de reposição.
--
-- Divisão combinada com o dono (12/09/2026):
--   coluna "Custo" nas telas  → custo de REPOSIÇÃO (v_product_unit_cost, regra 0004) — decisão de preço
--   margem / P&L / histórico  → FIFO — resultado realizado, e que para de mudar sozinho
-- Por isso `v_sku_cost` e `v_ml_sku_cost` NÃO são tocadas: elas alimentam a coluna de custo unitário
-- e a tela de preços. Só o `acquisition_cost` das margens muda.
--
-- Para voltar atrás: reaplique 0013 (Amazon) e 0022+0021 (ML) — as duas views voltam ao custo médio.
-- ============================================================

-- ---------- Cache do custo por venda ----------
create materialized view if not exists mv_sale_cost as
select * from public.v_sale_cost;
create unique index if not exists mv_sale_cost_pk on mv_sale_cost (tenant_id, channel, sale_key);
create index if not exists mv_sale_cost_prod_idx on mv_sale_cost (tenant_id, product_id);
revoke all on mv_sale_cost from anon, authenticated;

create or replace view v_sale_cost_cached
with (security_barrier = true) as
select *
from public.mv_sale_cost
where tenant_id = current_tenant_id()
   or current_user not in ('anon', 'authenticated');
grant select on v_sale_cost_cached to authenticated, service_role;

-- ---------- Amazon: mesma view da 0013, só o custo muda ----------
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
  (oi.item_price + oi.shipping_price - oi.shipping_discount - oi.promotion_discount)   as net_revenue,
  coalesce(fr.total_fees, -(fe.total_fee * oi.quantity), 0)                 as amazon_fees,
  (fr.order_item_id is null)                                                as fees_estimated,
  coalesce(fr.refund_amount, 0)                                             as refund_amount,
  -- custo FIFO: o lote que esta venda consumiu (já descontadas as devoluções vendáveis, porque
  -- v_stock_outflow não as tira da fila)
  coalesce(sc.total_cost, 0)                                                as acquisition_cost,
  (sc.sale_key is null or sc.cost_missing)                                  as cost_missing,
  (oi.item_price + oi.shipping_price - oi.shipping_discount - oi.promotion_discount) * coalesce(s.tax_pct,0) as taxes,
  (oi.item_price + oi.shipping_price - oi.shipping_discount - oi.promotion_discount)
    + coalesce(fr.total_fees, -(fe.total_fee * oi.quantity), 0)
    + coalesce(fr.refund_amount, 0)
    - coalesce(sc.total_cost, 0)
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
left join v_sale_cost_cached sc
  on sc.tenant_id = oi.tenant_id and sc.channel = 'amazon' and sc.sale_key = oi.order_item_id
where o.status not in ('Canceled')
  and (oi.item_price > 0 or o.status not in ('Pending', 'Unshipped'));

-- ---------- Mercado Livre: mesma view da 0022/0021, só o custo muda ----------
create or replace view v_ml_order_item_margin
with (security_invoker = true) as
with item_base as (
  select
    oi.tenant_id,
    oi.order_item_id,
    oi.order_id,
    oi.item_id,
    oi.variation_id,
    oi.seller_sku,
    oi.title,
    oi.quantity,
    oi.unit_price,
    oi.sale_fee,
    o.date_created,
    o.status,
    o.shipping_cost_seller,
    o.shipping_cost_buyer,
    o.financing_surcharge,
    (o.date_created at time zone coalesce(s.timezone, 'America/Sao_Paulo'))::date as sale_date,
    coalesce(s.tax_pct, 0) as tax_pct,
    (oi.unit_price * oi.quantity) / nullif(
      sum(oi.unit_price * oi.quantity) over (partition by oi.tenant_id, oi.order_id), 0) as weight
  from ml_order_items oi
  join ml_orders o on o.tenant_id = oi.tenant_id and o.order_id = oi.order_id
  left join ml_settings s on s.tenant_id = oi.tenant_id
),
calc as (
  select
    b.*,
    case when b.status = 'cancelled' then 0
         else b.unit_price * b.quantity
              + (b.shipping_cost_buyer + b.financing_surcharge) * coalesce(b.weight, 1) end as net_revenue_c,
    case when b.status = 'cancelled' then 0
         else b.unit_price * b.quantity end                                                 as taxable_c
  from item_base b
)
select
  c.tenant_id,
  c.order_id,
  c.order_item_id,
  c.date_created,
  c.sale_date,
  c.status,
  c.item_id,
  c.variation_id,
  c.seller_sku,
  c.title,
  c.quantity,
  c.net_revenue_c as net_revenue,
  coalesce(
    ch.real_fees * coalesce(c.weight, 1),
    -(c.sale_fee * c.quantity)
      - (c.shipping_cost_seller + c.shipping_cost_buyer + c.financing_surcharge) * coalesce(c.weight, 1)
  )                                                                              as ml_fees,
  (ch.order_id is null)                                                          as fees_estimated,
  coalesce(sc.total_cost, 0)                                                     as acquisition_cost,
  (c.status <> 'cancelled' and (sc.sale_key is null or sc.cost_missing))         as cost_missing,
  c.taxable_c * c.tax_pct                                                        as taxes,
  c.net_revenue_c
    + coalesce(ch.real_fees * coalesce(c.weight, 1),
               -(c.sale_fee * c.quantity)
                 - (c.shipping_cost_seller + c.shipping_cost_buyer + c.financing_surcharge) * coalesce(c.weight, 1))
    - coalesce(sc.total_cost, 0)
    - c.taxable_c * c.tax_pct                                                    as gross_margin
from calc c
left join v_ml_order_charges ch on ch.tenant_id = c.tenant_id and ch.order_id = c.order_id
left join v_sale_cost_cached sc
  on sc.tenant_id = c.tenant_id and sc.channel = 'ml' and sc.sale_key = c.order_item_id;

-- ---------- Refresh: o custo por venda tem que vir ANTES das margens ----------
create or replace function refresh_dashboard()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  refresh materialized view concurrently public.mv_product_unit_cost;
  begin
    refresh materialized view concurrently public.mv_sale_cost;
  exception when feature_not_supported or object_not_in_prerequisite_state then
    refresh materialized view public.mv_sale_cost;
  end;
  refresh materialized view concurrently public.mv_order_item_margin;
  refresh materialized view concurrently public.mv_ads_spend_daily;
end;
$$;

create or replace function refresh_ml_dashboard()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  begin
    refresh materialized view concurrently public.mv_sale_cost;
  exception when feature_not_supported or object_not_in_prerequisite_state then
    refresh materialized view public.mv_sale_cost;
  end;
  begin
    refresh materialized view concurrently public.mv_ml_order_item_margin;
  exception when feature_not_supported or object_not_in_prerequisite_state then
    refresh materialized view public.mv_ml_order_item_margin;
  end;
end $$;

grant execute on function refresh_ml_dashboard() to service_role;

-- Primeira carga na ordem certa
refresh materialized view public.mv_sale_cost;
select refresh_dashboard();
select refresh_ml_dashboard();
