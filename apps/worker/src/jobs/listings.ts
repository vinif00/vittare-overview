/**
 * Mapa SKU ↔ ASIN ↔ EAN ↔ produto interno.
 * 1. GET_MERCHANT_LISTINGS_ALL_DATA (TSV) → seller-sku, asin1, item-name, fulfillment-channel, status
 * 2. Catalog Items API (identifiers + summaries) → EAN, imagem, marca por ASIN
 * 3. Cruza EAN com v_products → product_id
 * Docs: https://developer-docs.amazon.com/sp-api/docs/catalog-items-api-v2022-04-01-reference
 */
import { fetchReport, parseTsv } from "../spapi/reports.js";
import { spRequest, marketplaceId } from "../spapi/client.js";
import { db } from "../lib/supabase.js";
import { env } from "../lib/env.js";
import { runJob } from "../lib/syncRun.js";
import { chunk } from "../lib/util.js";
import { log } from "../lib/logger.js";
import { lerAnuncioProprio } from "../lib/ownListing.js";

interface CatalogItem {
  asin: string;
  identifiers?: { marketplaceId: string; identifiers: { identifierType: string; identifier: string }[] }[];
  images?: { marketplaceId: string; images: { variant: string; link: string; height: number; width: number }[] }[];
  summaries?: { marketplaceId: string; brand?: string; manufacturer?: string }[];
}
interface CatalogSearch { items: CatalogItem[] }

export async function syncListings() {
  return runJob("listings", async ({ addRows }) => {
    const tenantId = env().TENANT_ID;
    const text = await fetchReport("GET_MERCHANT_LISTINGS_ALL_DATA");
    const listings = parseTsv(text);

    const rows = listings
      .filter((l) => l["seller-sku"])
      .map((l) => ({
        tenant_id: tenantId, seller_sku: l["seller-sku"], asin: l["asin1"] || null, title: l["item-name"] || null,
        fulfillment_channel: l["fulfillment-channel"]?.toUpperCase().includes("AMAZON") ? "AFN" : "MFN",
        status: l["status"] || null, price: l["price"] ? Number(String(l["price"]).replace(",", ".")) || null : null, updated_at: new Date().toISOString(),
      }));
    for (const part of chunk(rows, 500)) {
      const { error } = await db().from("sku_map").upsert(part, { onConflict: "tenant_id,seller_sku", ignoreDuplicates: false });
      if (error) throw new Error(`upsert sku_map: ${error.message}`);
    }
    addRows(rows.length);

    // Identificadores via Catalog Items (até 20 ASINs por chamada). Um ASIN pode ter vários EAN/UPC/GTIN
    // (ex.: EAN do fabricante + EAN da Amazon) — guardamos todos e escolhemos o que bate com a NF-e.
    const asins = [...new Set(rows.map((r) => r.asin).filter((a): a is string => !!a))];
    const cat = await buscarCatalogo(asins);
    const idsByAsin = cat.ids;
    const imageByAsin = cat.image;
    const brandByAsin = cat.brand;
    let failedBatches = cat.failedBatches;
    if (failedBatches) log.warn({ failedBatches }, "catalog: lotes com falha — SKUs desses lotes ficam sem EAN até a próxima execução");

    // Cruza com produtos internos. Normaliza GTIN-14 com zero à esquerda ("07898..." ≡ "7898...").
    const norm = (v: string) => v.replace(/\D/g, "").replace(/^0+/, "");
    const { data: products } = await db().from("v_products").select("product_id, ean").eq("tenant_id", tenantId);
    const productByEan = new Map((products ?? []).filter((p) => p.ean).map((p) => [norm(String(p.ean)), p.product_id]));

    // Imagem e marca (sempre atualizam; não dependem de vínculo com a nota)
    let withImage = 0, withBrand = 0;
    for (const r of rows) {
      const image_url = r.asin ? imageByAsin.get(r.asin) : undefined;
      const brand = r.asin ? brandByAsin.get(r.asin) : undefined;
      if (!image_url && !brand) continue;
      if (image_url) withImage++;
      if (brand) withBrand++;
      await db().from("sku_map").update({ ...(image_url ? { image_url } : {}), ...(brand ? { brand } : {}) })
        .eq("tenant_id", tenantId).eq("seller_sku", r.seller_sku);
    }

    let linked = 0, withEan = 0;
    for (const r of rows) {
      const ids = r.asin ? idsByAsin.get(r.asin) : undefined;
      if (!ids?.length) continue;
      withEan++;
      const match = ids.find((id) => productByEan.has(norm(id)));
      const ean = match ?? ids[0];
      const product_id = match ? productByEan.get(norm(match))! : null;
      if (product_id) linked++;
      // Não sobrescreve vínculo manual feito no site (product_id já preenchido)
      const patch = product_id ? { ean, product_id } : { ean };
      await db().from("sku_map").update(patch).eq("tenant_id", tenantId).eq("seller_sku", r.seller_sku).is("product_id", null);
    }
    log.info({ listings: rows.length, withEan, withImage, withBrand, linked, failedBatches }, "listings mapped");

    // Anúncio encerrado some do relatório, mas o ASIN continua no catálogo da Amazon. O `orders`
    // cria a linha em sku_map sem brand (seed). Completa aqui, mesma API, sem deduzir do título.
    const { data: semMarca } = await db().from("sku_map")
      .select("seller_sku, asin, ean, product_id")
      .eq("tenant_id", tenantId)
      .is("brand", null)
      .not("asin", "is", null);
    const asinsOrfaos = [...new Set((semMarca ?? []).map((s) => s.asin).filter((a): a is string => !!a))]
      .filter((a) => !brandByAsin.has(a));
    if (asinsOrfaos.length) {
      const extra = await buscarCatalogo(asinsOrfaos);
      failedBatches += extra.failedBatches;
      for (const [a, v] of extra.brand) brandByAsin.set(a, v);
      for (const [a, v] of extra.image) imageByAsin.set(a, v);
      for (const [a, v] of extra.ids) idsByAsin.set(a, v);
      log.info({ asins: asinsOrfaos.length, failed: extra.failedBatches }, "listings: catálogo de SKUs sem anúncio");
    }
    let orfaosMarca = 0;
    for (const s of semMarca ?? []) {
      if (!s.asin) continue;
      const brand = brandByAsin.get(s.asin);
      const image_url = imageByAsin.get(s.asin);
      const patch: Record<string, string> = {};
      if (brand) { patch.brand = brand; orfaosMarca++; }
      if (image_url) patch.image_url = image_url;
      if (!s.ean) {
        const ids = idsByAsin.get(s.asin);
        if (ids?.length) {
          const match = ids.find((id) => productByEan.has(norm(id)));
          patch.ean = match ?? ids[0];
          if (match && !s.product_id) patch.product_id = productByEan.get(norm(match))!;
        }
      }
      if (!Object.keys(patch).length) continue;
      await db().from("sku_map").update(patch)
        .eq("tenant_id", tenantId).eq("seller_sku", s.seller_sku);
    }
    if (orfaosMarca) log.info({ orfaosMarca }, "listings: marca preenchida em SKU sem anúncio ativo");

    await marcarAnuncioProprio(tenantId, rows.map((r) => r.seller_sku));
  });
}

/** Tag de anúncio próprio. SKU marcado à mão na tela (source=manual) não é sobrescrito. */
async function marcarAnuncioProprio(tenantId: string, skus: string[]) {
  const { data: atuais } = await db().from("sku_map")
    .select("seller_sku, own_listing_source")
    .eq("tenant_id", tenantId)
    .in("seller_sku", skus);
  const manual = new Set((atuais ?? []).filter((r) => r.own_listing_source === "manual").map((r) => r.seller_sku));
  let proprios = 0, falhas = 0;
  for (const sku of skus) {
    if (manual.has(sku)) continue;
    try {
      const own = await lerAnuncioProprio(sku);
      if (own) proprios++;
      await db().from("sku_map").update({
        own_listing: own, own_listing_checked_at: new Date().toISOString(),
      }).eq("tenant_id", tenantId).eq("seller_sku", sku).eq("own_listing_source", "auto");
    } catch (err) {
      falhas++;
      log.warn({ sku, err: String(err) }, "listings: leitura de anúncio próprio falhou");
    }
  }
  log.info({ skus: skus.length, proprios, manuais: manual.size, falhas }, "listings: anúncio próprio");
}

type CatalogMaps = {
  ids: Map<string, string[]>;
  image: Map<string, string>;
  brand: Map<string, string>;
  failedBatches: number;
};

/** `summaries` traz `brand` — única fonte confiável (não deduzir do título). Vale para ASIN ativo ou encerrado. */
async function buscarCatalogo(asins: string[]): Promise<CatalogMaps> {
  const ids = new Map<string, string[]>();
  const image = new Map<string, string>();
  const brand = new Map<string, string>();
  let failedBatches = 0;
  for (const part of chunk(asins, 20)) {
    try {
      const res = await spRequest<CatalogSearch>({
        op: "searchCatalogItems", path: "/catalog/2022-04-01/items",
        query: {
          marketplaceIds: marketplaceId(), identifiersType: "ASIN",
          identifiers: part.join(","), includedData: "identifiers,images,summaries", pageSize: 20,
        },
      });
      for (const it of res.items ?? []) {
        const raw = it.identifiers?.flatMap((m) => m.identifiers) ?? [];
        const pref = (t: string) => raw.filter((i) => i.identifierType === t).map((i) => i.identifier);
        const list = [...pref("EAN"), ...pref("GTIN"), ...pref("UPC")].filter(Boolean);
        if (list.length) ids.set(it.asin, [...new Set(list)]);
        const imgs = it.images?.flatMap((m) => m.images) ?? [];
        const main = imgs.find((i) => i.variant === "MAIN") ?? imgs[0];
        if (main?.link) image.set(it.asin, main.link);
        const sum = it.summaries?.find((x) => x.marketplaceId === marketplaceId()) ?? it.summaries?.[0];
        const marca = sum?.brand ?? sum?.manufacturer;
        if (marca) brand.set(it.asin, marca);
      }
    } catch (e) {
      failedBatches++;
      log.warn({ e: String(e), asins: part }, "catalog lookup failed for batch");
    }
  }
  return { ids, image, brand, failedBatches };
}
