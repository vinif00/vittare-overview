/**
 * FBA Inventory API — getInventorySummaries(details=true) → snapshot por SKU.
 * Docs: https://developer-docs.amazon.com/sp-api/docs/fba-inventory-api-v1-reference
 */
import { spRequest, marketplaceId } from "../spapi/client.js";
import { db } from "../lib/supabase.js";
import { env } from "../lib/env.js";
import { runJob, saveRaw } from "../lib/syncRun.js";
import { chunk } from "../lib/util.js";

interface InventorySummary {
  asin?: string; sellerSku?: string; fnSku?: string; productName?: string;
  inventoryDetails?: {
    fulfillableQuantity?: number;
    inboundWorkingQuantity?: number; inboundShippedQuantity?: number; inboundReceivingQuantity?: number;
    reservedQuantity?: { totalReservedQuantity?: number };
    unfulfillableQuantity?: { totalUnfulfillableQuantity?: number };
  };
}
interface Resp { payload: { inventorySummaries: InventorySummary[] }; pagination?: { nextToken?: string } }

export async function syncInventory() {
  return runJob("inventory", async ({ addRows }) => {
    const tenantId = env().TENANT_ID;
    const snapshotAt = new Date().toISOString();
    let nextToken: string | undefined;
    const rows: Record<string, unknown>[] = [];
    do {
      const res = await spRequest<Resp>({
        op: "getInventorySummaries", path: "/fba/inventory/v1/summaries",
        query: { granularityType: "Marketplace", granularityId: marketplaceId(), marketplaceIds: marketplaceId(), details: true, nextToken },
      });
      nextToken = res.pagination?.nextToken;
      for (const s of res.payload.inventorySummaries ?? []) {
        if (!s.sellerSku) continue;
        const d = s.inventoryDetails ?? {};
        rows.push({
          tenant_id: tenantId, snapshot_at: snapshotAt, seller_sku: s.sellerSku, asin: s.asin ?? null,
          fulfillable_qty: d.fulfillableQuantity ?? 0,
          inbound_qty: (d.inboundWorkingQuantity ?? 0) + (d.inboundShippedQuantity ?? 0) + (d.inboundReceivingQuantity ?? 0),
          reserved_qty: d.reservedQuantity?.totalReservedQuantity ?? 0,
          unsellable_qty: d.unfulfillableQuantity?.totalUnfulfillableQuantity ?? 0, raw: s,
        });
      }
    } while (nextToken);
    await saveRaw("inventory", snapshotAt, { count: rows.length });
    for (const part of chunk(rows, 500)) {
      const { error } = await db().from("inventory_snapshots").upsert(part, { onConflict: "tenant_id,snapshot_at,seller_sku" });
      if (error) throw new Error(`upsert inventory_snapshots: ${error.message}`);
    }
    addRows(rows.length);
  });
}
