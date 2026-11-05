/**
 * Alteração de preço de um SKU — Listings Items API 2021-08-01, patchListingsItem.
 * 1. GET  /listings/2021-08-01/items/{sellerId}/{sku}?includedData=summaries → productType
 * 2. PATCH ... { patches: [{ op: replace, path: /attributes/purchasable_offer, value: [{ our_price: [{ schedule: [{ value_with_tax }] }] }] }] }
 * A Amazon responde ACCEPTED e aplica em alguns minutos. Auditoria em price_changes.
 * Docs: https://developer-docs.amazon.com/sp-api/docs/listings-items-api-v2021-08-01-reference#patchlistingsitem
 */
import { spRequest, marketplaceId } from "../spapi/client.js";
import { db } from "./supabase.js";
import { env } from "./env.js";
import { log } from "./logger.js";
import { syncPricing } from "../jobs/pricing.js";

interface ListingSummary { summaries?: { marketplaceId: string; productType?: string; status?: string[] }[] }
interface PatchResp { sku: string; status: "ACCEPTED" | "INVALID"; submissionId?: string; issues?: { code: string; message: string; severity: string }[] }

export async function setPrice(sellerSku: string, newPrice: number, opts: { reason?: string; requestedBy?: string; resync?: boolean } = {}) {
  const e = env();
  const tenantId = e.TENANT_ID;
  if (!(newPrice > 0) || !Number.isFinite(newPrice)) throw new Error("preço inválido");
  const price = Math.round(newPrice * 100) / 100;

  const { data: cur } = await db().from("sku_pricing").select("my_price").eq("tenant_id", tenantId).eq("seller_sku", sellerSku).maybeSingle();
  const { data: change } = await db().from("price_changes")
    .insert({ tenant_id: tenantId, seller_sku: sellerSku, old_price: cur?.my_price ?? null, new_price: price, reason: opts.reason ?? null, requested_by: opts.requestedBy ?? null })
    .select("id").single();
  const id = change!.id;

  try {
    const base = `/listings/2021-08-01/items/${encodeURIComponent(e.SPAPI_SELLER_ID)}/${encodeURIComponent(sellerSku)}`;
    const summary = await spRequest<ListingSummary>({ op: "getListingsItem", path: base, query: { marketplaceIds: marketplaceId(), includedData: "summaries" } });
    const productType = summary.summaries?.find((s) => s.marketplaceId === marketplaceId())?.productType ?? summary.summaries?.[0]?.productType;
    if (!productType) throw new Error("productType não encontrado no anúncio");

    const body = {
      productType,
      patches: [{
        op: "replace",
        path: "/attributes/purchasable_offer",
        value: [{
          marketplace_id: marketplaceId(), currency: "BRL", audience: "ALL",
          our_price: [{ schedule: [{ value_with_tax: price }] }],
        }],
      }],
    };
    const res = await spRequest<PatchResp>({ op: "patchListingsItem", method: "PATCH", path: base, query: { marketplaceIds: marketplaceId() }, body });
    const ok = res.status === "ACCEPTED";
    await db().from("price_changes").update({
      status: ok ? "accepted" : "error", response: res, applied_at: ok ? new Date().toISOString() : null,
      error: ok ? null : (res.issues ?? []).map((i) => `${i.code}: ${i.message}`).join("; ") || "INVALID",
    }).eq("id", id);
    log.info({ sellerSku, price, status: res.status, issues: res.issues }, "price change");
    if (ok) {
      // reflete já no site; a Amazon confirma no próximo job "pricing"
      await db().from("sku_pricing").update({ my_price: price }).eq("tenant_id", tenantId).eq("seller_sku", sellerSku);
      // re-lê as ofertas em ~2 min (sem bloquear a resposta HTTP)
      if (opts.resync !== false) setTimeout(() => { syncPricing().catch(() => {}); }, 2 * 60_000).unref();
    }
    return { id, status: res.status, issues: res.issues ?? [] };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db().from("price_changes").update({ status: "error", error: message.slice(0, 2000) }).eq("id", id);
    log.error({ sellerSku, price, err: message }, "price change failed");
    throw err;
  }
}
