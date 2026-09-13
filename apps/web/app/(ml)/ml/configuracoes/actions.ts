"use server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";

// AÃ§Ãµes do canal Mercado Livre. Escrevem sÃ³ em ml_settings/ml_items e refrescam o cache do ML;
// nada aqui toca em settings, sku_map ou o dashboard da Amazon.

/**
 * Pede ao worker para recalcular o cache do ML, sem esperar â€” mesmo motivo do canal Amazon
 * (ver apps/web/app/(app)/configuracoes/actions.ts): desde a 0026 o refresh executa de verdade e
 * leva ~1 min, porque reconstrÃ³i a fila FIFO, que Ã© compartilhada pelos dois canais.
 */
async function pedirRefreshMl(sb: Awaited<ReturnType<typeof createClient>>) {
  const url = process.env.WORKER_URL, secret = process.env.SYNC_SECRET;
  if (!url || !secret || url.includes("PLACEHOLDER")) { await sb.rpc("refresh_ml_dashboard"); return; }
  await fetch(`${url}/refresh?canal=ml`, { method: "POST", headers: { "x-sync-secret": secret } }).catch(() => {});
}

export async function saveMlSettings(formData: FormData) {
  const sb = await createClient();
  const cm = String(formData.get("cost_method") ?? "stock");
  const patch = {
    cost_method: (["stock", "avg", "last"].includes(cm) ? cm : "stock") as "stock" | "avg" | "last",
    tax_pct: Number(String(formData.get("tax_pct") ?? "0").replace(",", ".")) / 100,
    lead_time_days: Number(formData.get("lead_time_days") ?? 30),
    coverage_target_days: Number(formData.get("coverage_target_days") ?? 45),
    stock_alert_days: Number(formData.get("stock_alert_days") ?? 14),
    updated_at: new Date().toISOString(),
  };
  await sb.from("ml_settings").update(patch).not("tenant_id", "is", null);
  await pedirRefreshMl(sb);
  revalidatePath("/ml");
  revalidatePath("/ml/configuracoes");
}

export async function linkMlItem(formData: FormData) {
  const sb = await createClient();
  const item_id = String(formData.get("item_id"));
  const variation_id = String(formData.get("variation_id") ?? "");
  const product_id = String(formData.get("product_id") ?? "") || null;
  const upsRaw = Number(String(formData.get("units_per_sku") ?? "1").replace(",", "."));
  const units_per_sku = Number.isFinite(upsRaw) && upsRaw > 0 ? upsRaw : 1;

  await sb.from("ml_items")
    .update({ product_id, units_per_sku, synced_at: new Date().toISOString() })
    .eq("item_id", item_id).eq("variation_id", variation_id);
  await pedirRefreshMl(sb);
  revalidatePath("/ml/configuracoes");
  revalidatePath("/ml/anuncios");
  revalidatePath("/ml");
}

export async function syncMlNow(formData: FormData) {
  const job = String(formData.get("job") ?? "ml_orders");
  if (!job.startsWith("ml_")) return;                     // esta tela sÃ³ dispara jobs do ML
  const sb = await createClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;

  const { data: last } = await sb.from("sync_runs").select("started_at").like("job", "ml_%")
    .order("started_at", { ascending: false }).limit(1).maybeSingle();
  if (last && Date.now() - new Date(last.started_at).getTime() < 5 * 60_000) {
    revalidatePath("/ml/configuracoes"); return;
  }
  const url = process.env.WORKER_URL, secret = process.env.SYNC_SECRET;
  if (!url || !secret || url.includes("PLACEHOLDER")) return;
  await fetch(`${url}/sync?job=${encodeURIComponent(job)}`, { method: "POST", headers: { "x-sync-secret": secret } }).catch(() => {});
  revalidatePath("/ml/configuracoes");
}
