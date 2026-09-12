-- ============================================================
-- 0009_pending_orders.sql — Pedidos ainda sem preço não entram na margem
--
-- Pedidos "Pending"/"Unshipped" chegam da Orders API com item_price = 0 até a Amazon confirmar o pagamento.
-- A v_order_item_margin (0002) contava esses itens com receita 0 mas com custo e taxa estimada → cada um
-- puxava a margem do SKU/dia em −(custo + taxa). Ex.: BIC0948-VIT com 36 itens assim = −R$ 3.900 em 30 dias.
-- Regra: item só entra na margem quando tem preço; o incremental de pedidos refaz o item quando o status muda.
-- Mesmas colunas; só o WHERE muda.
-- ============================================================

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
  -- receita líquida do que o comprador pagou (sem imposto destacado)
  (oi.item_price + oi.shipping_price - oi.promotion_discount)              as net_revenue,
  -- taxas: real se existir evento financeiro, senão estimada
  coalesce(fr.total_fees, -(fe.total_fee * oi.quantity), 0)                 as amazon_fees,
  (fr.order_item_id is null)                                                as fees_estimated,
  coalesce(fr.refund_amount, 0)                                             as refund_amount,
  -- custo de aquisição
  coalesce(sc.avg_unit_cost, 0) * oi.quantity                               as acquisition_cost,
  (sc.avg_unit_cost is null)                                                as cost_missing,
  -- imposto configurável sobre receita líquida
  (oi.item_price + oi.shipping_price - oi.promotion_discount) * coalesce(s.tax_pct,0) as taxes,
  -- margem bruta
  (oi.item_price + oi.shipping_price - oi.promotion_discount)
    + coalesce(fr.total_fees, -(fe.total_fee * oi.quantity), 0)
    + coalesce(fr.refund_amount, 0)
    - coalesce(sc.avg_unit_cost, 0) * oi.quantity
    - (oi.item_price + oi.shipping_price - oi.promotion_discount) * coalesce(s.tax_pct,0)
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
where o.status not in ('Canceled')
  and (oi.item_price > 0 or o.status not in ('Pending', 'Unshipped'));

select refresh_dashboard();
