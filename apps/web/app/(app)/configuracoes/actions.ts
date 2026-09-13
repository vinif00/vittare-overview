"use server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";

/**
 * Pede ao worker para recalcular os caches, sem esperar.
 *
 * Antes, estas actions chamavam `refresh_dashboard()` direto pelo PostgREST. Enquanto a função
 * estourava o statement timeout de 8 s (até a migration 0026) isso parecia instantâneo — mas o
 * cache nunca atualizava. Com a 0026 a função passou a executar de verdade: reconstruir a fila
 * FIFO dos dois canais e a matview de margem leva ~1 min, e vincular uma dúzia de SKUs virava
 * uma dúzia de minutos de espera, com a Vercel matando a server action no meio.
 *
 * O worker não tem limite de HTTP e já coalesce vários pedidos seguidos num refresh só.
 * Se o WORKER_URL não estiver configurado, cai no RPC direto (dev sem worker no ar).
 */
async function pedirRefresh(sb: Awaited<ReturnType<typeof createClient>>, canal: "amazon" | "ml" = "amazon") {
  const url = process.env.WORKER_URL, secret = process.env.SYNC_SECRET;
  if (!url || !secret || url.includes("PLACEHOLDER")) { await sb.rpc("refresh_dashboard"); return; }
  await fetch(`${url}/refresh?canal=${canal}`, { method: "POST", headers: { "x-sync-secret": secret } }).catch(() => {});
}

export async function saveSettings(formData: FormData) {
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
  // RLS restringe ao tenant do usuário; sem filtro extra necessário
  await sb.from("settings").update(patch).not("tenant_id", "is", null);
  await pedirRefresh(sb); // recalcula custo/margem materializados, em background no worker
  revalidatePath("/");
  revalidatePath("/configuracoes");
}

export async function linkSku(formData: FormData) {
  const sb = await createClient();
  const seller_sku = String(formData.get("seller_sku"));
  const product_id = String(formData.get("product_id") ?? "") || null;
  const ean = String(formData.get("ean") ?? "") || null;
  const upsRaw = Number(String(formData.get("units_per_sku") ?? "1").replace(",", "."));
  const units_per_sku = Number.isFinite(upsRaw) && upsRaw > 0 ? upsRaw : 1;
  await sb.from("sku_map").update({ product_id, ean, units_per_sku, updated_at: new Date().toISOString() }).eq("seller_sku", seller_sku);
  await pedirRefresh(sb);
  revalidatePath("/configuracoes");
  revalidatePath("/produtos");
}

export async function syncNow(formData: FormData) {
  const job = String(formData.get("job") ?? "all");
  const sb = await createClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;
  // Trava: no máximo 1 disparo a cada 15 min (checa sync_runs)
  const { data: last } = await sb.from("sync_runs").select("started_at").order("started_at", { ascending: false }).limit(1).maybeSingle();
  if (last && Date.now() - new Date(last.started_at).getTime() < 15 * 60_000) {
    revalidatePath("/configuracoes"); return;
  }
  const url = process.env.WORKER_URL, secret = process.env.SYNC_SECRET;
  if (!url || !secret || url.includes("PLACEHOLDER")) return;
  await fetch(`${url}/sync?job=${encodeURIComponent(job)}`, { method: "POST", headers: { "x-sync-secret": secret } }).catch(() => {});
  revalidatePath("/configuracoes");
}
