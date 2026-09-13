/**
 * Pedidos.
 * - Primeiro run: backfill via Orders API paginada desde BACKFILL_DAYS atrás
 *   (o relatório GET_FLAT_FILE_ALL_ORDERS_DATA_BY_LAST_UPDATE_GENERAL é uma alternativa
 *   mais rápida para históricos grandes — ver ordersBackfillReport()).
 * - Incremental: getOrders?LastUpdatedAfter=<cursor − 10min>, depois getOrderItems
 *   para cada pedido novo/alterado.
 *
 * Docs: https://developer-docs.amazon.com/sp-api/docs/orders-api-v0-reference
 */
import { spRequest, marketplaceId } from "../spapi/client.js";
import { db } from "../lib/supabase.js";
import { env } from "../lib/env.js";
import { runJob, saveRaw } from "../lib/syncRun.js";
import { isoDaysAgo, num, chunk } from "../lib/util.js";
import { log } from "../lib/logger.js";

interface Money { CurrencyCode: string; Amount: string }
interface Order {
  AmazonOrderId: string;
  PurchaseDate: string;
  LastUpdateDate: string;
  OrderStatus: string;
  FulfillmentChannel?: string;
  SalesChannel?: string;
  OrderTotal?: Money;
  ShippingAddress?: { StateOrRegion?: string; City?: string };
}
interface OrderItem {
  OrderItemId: string;
  SellerSKU?: string;
  ASIN?: string;
  Title?: string;
  QuantityOrdered: number;
  QuantityShipped?: number;
  ItemPrice?: Money;
  ItemTax?: Money;
  ShippingPrice?: Money;
  ShippingTax?: Money;
  ShippingDiscount?: Money;
  PromotionDiscount?: Money;
}
interface GetOrdersResponse { payload: { Orders: Order[]; NextToken?: string } }
interface GetOrderItemsResponse { payload: { OrderItems: OrderItem[]; NextToken?: string; AmazonOrderId: string } }

export async function syncOrders() {
  return runJob("orders", async ({ cursor, setCursor, addRows }) => {
    const tenantId = env().TENANT_ID;
    const since = cursor?.lastUpdatedAfter
      ? new Date(new Date(cursor.lastUpdatedAfter as string).getTime() - 10 * 60_000).toISOString()
      : isoDaysAgo(env().BACKFILL_DAYS);
    // A Amazon exige LastUpdatedBefore/CreatedBefore ao menos 2 min no passado
    const before = new Date(Date.now() - 3 * 60_000).toISOString();

    let nextToken: string | undefined;
    let maxUpdated = since;
    const touched: string[] = [];

    do {
      const res = await spRequest<GetOrdersResponse>({
        op: "getOrders",
        path: "/orders/v0/orders",
        query: nextToken
          ? { NextToken: nextToken }
          : { MarketplaceIds: marketplaceId(), LastUpdatedAfter: since, LastUpdatedBefore: before, MaxResultsPerPage: 100 },
      });
      const orders = res.payload.Orders ?? [];
      nextToken = res.payload.NextToken;

      if (orders.length) {
        const rows = orders.map((o) => ({
          tenant_id: tenantId,
          amazon_order_id: o.AmazonOrderId,
          purchase_date: o.PurchaseDate,
          last_updated: o.LastUpdateDate,
          status: o.OrderStatus,
          fulfillment_channel: o.FulfillmentChannel ?? null,
          sales_channel: o.SalesChannel ?? null,
          buyer_state: o.ShippingAddress?.StateOrRegion ?? null,
          buyer_city: o.ShippingAddress?.City ?? null,
          total_amount: o.OrderTotal ? num(o.OrderTotal.Amount) : null,
          currency: o.OrderTotal?.CurrencyCode ?? null,
          items_synced: false,
          raw: o,
          synced_at: new Date().toISOString(),
        }));
        const { error } = await db().from("amazon_orders").upsert(rows, { onConflict: "tenant_id,amazon_order_id" });
        if (error) throw new Error(`upsert amazon_orders: ${error.message}`);
        addRows(rows.length);
        for (const o of orders) {
          touched.push(o.AmazonOrderId);
          if (o.LastUpdateDate > maxUpdated) maxUpdated = o.LastUpdateDate;
        }
      }
      log.info({ page: orders.length, nextToken: !!nextToken }, "orders page");
    } while (nextToken);

    // Cursor já avança aqui: os pedidos estão gravados. Se a busca de itens falhar no meio,
    // a próxima execução não refaz o backfill — só retoma os pedidos com items_synced=false.
    setCursor({ lastUpdatedAfter: maxUpdated });

    // Pedidos de execuções anteriores que ficaram sem itens (ex.: job interrompido)
    const { data: pending } = await db().from("amazon_orders").select("amazon_order_id")
      .eq("tenant_id", tenantId).eq("items_synced", false).limit(5000);
    const seen = new Set(touched);
    for (const p of pending ?? []) if (!seen.has(p.amazon_order_id)) { touched.push(p.amazon_order_id); seen.add(p.amazon_order_id); }

    // Itens dos pedidos tocados (pedidos Pending não têm preço; serão refeitos ao mudar de status)
    let done = 0;
    for (const orderId of touched) {
      await syncOrderItems(orderId);
      addRows(1);
      if (++done % 100 === 0) log.info({ done, total: touched.length }, "order items progress");
    }

    return { orders: touched.length };
  });
}

export async function syncOrderItems(amazonOrderId: string) {
  const tenantId = env().TENANT_ID;
  let nextToken: string | undefined;
  const all: OrderItem[] = [];
  do {
    const res = await spRequest<GetOrderItemsResponse>({
      op: "getOrderItems",
      path: `/orders/v0/orders/${amazonOrderId}/orderItems`,
      query: nextToken ? { NextToken: nextToken } : {},
    });
    all.push(...(res.payload.OrderItems ?? []));
    nextToken = res.payload.NextToken;
  } while (nextToken);

  await saveRaw("order_items", amazonOrderId, all);

  const rows = all.map((it) => ({
    tenant_id: tenantId,
    order_item_id: it.OrderItemId,
    amazon_order_id: amazonOrderId,
    seller_sku: it.SellerSKU ?? null,
    asin: it.ASIN ?? null,
    title: it.Title ?? null,
    quantity: it.QuantityOrdered ?? 0,
    quantity_shipped: it.QuantityShipped ?? 0,
    item_price: num(it.ItemPrice?.Amount),
    item_tax: num(it.ItemTax?.Amount),
    shipping_price: num(it.ShippingPrice?.Amount),
    shipping_tax: num(it.ShippingTax?.Amount),
    shipping_discount: num(it.ShippingDiscount?.Amount),
    promotion_discount: num(it.PromotionDiscount?.Amount),
    raw: it,
    synced_at: new Date().toISOString(),
  }));
  if (rows.length) {
    for (const part of chunk(rows, 500)) {
      const { error } = await db().from("amazon_order_items").upsert(part, { onConflict: "tenant_id,order_item_id" });
      if (error) throw new Error(`upsert amazon_order_items: ${error.message}`);
    }
    await seedSkuMap(rows);
  }
  await db().from("amazon_orders").update({ items_synced: true }).eq("tenant_id", tenantId).eq("amazon_order_id", amazonOrderId);
}

/**
 * Garante que todo SKU que já vendeu exista em `sku_map`, mesmo sem anúncio ativo.
 *
 * Por que: o job `listings` só enxerga anúncios ATIVOS. Quando um anúncio é encerrado, o SKU some
 * do relatório — mas as vendas dele continuam em `amazon_order_items` para sempre. Esses SKUs
 * ficavam fora do `sku_map`, e como o custo nasce de sku_map → product_id → lote, a venda entrava
 * na margem com custo ZERO e não havia tela onde corrigir: Configurações lista o que está em
 * sku_map. Medido em 13/09/2026, depois do backfill de 1 ano: 6 SKUs nessa situação
 * (BUBA-*, OU-GUARDABAMBU-VT, HIPBANDFL64-VIT) somando R$ 28,9 mil de receita sem custo.
 *
 * `ignoreDuplicates` é o ponto central: é um `on conflict do nothing`, então um SKU que já existe
 * NÃO é tocado — nada de sobrescrever o product_id vinculado à mão nem o que o listings preencheu.
 * `status` fica 'sem_anuncio' só para a tela distinguir do que veio do relatório.
 *
 * O Set evita uma chamada por pedido no backfill: são ~80 SKUs distintos em 12 mil pedidos.
 */
const seededSkus = new Set<string>();

async function seedSkuMap(rows: { seller_sku: string | null; asin: string | null; title: string | null }[]) {
  const tenantId = env().TENANT_ID;
  const novos = rows.filter((r) => r.seller_sku && !seededSkus.has(r.seller_sku));
  if (!novos.length) return;
  const porSku = new Map<string, { tenant_id: string; seller_sku: string; asin: string | null; title: string | null; status: string; updated_at: string }>();
  for (const r of novos) {
    porSku.set(r.seller_sku!, {
      tenant_id: tenantId,
      seller_sku: r.seller_sku!,
      asin: r.asin,
      title: r.title,
      status: "sem_anuncio",
      updated_at: new Date().toISOString(),
    });
  }
  const { error } = await db()
    .from("sku_map")
    .upsert([...porSku.values()], { onConflict: "tenant_id,seller_sku", ignoreDuplicates: true });
  if (error) {
    // Não derruba o sync de pedidos por causa do cadastro: só avisa.
    log.warn({ err: error.message, skus: porSku.size }, "orders: seed do sku_map falhou");
    return;
  }
  for (const s of porSku.keys()) seededSkus.add(s);
}

/**
 * Alternativa de backfill em massa via relatório (muito mais rápido para 1+ ano).
 * TODO: implementar parse do flat file (colunas: amazon-order-id, purchase-date, order-status,
 * sku, asin, quantity, item-price, item-tax, shipping-price, promotion-discount, ...).
 * Cada linha do relatório é um item; o order_item_id não vem no relatório → usar
 * stableId(orderId, sku, linha) e depois deixar o incremental sobrescrever com o id real.
 */
export async function ordersBackfillReport(_days: number) {
  throw new Error("ordersBackfillReport ainda não implementado — use syncOrders() com BACKFILL_DAYS");
}
