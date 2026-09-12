/**
 * Product Fees API — estimativa de taxas por SKU (usada enquanto o evento real não chega).
 * Usa o preço médio vendido nos últimos 30 dias como base.
 * Docs: https://developer-docs.amazon.com/sp-api/docs/product-fees-api-v0-reference
 */
import { spRequest, marketplaceId } from "../spapi/client.js";
import { db } from "../lib/supabase.js";
import { env } from "../lib/env.js";
import { runJob } from "../lib/syncRun.js";
import { num } from "../lib/util.js";

interface FeeDetail { FeeType: string; FinalFee: { CurrencyCode: string; Amount: number } }
interface FeesEstimateResp {
  payload: { FeesEstimateResult: { Status: string; FeesEstimate?: { TotalFeesEstimate: { Amount: number }; FeeDetailList: FeeDetail[] } } };
}

export async function syncFeeEstimates() {
  return runJob("fee_estimates", async ({ addRows }) => {
    const tenantId = env().TENANT_ID;
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const { data: items } = await db().from("amazon_order_items")
      .select("seller_sku, item_price, quantity, amazon_orders!inner(purchase_date, fulfillment_channel)")
      .eq("tenant_id", tenantId).gte("amazon_orders.purchase_date", since);

    const bySku = new Map<string, { price: number; qty: number; fba: boolean }>();
    for (const it of items ?? []) {
      if (!it.seller_sku || !it.quantity) continue;
      const cur = bySku.get(it.seller_sku) ?? { price: 0, qty: 0, fba: false };
      cur.price += num(it.item_price); cur.qty += it.quantity;
      // @ts-expect-error join shape
      cur.fba = cur.fba || it.amazon_orders?.fulfillment_channel === "AFN";
      bySku.set(it.seller_sku, cur);
    }

    for (const [sku, agg] of bySku) {
      const unitPrice = agg.price / agg.qty;
      const res = await spRequest<FeesEstimateResp>({
        op: "getMyFeesEstimateForSKU", method: "POST", path: `/products/fees/v0/listings/${encodeURIComponent(sku)}/feesEstimate`,
        body: { FeesEstimateRequest: {
          MarketplaceId: marketplaceId(), IsAmazonFulfilled: agg.fba, Identifier: `${sku}-${Date.now()}`,
          PriceToEstimateFees: { ListingPrice: { CurrencyCode: "BRL", Amount: Number(unitPrice.toFixed(2)) } },
        } },
      });
      const est = res.payload?.FeesEstimateResult?.FeesEstimate;
      if (!est) continue;
      const find = (t: string) => est.FeeDetailList.filter((f) => f.FeeType.includes(t)).reduce((s, f) => s + num(f.FinalFee.Amount), 0);
      const referral = find("Referral"), fba = find("FBA") + find("Fulfillment");
      const total = num(est.TotalFeesEstimate.Amount);
      await db().from("fee_estimates").upsert({
        tenant_id: tenantId, seller_sku: sku, price_used: unitPrice, referral_fee: referral, fba_fee: fba,
        other_fees: total - referral - fba, total_fee: total, estimated_at: new Date().toISOString(), raw: est,
      }, { onConflict: "tenant_id,seller_sku" });
      addRows(1);
    }
  });
}
