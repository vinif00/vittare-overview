/**
 * Estoque no Full → `ml_inventory_snapshots`.
 *
 * O ML identifica o item no fulfillment por `inventory_id` (vem do anúncio, job `ml_items`).
 * Anúncio que não é Full (`logistic_type` = xd_drop_off, self_service, …) não tem inventory_id:
 * a quantidade vendável é a `available_quantity` do próprio anúncio, que já fica em `ml_items`.
 *
 * Docs: https://developers.mercadolivre.com.br/pt_br/envios-fulfillment
 */
import { mlRequest } from "../meli/client.js";
import { db } from "../lib/supabase.js";
import { env } from "../lib/env.js";
import { runJob } from "../lib/syncRun.js";
import { chunk, num } from "../lib/util.js";
import { log } from "../lib/logger.js";

interface FulfillmentStock {
  inventory_id: string;
  total: number;
  available_quantity: number;
  not_available_quantity: number;
  not_available_detail?: { status: string; quantity: number }[];
}

export async function syncMlStock() {
  return runJob("ml_stock", async ({ addRows }) => {
    const tenantId = env().TENANT_ID;

    const { data: items, error } = await db()
      .from("ml_items")
      .select("item_id, variation_id, seller_sku, inventory_id")
      .eq("tenant_id", tenantId)
      .not("inventory_id", "is", null);
    if (error) throw new Error(`ml_items: ${error.message}`);
    if (!items?.length) {
      log.info("ml_stock: nenhum anúncio no Full (rode ml_items antes)");
      return;
    }

    const snapshotAt = new Date().toISOString();
    const rows: Record<string, unknown>[] = [];

    for (const it of items) {
      const inventoryId = String(it.inventory_id);
      try {
        const stock = await mlRequest<FulfillmentStock>({ path: `/inventories/${inventoryId}/stock/fulfillment` });
        rows.push({
          tenant_id: tenantId,
          snapshot_at: snapshotAt,
          inventory_id: inventoryId,
          item_id: it.item_id,
          seller_sku: it.seller_sku,
          available_qty: num(stock.available_quantity),
          not_available_qty: num(stock.not_available_quantity),
          total_qty: num(stock.total),
          not_available_detail: stock.not_available_detail ?? null,
          raw: stock as unknown,
        });
      } catch (err) {
        log.warn({ inventoryId, err: String(err).slice(0, 200) }, "ml_stock: estoque não obtido");
      }
    }

    for (const part of chunk(rows, 200)) {
      const { error: upErr } = await db()
        .from("ml_inventory_snapshots")
        .upsert(part, { onConflict: "tenant_id,snapshot_at,inventory_id" });
      if (upErr) throw new Error(`upsert ml_inventory_snapshots: ${upErr.message}`);
    }
    addRows(rows.length);
    log.info({ itens: items.length, gravados: rows.length }, "ml_stock: fim");
  });
}
