/**
 * Pedidos do Mercado Livre → `ml_orders` + `ml_order_items` (+ frete pago pelo vendedor).
 *
 * Sem relatório assíncrono: `/orders/search` devolve o pedido inteiro em JSON, já com a comissão
 * (`order_items[].sale_fee`, por unidade). O que falta é o frete a cargo do vendedor, que vem de
 * `/shipments/{id}/costs` → `senders[0].cost`.
 *
 * Primeira execução: backfill de tudo (ordenado por data crescente).
 * Depois: incremental por `order.date_last_updated.from`, guardado em `sync_cursors`.
 *
 * Docs: https://developers.mercadolivre.com.br/pt_br/gerenciamento-de-vendas
 */
import { mlRequest } from "../meli/client.js";
import { db } from "../lib/supabase.js";
import { env } from "../lib/env.js";
import { runJob } from "../lib/syncRun.js";
import { chunk, num } from "../lib/util.js";
import { log } from "../lib/logger.js";

interface OrderItem {
  item: { id: string; title: string; variation_id: number | null; seller_sku: string | null; seller_custom_field: string | null };
  quantity: number;
  unit_price: number;
  full_unit_price?: number | null;
  gross_price?: number | null;
  sale_fee: number;
  listing_type_id: string | null;
  element_id?: number | null;
}
interface Payment {
  shipping_cost?: number | null;
  total_paid_amount?: number | null;
  transaction_amount?: number | null;
  coupon_amount?: number | null;
  taxes_amount?: number | null;
  transaction_amount_refunded?: number | null;
  status?: string;
}
interface MlOrder {
  id: number;
  date_created: string;
  date_closed: string | null;
  date_last_updated?: string | null;
  last_updated?: string | null;
  status: string;
  status_detail: string | null;
  pack_id: number | null;
  shipping?: { id?: number | null };
  buyer?: { nickname?: string | null };
  total_amount: number | null;
  paid_amount: number | null;
  coupon?: { amount?: number | null };
  taxes?: { amount?: number | null };
  tags?: string[];
  order_items?: OrderItem[];
  payments?: Payment[];
}

const PAGE = 50;

export async function syncMlOrders() {
  return runJob("ml_orders", async ({ cursor, setCursor, addRows }) => {
    const tenantId = env().TENANT_ID;
    const seller = env().ML_USER_ID;
    if (!seller) throw new Error("ML_USER_ID não configurado (rode `npm run ml:auth`).");

    const from = cursor?.lastUpdated as string | undefined;
    const query: Record<string, string | number | undefined> = { seller, sort: "date_asc", limit: PAGE };
    if (from) query["order.date_last_updated.from"] = from;
    log.info({ from: from ?? "(backfill completo)" }, "ml_orders: início");

    let offset = 0;
    let maxUpdated = from ?? "";
    let orders = 0;
    let items = 0;
    const shipments = new Map<string, string[]>();   // shipping_id → order_ids

    for (;;) {
      const page = await mlRequest<{ results?: MlOrder[]; paging?: { total?: number } }>({
        path: "/orders/search",
        query: { ...query, offset },
      });
      const rows = page.results ?? [];
      if (!rows.length) break;

      const orderRows = rows.map((o) => {
        const updated = o.last_updated ?? o.date_last_updated ?? o.date_created;
        if (updated > maxUpdated) maxUpdated = updated;
        const pay = o.payments ?? [];
        const shippingId = o.shipping?.id ? String(o.shipping.id) : null;
        if (shippingId) {
          const list = shipments.get(shippingId) ?? [];
          list.push(String(o.id));
          shipments.set(shippingId, list);
        }
        return {
          tenant_id: tenantId,
          order_id: String(o.id),
          date_created: o.date_created,
          date_closed: o.date_closed,
          last_updated: updated,
          status: o.status,
          status_detail: o.status_detail,
          pack_id: o.pack_id ? String(o.pack_id) : null,
          shipping_id: shippingId,
          buyer_nickname: o.buyer?.nickname ?? null,
          total_amount: num(o.total_amount),
          paid_amount: num(o.paid_amount),
          coupon_amount: num(o.coupon?.amount),
          shipping_cost_buyer: pay.reduce((s, p) => s + num(p.shipping_cost), 0),
          // Acréscimo de parcelamento: o comprador paga a mais, o ML repassa e depois debita como
          // CFONPN (migration 0022). Negativo quando o desconto é bancado pelo ML → trunca em zero.
          financing_surcharge: Math.max(
            pay.reduce((s, p) => s + num(p.total_paid_amount) - num(p.transaction_amount) - num(p.shipping_cost), 0),
            0,
          ),
          tags: o.tags ?? [],
          raw: o as unknown,
          synced_at: new Date().toISOString(),
        };
      });

      const itemRows = rows.flatMap((o) =>
        (o.order_items ?? []).map((oi, idx) => {
          const variation = oi.item.variation_id ? String(oi.item.variation_id) : "";
          return {
            tenant_id: tenantId,
            // element_id distingue duas linhas do mesmo anúncio no mesmo pedido; nem sempre vem.
            order_item_id: `${o.id}:${oi.item.id}:${variation || oi.element_id || idx}`,
            order_id: String(o.id),
            item_id: oi.item.id,
            variation_id: variation,
            seller_sku: oi.item.seller_sku ?? oi.item.seller_custom_field ?? null,
            title: oi.item.title ?? null,
            quantity: oi.quantity ?? 0,
            unit_price: num(oi.unit_price),
            full_unit_price: oi.full_unit_price ?? oi.gross_price ?? null,
            sale_fee: num(oi.sale_fee),
            listing_type_id: oi.listing_type_id ?? null,
            raw: oi as unknown,
            synced_at: new Date().toISOString(),
          };
        }),
      );

      for (const part of chunk(orderRows, 200)) {
        const { error } = await db().from("ml_orders").upsert(part, { onConflict: "tenant_id,order_id" });
        if (error) throw new Error(`upsert ml_orders: ${error.message}`);
      }
      for (const part of chunk(itemRows, 200)) {
        const { error } = await db().from("ml_order_items").upsert(part, { onConflict: "tenant_id,order_item_id" });
        if (error) throw new Error(`upsert ml_order_items: ${error.message}`);
      }
      orders += orderRows.length;
      items += itemRows.length;
      addRows(orderRows.length + itemRows.length);

      offset += rows.length;
      const total = page.paging?.total ?? 0;
      log.info({ offset, total }, "ml_orders: página");
      if (offset >= total || offset >= 10_000) break;
    }

    // Cursor com 10 min de sobreposição (o ML atualiza `last_updated` de pedidos antigos).
    if (maxUpdated) {
      setCursor({ lastUpdated: new Date(Date.parse(maxUpdated) - 10 * 60_000).toISOString() });
    }

    const fretes = await syncShippingCosts(tenantId, shipments);
    log.info({ pedidos: orders, itens: items, fretes }, "ml_orders: fim");
  });
}

/**
 * Frete pago pelo vendedor. Um envio pode cobrir vários pedidos (carrinho/pack) — nesse caso o
 * custo é rateado igualmente entre eles, senão o mesmo frete seria contado duas vezes na margem.
 */
async function syncShippingCosts(tenantId: string, shipments: Map<string, string[]>): Promise<number> {
  if (!shipments.size) return 0;

  // Só busca o que ainda não tem frete gravado (a chamada é por envio e não muda depois da entrega).
  const { data: pending } = await db()
    .from("ml_orders")
    .select("order_id, shipping_id")
    .eq("tenant_id", tenantId)
    .eq("shipping_synced", false)
    .in("shipping_id", [...shipments.keys()]);

  const todo = new Set((pending ?? []).map((r) => String(r.shipping_id)));
  let done = 0;

  for (const shippingId of todo) {
    const orderIds = shipments.get(shippingId) ?? [];
    if (!orderIds.length) continue;
    try {
      const costs = await mlRequest<{ senders?: { cost?: number }[]; gross_amount?: number }>({
        path: `/shipments/${shippingId}/costs`,
      });
      const sellerCost = num(costs.senders?.[0]?.cost);
      const share = Math.round((sellerCost / orderIds.length) * 100) / 100;
      const { error } = await db()
        .from("ml_orders")
        .update({ shipping_cost_seller: share, shipping_synced: true })
        .eq("tenant_id", tenantId)
        .in("order_id", orderIds);
      if (error) throw new Error(error.message);
      done++;
    } catch (err) {
      // Envio cancelado/inexistente não pode travar o job; tenta de novo na próxima execução.
      log.warn({ shippingId, err: String(err).slice(0, 200) }, "ml_orders: frete não obtido");
    }
  }
  return done;
}
