"use server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";

// Ações do canal Mercado Livre. Escrevem só em ml_settings/ml_items e chamam refresh_ml_dashboard();
// nada aqui toca em settings, sku_map ou refresh_dashboard() (que são da Amazon).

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
  await sb.rpc("refresh_ml_dashboard");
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
  await sb.rpc("refresh_ml_dashboard");
  revalidatePath("/ml/configuracoes");
  revalidatePath("/ml/anuncios");
  revalidatePath("/ml");
}

export async function syncMlNow(formData: FormData) {
  const job = String(formData.get("job") ?? "ml_orders");
  if (!job.startsWith("ml_")) return;                     // esta tela só dispara jobs do ML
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
