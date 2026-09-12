/**
 * Finances API v0 — listFinancialEvents(PostedAfter, PostedBefore).
 * Normaliza cada componente (Principal, Commission, FBA fee, Promotion, Refund, Ads...)
 * em uma linha de financial_events com sinal da Amazon (receita +, taxa −).
 *
 * Observações:
 * - Eventos aparecem após o ENVIO (ShipmentEvent), não na compra. Por isso a
 *   margem usa fee_estimates enquanto o evento real não chega.
 * - A Amazon não dá id por linha; usamos stableId(...) determinístico → upsert idempotente.
 * - Também existe a Finances v2024-06-19 (listTransactions). Manter v0 por ser mais
 *   estável e documentada; migrar depois se necessário.
 *
 * Docs: https://developer-docs.amazon.com/sp-api/docs/finances-api-v0-reference
 */
import { spRequest } from "../spapi/client.js";
import { db } from "../lib/supabase.js";
import { env } from "../lib/env.js";
import { runJob, saveRaw } from "../lib/syncRun.js";
import { isoDaysAgo, num, stableId, chunk } from "../lib/util.js";

interface Money { CurrencyCode?: string; CurrencyAmount?: number }
interface Charge { ChargeType?: string; ChargeAmount?: Money }
interface Fee { FeeType?: string; FeeAmount?: Money }
interface Promotion { PromotionType?: string; PromotionId?: string; PromotionAmount?: Money }
interface ShipmentItem {
  SellerSKU?: string;
  OrderItemId?: string;
  OrderAdjustmentItemId?: string;
  QuantityShipped?: number;
  ItemChargeList?: Charge[];
  ItemChargeAdjustmentList?: Charge[];
  ItemFeeList?: Fee[];
  ItemFeeAdjustmentList?: Fee[];
  PromotionList?: Promotion[];
  PromotionAdjustmentList?: Promotion[];
}
interface ShipmentEvent {
  AmazonOrderId?: string;
  PostedDate?: string;
  MarketplaceName?: string;
  ShipmentItemList?: ShipmentItem[];
  ShipmentItemAdjustmentList?: ShipmentItem[];
}
interface ServiceFeeEvent { AmazonOrderId?: string; FeeReason?: string; FeeList?: Fee[]; SellerSKU?: string; PostedDate?: string }
interface ProductAdsPaymentEvent { postedDate?: string; transactionType?: string; invoiceId?: string; baseValue?: Money; taxValue?: Money; transactionValue?: Money }
interface AdjustmentEvent { AdjustmentType?: string; PostedDate?: string; AdjustmentAmount?: Money; AdjustmentItemList?: { SellerSKU?: string; TotalAmount?: Money }[] }

interface FinancialEvents {
  ShipmentEventList?: ShipmentEvent[];
  RefundEventList?: ShipmentEvent[];
  ChargebackEventList?: ShipmentEvent[];
  GuaranteeClaimEventList?: ShipmentEvent[];
  ServiceFeeEventList?: ServiceFeeEvent[];
  ProductAdsPaymentEventList?: ProductAdsPaymentEvent[];
  AdjustmentEventList?: AdjustmentEvent[];
}
interface ListFinancialEventsResponse { payload: { FinancialEvents: FinancialEvents; NextToken?: string } }

type Row = {
  tenant_id: string; event_id: string; event_group: string; amazon_order_id: string | null;
  order_item_id: string | null; seller_sku: string | null; posted_date: string; fee_type: string;
  amount: number; currency: string | null; raw: unknown;
};

export async function syncFinances() {
  return runJob("finances", async ({ cursor, setCursor, addRows }) => {
    const tenantId = env().TENANT_ID;
    // Eventos chegam atrasados: reprocessa sempre 1 dia antes do cursor (upsert idempotente).
    const after = cursor?.postedAfter
      ? new Date(new Date(cursor.postedAfter as string).getTime() - 24 * 3600_000).toISOString()
      : isoDaysAgo(env().BACKFILL_DAYS);
    const before = new Date(Date.now() - 3 * 60_000).toISOString();

    let nextToken: string | undefined;
    let rows: Row[] = [];
    let maxPosted = after;

    do {
      const res = await spRequest<ListFinancialEventsResponse>({
        op: "listFinancialEvents",
        path: "/finances/v0/financialEvents",
        query: nextToken ? { NextToken: nextToken } : { PostedAfter: after, PostedBefore: before, MaxResultsPerPage: 100 },
      });
      nextToken = res.payload.NextToken;
      const fe = res.payload.FinancialEvents ?? {};
      await saveRaw("finances", after, fe);

      const push = (r: Omit<Row, "tenant_id">) => {
        rows.push({ tenant_id: tenantId, ...r });
        if (r.posted_date > maxPosted) maxPosted = r.posted_date;
      };

      const shipmentLike = (group: string, list: ShipmentEvent[] | undefined) => {
        for (const ev of list ?? []) {
          const posted = ev.PostedDate ?? before;
          const items = [...(ev.ShipmentItemList ?? []), ...(ev.ShipmentItemAdjustmentList ?? [])];
          for (const it of items) {
            const oid = it.OrderItemId ?? it.OrderAdjustmentItemId ?? null;
            const base = { event_group: group, amazon_order_id: ev.AmazonOrderId ?? null, order_item_id: oid, seller_sku: it.SellerSKU ?? null, posted_date: posted };
            const emit = (kind: string, type: string | undefined, m: Money | undefined, extra?: unknown) => {
              if (!m) return;
              const fee_type = type ?? kind;
              push({ ...base, fee_type, amount: num(m.CurrencyAmount), currency: m.CurrencyCode ?? null,
                event_id: stableId(group, ev.AmazonOrderId, oid, it.SellerSKU, posted, kind, fee_type, m.CurrencyAmount, extra), raw: it });
            };
            for (const c of [...(it.ItemChargeList ?? []), ...(it.ItemChargeAdjustmentList ?? [])]) emit("Charge", c.ChargeType, c.ChargeAmount);
            for (const f of [...(it.ItemFeeList ?? []), ...(it.ItemFeeAdjustmentList ?? [])]) emit("Fee", f.FeeType, f.FeeAmount);
            for (const p of [...(it.PromotionList ?? []), ...(it.PromotionAdjustmentList ?? [])]) emit("Promotion", `Promotion:${p.PromotionType ?? ""}`, p.PromotionAmount, p.PromotionId);
          }
        }
      };
      shipmentLike("Shipment", fe.ShipmentEventList);
      shipmentLike("Refund", fe.RefundEventList);
      shipmentLike("Chargeback", fe.ChargebackEventList);
      shipmentLike("GuaranteeClaim", fe.GuaranteeClaimEventList);

      for (const ev of fe.ServiceFeeEventList ?? []) {
        const posted = ev.PostedDate ?? before;
        for (const f of ev.FeeList ?? []) {
          push({ event_group: "ServiceFee", amazon_order_id: ev.AmazonOrderId ?? null, order_item_id: null, seller_sku: ev.SellerSKU ?? null,
            posted_date: posted, fee_type: f.FeeType ?? ev.FeeReason ?? "ServiceFee", amount: num(f.FeeAmount?.CurrencyAmount), currency: f.FeeAmount?.CurrencyCode ?? null,
            event_id: stableId("ServiceFee", ev.AmazonOrderId, ev.SellerSKU, posted, ev.FeeReason, f.FeeType, f.FeeAmount?.CurrencyAmount), raw: ev });
        }
      }

      for (const ev of fe.ProductAdsPaymentEventList ?? []) {
        const posted = ev.postedDate ?? before;
        push({ event_group: "ProductAdsPayment", amazon_order_id: null, order_item_id: null, seller_sku: null, posted_date: posted,
          fee_type: "CostOfAdvertising", amount: num(ev.transactionValue?.CurrencyAmount), currency: ev.transactionValue?.CurrencyCode ?? null,
          event_id: stableId("Ads", posted, ev.invoiceId, ev.transactionType, ev.transactionValue?.CurrencyAmount), raw: ev });
      }

      for (const ev of fe.AdjustmentEventList ?? []) {
        const posted = ev.PostedDate ?? before;
        push({ event_group: "Adjustment", amazon_order_id: null, order_item_id: null, seller_sku: ev.AdjustmentItemList?.[0]?.SellerSKU ?? null, posted_date: posted,
          fee_type: ev.AdjustmentType ?? "Adjustment", amount: num(ev.AdjustmentAmount?.CurrencyAmount), currency: ev.AdjustmentAmount?.CurrencyCode ?? null,
          event_id: stableId("Adj", posted, ev.AdjustmentType, ev.AdjustmentAmount?.CurrencyAmount, ev.AdjustmentItemList), raw: ev });
      }

      if (rows.length >= 1000) { await flush(rows); addRows(rows.length); rows = []; }
    } while (nextToken);

    if (rows.length) { await flush(rows); addRows(rows.length); }
    setCursor({ postedAfter: maxPosted });
  });
}

async function flush(rows: Row[]) {
  // dedupe por event_id dentro do lote (upsert não aceita duplicata no mesmo statement)
  const seen = new Map<string, Row>();
  for (const r of rows) seen.set(r.event_id, r);
  for (const part of chunk([...seen.values()], 500)) {
    const { error } = await db().from("financial_events").upsert(part, { onConflict: "tenant_id,event_id" });
    if (error) throw new Error(`upsert financial_events: ${error.message}`);
  }
}
