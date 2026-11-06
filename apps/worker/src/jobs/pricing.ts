/**
 * Preço atual e oferta em destaque (Buy Box) por ASIN — Product Pricing API v0, getItemOffersBatch.
 * Até 20 ASINs por chamada; limite ~0,1 req/s. 79 ASINs ≈ 4 chamadas.
 * Docs: https://developer-docs.amazon.com/sp-api/docs/product-pricing-api-v0-reference#getitemoffersbatch
 *
 * Grava sku_pricing (1 linha por SKU): minha oferta, oferta em destaque (preço + frete), é minha?, FBA?, nº de ofertas.
 * "Igualar" no site usa buybox_landed (preço + frete da oferta em destaque) como alvo, porque meu anúncio FBA tem frete grátis.
 */
import { spRequest, marketplaceId } from "../spapi/client.js";
import { db } from "../lib/supabase.js";
import { env } from "../lib/env.js";
import { runJob, saveRaw } from "../lib/syncRun.js";
import { num, chunk } from "../lib/util.js";
import { log } from "../lib/logger.js";

interface Money { CurrencyCode: string; Amount: number }
interface Offer {
  SellerId?: string; SubCondition?: string; IsBuyBoxWinner?: boolean; IsFeaturedMerchant?: boolean; IsFulfilledByAmazon?: boolean;
  ListingPrice: Money; Shipping: Money; PrimeInformation?: { IsPrime?: boolean };
}
interface ItemOffers {
  ASIN: string;
  Summary?: {
    NumberOfOffers?: { condition: string; fulfillmentChannel: string; OfferCount: number }[];
    BuyBoxPrices?: { condition: string; ListingPrice: Money; Shipping: Money; LandedPrice: Money }[];
    LowestPrices?: { condition: string; fulfillmentChannel: string; ListingPrice: Money; Shipping: Money; LandedPrice: Money }[];
  };
  Offers?: Offer[];
}
interface CompSummaryResp { responses: { status?: { statusCode: number }; body?: { asin?: string; referencePrices?: { name: string; price?: { amount: number } }[]; errors?: unknown } }[] }
interface FoepResp { responses: { status?: { statusCode: number }; request?: { sku?: string }; body?: { featuredOfferExpectedPriceResults?: { featuredOfferExpectedPrice?: { listingPrice?: { amount: number } }; resultStatus?: string }[]; errors?: unknown } }[] }
interface BatchResp { responses: { status: { statusCode: number }; body: { payload?: ItemOffers; errors?: unknown }; request?: { uri?: string } }[] }

export async function syncPricing() {
  return runJob("pricing", async ({ addRows }) => {
    const e = env();
    const tenantId = e.TENANT_ID;
    const { data: skus } = await db().from("sku_map").select("seller_sku, asin").eq("tenant_id", tenantId).not("asin", "is", null);
    const byAsin = new Map<string, string[]>();
    for (const s of skus ?? []) { const l = byAsin.get(s.asin!) ?? []; l.push(s.seller_sku); byAsin.set(s.asin!, l); }
    const asins = [...byAsin.keys()];
    for (const part of chunk(asins, 20)) await pricingChunk(part, byAsin, addRows);
  });
}

/**
 * Atualiza sku_pricing só destes ASINs, fora do runJob (sem sync_runs nem refresh das matviews).
 * Usado pelo job `price_cycle`, que lê a Buy Box de 1 ASIN a cada minuto.
 * `leve`: só getItemOffers (Buy Box e meu preço) e NÃO toca em competitive/was/foep no upsert —
 * competitiveSummary e FOEP têm limite de 1 chamada a cada 30 s.
 */
export async function refreshPricingAsins(asins: string[], opts: { leve?: boolean } = {}) {
  const tenantId = env().TENANT_ID;
  const { data: skus } = await db().from("sku_map").select("seller_sku, asin").eq("tenant_id", tenantId).in("asin", asins);
  const byAsin = new Map<string, string[]>();
  for (const s of skus ?? []) { const l = byAsin.get(s.asin!) ?? []; l.push(s.seller_sku); byAsin.set(s.asin!, l); }
  for (const part of chunk([...byAsin.keys()], 20)) await pricingChunk(part, byAsin, () => {}, !!opts.leve);
}

async function pricingChunk(part: string[], byAsin: Map<string, string[]>, addRows: (n: number) => void, leve = false) {
    const e = env();
    const tenantId = e.TENANT_ID;
    {
      // (a) "Preço competitivo" e preço de referência — Pricing 2022-05-01 getCompetitiveSummary
      const refByAsin = new Map<string, { competitive: number | null; was: number | null }>();
      if (!leve) try {
        const cs = await spRequest<CompSummaryResp>({
          op: "getCompetitiveSummary", method: "POST", path: "/batches/products/pricing/2022-05-01/items/competitiveSummary",
          body: { requests: part.map((asin) => ({ asin, marketplaceId: marketplaceId(), includedData: ["referencePrices"], method: "GET", uri: "/products/pricing/2022-05-01/items/competitiveSummary" })) },
        });
        for (const r of cs.responses ?? []) {
          const refs = r.body?.referencePrices ?? [];
          const find = (n: string) => refs.find((x) => x.name === n)?.price?.amount;
          if (r.body?.asin) refByAsin.set(r.body.asin, { competitive: find("CompetitivePrice") ?? null, was: find("WasPrice") ?? null });
        }
      } catch (err) { log.warn({ err: String(err) }, "competitiveSummary falhou (segue sem preço competitivo)"); }

      // (b) Preço estimado para virar oferta em destaque — por SKU (um por ASIN basta)
      const foepBySku = new Map<string, { price: number | null; status: string }>();
      if (!leve) try {
        const skusForFoep = part.map((asin) => byAsin.get(asin)![0]);
        const fo = await spRequest<FoepResp>({
          op: "getFeaturedOfferExpectedPriceBatch", method: "POST", path: "/batches/products/pricing/2022-05-01/offer/featuredOfferExpectedPrice",
          body: { requests: skusForFoep.map((sku) => ({ marketplaceId: marketplaceId(), sku, method: "GET", uri: "/products/pricing/2022-05-01/offer/featuredOfferExpectedPrice" })) },
        });
        for (const r of fo.responses ?? []) {
          const first = r.body?.featuredOfferExpectedPriceResults?.[0];
          if (r.request?.sku) foepBySku.set(r.request.sku, { price: first?.featuredOfferExpectedPrice?.listingPrice?.amount ?? null, status: first?.resultStatus ?? (r.body?.errors ? "ERROR" : "UNKNOWN") });
        }
      } catch (err) { log.warn({ err: String(err) }, "featuredOfferExpectedPrice falhou (segue sem)"); }

      // (c) Ofertas (minha, oferta em destaque, frete) — Pricing v0 getItemOffersBatch
      const res = await spRequest<BatchResp>({
        op: "getItemOffersBatch", method: "POST", path: "/batches/products/pricing/v0/itemOffers",
        body: { requests: part.map((asin) => ({
          uri: `/products/pricing/v0/items/${asin}/offers`, method: "GET",
          MarketplaceId: marketplaceId(), ItemCondition: "New", CustomerType: "Consumer",
        })) },
      });
      for (const r of res.responses ?? []) {
        const asin = r.body?.payload?.ASIN ?? r.request?.uri?.split("/")[5] ?? "?";
        if (r.status.statusCode !== 200 || !r.body.payload) { log.warn({ asin, status: r.status.statusCode, err: r.body.errors }, "itemOffers falhou"); continue; }
        const p = r.body.payload;
        const offers = (p.Offers ?? []).filter((o) => (o.SubCondition ?? "new").toLowerCase() === "new");
        const mine = offers.find((o) => o.SellerId === e.SPAPI_SELLER_ID);
        const bb = offers.find((o) => o.IsBuyBoxWinner) ?? null;
        const bbSummary = p.Summary?.BuyBoxPrices?.find((b) => b.condition?.toLowerCase() === "new") ?? p.Summary?.BuyBoxPrices?.[0];
        const bbPrice = bb ? num(bb.ListingPrice.Amount) : bbSummary ? num(bbSummary.ListingPrice.Amount) : null;
        const bbShip = bb ? num(bb.Shipping.Amount) : bbSummary ? num(bbSummary.Shipping.Amount) : null;
        const lowest = offers.length ? Math.min(...offers.map((o) => num(o.ListingPrice.Amount) + num(o.Shipping.Amount))) : null;
        const offersCount = (p.Summary?.NumberOfOffers ?? []).reduce((s, n) => s + (n.OfferCount ?? 0), 0) || offers.length;
        await saveRaw("pricing:itemOffers", asin, { summary: p.Summary, offers: offers.length });

        for (const sku of byAsin.get(asin) ?? []) {
          const row = {
            tenant_id: tenantId, seller_sku: sku, asin,
            my_price: mine ? num(mine.ListingPrice.Amount) : null,
            my_shipping: mine ? num(mine.Shipping.Amount) : null,
            my_is_buybox: mine ? !!mine.IsBuyBoxWinner : (bb ? false : null),
            buybox_exists: bbPrice != null,
            buybox_price: bbPrice, buybox_shipping: bbShip,
            buybox_landed: bbPrice != null ? bbPrice + (bbShip ?? 0) : null,
            buybox_seller_id: bb?.SellerId ?? null,
            buybox_is_fba: bb?.IsFulfilledByAmazon ?? null,
            offers_count: offersCount, lowest_landed: lowest,
            ...(leve ? {} : {
              competitive_price: refByAsin.get(asin)?.competitive ?? null,
              was_price: refByAsin.get(asin)?.was ?? null,
              foep_price: (foepBySku.get(sku) ?? foepBySku.get(byAsin.get(asin)![0]))?.price ?? null,
              foep_status: (foepBySku.get(sku) ?? foepBySku.get(byAsin.get(asin)![0]))?.status ?? null,
            }),
            fetched_at: new Date().toISOString(),
            raw: { buybox: bb, mine, summary: p.Summary },
          };
          const { error } = await db().from("sku_pricing").upsert(row, { onConflict: "tenant_id,seller_sku" });
          if (error) throw new Error(`upsert sku_pricing: ${error.message}`);
          addRows(1);
        }
      }
    }
}
