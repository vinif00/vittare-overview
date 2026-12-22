/**
 * Anúncio próprio: o listing traz o conteúdo (título e bullets).
 * Oferta em catálogo de outro vendedor só traz atributos de oferta.
 */
import { spRequest, marketplaceId } from "../spapi/client.js";
import { env } from "./env.js";

interface ListingAttrs { attributes?: Record<string, unknown> }

export function listingProprio(attributes: Record<string, unknown> | undefined): boolean {
  if (!attributes) return false;
  return "item_name" in attributes && "bullet_point" in attributes;
}

export async function lerAnuncioProprio(sellerSku: string): Promise<boolean> {
  const e = env();
  const path = `/listings/2021-08-01/items/${encodeURIComponent(e.SPAPI_SELLER_ID)}/${encodeURIComponent(sellerSku)}`;
  const r = await spRequest<ListingAttrs>({
    op: "getListingsItem",
    path,
    query: { marketplaceIds: marketplaceId(), includedData: "attributes" },
  });
  return listingProprio(r.attributes);
}
