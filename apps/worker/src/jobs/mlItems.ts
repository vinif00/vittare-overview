/**
 * Anúncios do Mercado Livre → `ml_items`.
 *
 * É o equivalente ao `listings` da Amazon, mas o mapa SKU→produto mora no próprio `ml_items`
 * (o canal é apartado; `sku_map` é da Amazon e não é tocado).
 *
 * Uma linha por (item, variação). Anúncio sem variação usa variation_id = ''.
 * O vínculo com o custo sai do GTIN do anúncio cruzado com `v_products.ean`; quando o anúncio
 * não tem GTIN, fica para o vínculo manual na tela de configurações do ML (não sobrescrevemos).
 *
 * Docs: https://developers.mercadolivre.com.br/pt_br/itens-e-buscas
 */
import { mlRequest } from "../meli/client.js";
import { db } from "../lib/supabase.js";
import { env } from "../lib/env.js";
import { runJob } from "../lib/syncRun.js";
import { chunk } from "../lib/util.js";
import { log } from "../lib/logger.js";

interface Attr { id: string; value_name?: string | null }
interface Variation {
  id: number;
  seller_sku?: string | null;
  inventory_id?: string | null;
  available_quantity?: number;
  sold_quantity?: number;
  price?: number;
  attributes?: Attr[];
  attribute_combinations?: Attr[];
}
interface MlItem {
  id: string;
  title: string;
  status: string;
  sub_status?: string[];
  price: number | null;
  base_price: number | null;
  available_quantity: number | null;
  sold_quantity: number | null;
  inventory_id: string | null;
  listing_type_id: string | null;
  condition: string | null;
  catalog_product_id: string | null;
  permalink: string | null;
  thumbnail: string | null;
  seller_custom_field?: string | null;
  attributes?: Attr[];
  variations?: Variation[];
  shipping?: { logistic_type?: string | null };
}

const STATUSES = ["active", "paused", "closed"] as const;

/** Lista os ids de anúncios do vendedor. `scan` evita o teto de 1000 do offset. */
async function listItemIds(seller: string): Promise<string[]> {
  const ids: string[] = [];
  for (const status of STATUSES) {
    let scrollId: string | undefined;
    for (;;) {
      const page = await mlRequest<{ results?: string[]; scroll_id?: string }>({
        path: `/users/${seller}/items/search`,
        query: { status, search_type: "scan", limit: 100, scroll_id: scrollId },
      });
      const rows = page.results ?? [];
      ids.push(...rows);
      scrollId = page.scroll_id;
      if (!rows.length || !scrollId) break;
    }
  }
  return [...new Set(ids)];
}

const attrOf = (attrs: Attr[] | undefined, id: string) => attrs?.find((a) => a.id === id)?.value_name ?? null;
const norm = (v: string) => v.replace(/\D/g, "").replace(/^0+/, "");

export async function syncMlItems() {
  return runJob("ml_items", async ({ addRows }) => {
    const tenantId = env().TENANT_ID;
    const seller = env().ML_USER_ID;
    if (!seller) throw new Error("ML_USER_ID não configurado (rode `npm run ml:auth`).");

    const ids = await listItemIds(seller);
    log.info({ anuncios: ids.length }, "ml_items: anúncios encontrados");

    const now = new Date().toISOString();
    const rows: Record<string, unknown>[] = [];
    const gtinByKey = new Map<string, string>();

    for (const part of chunk(ids, 20)) {
      const batch = await mlRequest<{ code: number; body: MlItem }[]>({ path: "/items", query: { ids: part.join(",") } });
      for (const entry of batch) {
        const it = entry.body;
        if (!it?.id) continue;
        const base = {
          tenant_id: tenantId,
          item_id: it.id,
          title: it.title ?? null,
          status: it.status ?? null,
          sub_status: it.sub_status?.join(",") || null,
          listing_type_id: it.listing_type_id ?? null,
          logistic_type: it.shipping?.logistic_type ?? null,
          condition: it.condition ?? null,
          catalog_product_id: it.catalog_product_id ?? null,
          permalink: it.permalink ?? null,
          thumbnail: it.thumbnail?.replace(/^http:/, "https:") ?? null,
          raw: it as unknown,
          synced_at: now,
        };

        if (it.variations?.length) {
          for (const v of it.variations) {
            const key = `${it.id}|${v.id}`;
            const gtin = attrOf(v.attributes, "GTIN") ?? attrOf(it.attributes, "GTIN");
            if (gtin) gtinByKey.set(key, gtin);
            rows.push({
              ...base,
              variation_id: String(v.id),
              seller_sku: v.seller_sku ?? attrOf(v.attributes, "SELLER_SKU") ?? it.seller_custom_field ?? null,
              inventory_id: v.inventory_id ?? null,
              price: v.price ?? it.price ?? null,
              base_price: it.base_price ?? null,
              available_quantity: v.available_quantity ?? null,
              sold_quantity: v.sold_quantity ?? null,
            });
          }
        } else {
          const gtin = attrOf(it.attributes, "GTIN");
          if (gtin) gtinByKey.set(`${it.id}|`, gtin);
          rows.push({
            ...base,
            variation_id: "",
            seller_sku: attrOf(it.attributes, "SELLER_SKU") ?? it.seller_custom_field ?? null,
            inventory_id: it.inventory_id ?? null,
            price: it.price ?? null,
            base_price: it.base_price ?? null,
            available_quantity: it.available_quantity ?? null,
            sold_quantity: it.sold_quantity ?? null,
          });
        }
      }
    }

    for (const part of chunk(rows, 200)) {
      const { error } = await db().from("ml_items").upsert(part, { onConflict: "tenant_id,item_id,variation_id" });
      if (error) throw new Error(`upsert ml_items: ${error.message}`);
    }
    addRows(rows.length);

    // Vínculo com o produto interno (EAN da NF-e). Não sobrescreve vínculo já existente —
    // a tela de configurações do ML permite corrigir na mão, e isso tem prioridade.
    const { data: products } = await db().from("v_products").select("product_id, ean").eq("tenant_id", tenantId);
    const productByEan = new Map((products ?? []).filter((p) => p.ean).map((p) => [norm(String(p.ean)), p.product_id]));

    let linked = 0;
    for (const [key, gtin] of gtinByKey) {
      const productId = productByEan.get(norm(gtin));
      if (!productId) continue;
      const [itemId, variationId] = key.split("|");
      const { error, count } = await db()
        .from("ml_items")
        .update({ product_id: productId }, { count: "exact" })
        .eq("tenant_id", tenantId).eq("item_id", itemId).eq("variation_id", variationId)
        .is("product_id", null);
      if (error) log.warn({ itemId, err: error.message }, "ml_items: falha ao vincular produto");
      else linked += count ?? 0;
    }

    const semSku = rows.filter((r) => !r.seller_sku).length;
    const comGtin = gtinByKey.size;
    log.info({ linhas: rows.length, comGtin, vinculados: linked, semSku }, "ml_items: fim");
  });
}
