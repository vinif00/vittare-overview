"use server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";

/**
 * Altera o preço de um SKU na Amazon via worker (POST /price → Listings Items API).
 * O site nunca chama a Amazon diretamente (decisão de arquitetura).
 */
export async function setSkuPrice(formData: FormData): Promise<void> {
  const sb = await createClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;
  const sku = String(formData.get("seller_sku") ?? "");
  const price = Number(String(formData.get("price") ?? "").replace(/\./g, "").replace(",", "."));
  const reason = String(formData.get("reason") ?? "manual");
  const url = process.env.WORKER_URL, secret = process.env.SYNC_SECRET;
  if (!sku || !(price > 0) || !url || !secret || url.includes("PLACEHOLDER")) return;
  try {
    await fetch(`${url}/price`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-sync-secret": secret },
      body: JSON.stringify({ sku, price, reason, requestedBy: user.email }),
    });
  } catch { /* o resultado fica em price_changes; a tela mostra o último status */ }

  // NÃO refrescar `mv_sku_pricing` aqui, por mais tentador que pareça depois da 0033.
  // A Amazon responde ACCEPTED e só aplica o preço minutos depois; quem lê o preço novo é o job
  // `pricing`, de hora em hora. Um refresh agora custaria ~8 s de espera para devolver exatamente
  // o mesmo preço. Quem comunica a mudança é `price_changes`, que o PricingTable já mostra como
  // "aceito pela Amazon, aguardando confirmação" — e essa mensagem não depende do cache.
  revalidatePath("/produtos");
}
