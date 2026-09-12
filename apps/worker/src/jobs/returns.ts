/**
 * Devoluções de clientes FBA — relatório GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA (TSV).
 * Colunas: return-date, order-id, sku, asin, fnsku, product-name, quantity, fulfillment-center-id,
 *          detailed-disposition (SELLABLE | DEFECTIVE | CUSTOMER_DAMAGED | CARRIER_DAMAGED | DAMAGED),
 *          reason, license-plate-number, customer-comments.
 * Janela: últimos 60 dias (cursor: refaz D-7 em diante a cada execução; upsert por id estável).
 * Usado em v_order_item_margin: unidades SELLABLE devolvem o custo de aquisição.
 */
import { fetchReport, parseTsv } from "../spapi/reports.js";
import { db } from "../lib/supabase.js";
import { env } from "../lib/env.js";
import { runJob, saveRaw } from "../lib/syncRun.js";
import { chunk, stableId } from "../lib/util.js";

export async function syncReturns() {
  return runJob("returns", async ({ cursor, setCursor, addRows }) => {
    const tenantId = env().TENANT_ID;
    const end = new Date(Date.now() - 60_000);
    const start = cursor?.lastDate
      ? new Date(new Date(cursor.lastDate as string).getTime() - 7 * 86_400_000)
      : new Date(Date.now() - 60 * 86_400_000);

    const text = await fetchReport("GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA", { dataStartTime: start.toISOString(), dataEndTime: end.toISOString() });
    const rows = parseTsv(text).filter((r) => r["order-id"]);
    await saveRaw("report:GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA", `${start.toISOString().slice(0, 10)}_${end.toISOString().slice(0, 10)}`, { count: rows.length });

    const out = rows.map((r) => ({
      tenant_id: tenantId,
      return_id: stableId(r["order-id"], r["sku"], r["license-plate-number"] || "", r["return-date"]),
      return_date: r["return-date"],
      amazon_order_id: r["order-id"],
      seller_sku: r["sku"] || null,
      asin: r["asin"] || null,
      fnsku: r["fnsku"] || null,
      quantity: Number(r["quantity"]) || 1,
      disposition: r["detailed-disposition"] || null,
      reason: r["reason"] || null,
      fulfillment_center: r["fulfillment-center-id"] || null,
      license_plate: r["license-plate-number"] || null,
      customer_comments: r["customer-comments"] || null,
      raw: r,
      synced_at: new Date().toISOString(),
    }));
    for (const part of chunk(out, 500)) {
      const { error } = await db().from("fba_returns").upsert(part, { onConflict: "tenant_id,return_id" });
      if (error) throw new Error(`upsert fba_returns: ${error.message}`);
    }
    addRows(out.length);
    setCursor({ lastDate: end.toISOString() });
  });
}
