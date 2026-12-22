"use server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";

function parsePrice(raw: FormDataEntryValue | null): number {
  const t = String(raw ?? "").trim();
  if (!t) return NaN;
  if (t.includes(",")) return Number(t.replace(/\./g, "").replace(",", "."));
  return Number(t);
}

async function pedirWorker() {
  const url = process.env.WORKER_URL, secret = process.env.SYNC_SECRET;
  if (!url || !secret || url.includes("PLACEHOLDER")) return;
  await fetch(`${url}/sync?job=ab_test`, { method: "POST", headers: { "x-sync-secret": secret } }).catch(() => {});
}

export async function criarTesteAb(formData: FormData): Promise<void> {
  const sb = await createClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;

  const seller_sku = String(formData.get("seller_sku") ?? "").trim();
  const duration_days = Number(formData.get("duration_days"));
  const price_a = parsePrice(formData.get("price_a"));
  const price_b = parsePrice(formData.get("price_b"));
  const note = String(formData.get("note") ?? "").trim() || null;
  if (!seller_sku || !(duration_days >= 2 && duration_days <= 60) || !(price_a > 0) || !(price_b > 0) || price_a === price_b) return;

  const { data: sku } = await sb.from("sku_map")
    .select("tenant_id, asin, own_listing, status")
    .eq("seller_sku", seller_sku).maybeSingle();
  if (!sku?.own_listing || sku.status !== "Active") return;

  const { error } = await sb.from("ab_tests").insert({
    tenant_id: sku.tenant_id,
    seller_sku,
    asin: sku.asin,
    duration_days,
    price_a: Math.round(price_a * 100) / 100,
    price_b: Math.round(price_b * 100) / 100,
    note,
    status: "queued",
  });
  if (error) console.error("criarTesteAb falhou:", error.message);
  else await pedirWorker();
  revalidatePath("/teste-ab");
}

export async function acaoTesteAb(formData: FormData): Promise<void> {
  const sb = await createClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;
  const id = Number(formData.get("id"));
  const action = String(formData.get("action") ?? "");
  if (!id || !["pause", "resume", "cancel"].includes(action)) return;
  await sb.from("ab_tests").update({ requested_action: action, updated_at: new Date().toISOString() }).eq("id", id);
  await pedirWorker();
  revalidatePath("/teste-ab");
}

export async function aplicarVencedorAb(formData: FormData): Promise<void> {
  const sb = await createClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;
  const id = Number(formData.get("id"));
  const winner = String(formData.get("winner") ?? "");
  if (!id || !["a", "b", "original"].includes(winner)) return;

  const { data: teste } = await sb.from("ab_tests")
    .select("seller_sku, price_a, price_b, original_price, status")
    .eq("id", id).maybeSingle();
  if (!teste || (teste.status !== "done" && teste.status !== "cancelled" && teste.status !== "paused")) return;

  const price = winner === "a" ? Number(teste.price_a) : winner === "b" ? Number(teste.price_b) : Number(teste.original_price);
  if (!(price > 0)) return;

  const url = process.env.WORKER_URL, secret = process.env.SYNC_SECRET;
  if (url && secret && !url.includes("PLACEHOLDER")) {
    await fetch(`${url}/price`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-sync-secret": secret },
      body: JSON.stringify({ sku: teste.seller_sku, price, reason: `teste A/B #${id}: aplicar ${winner}`, requestedBy: user.email }),
    }).catch(() => {});
  }
  await sb.from("ab_tests").update({
    winner, applied_price: price, updated_at: new Date().toISOString(),
  }).eq("id", id);
  revalidatePath("/teste-ab");
  revalidatePath("/produtos");
}

export async function marcarAnuncioProprio(formData: FormData): Promise<void> {
  const sb = await createClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;
  const seller_sku = String(formData.get("seller_sku") ?? "").trim();
  const modo = String(formData.get("modo") ?? "");
  if (!seller_sku || !["proprio", "catalogo", "auto"].includes(modo)) return;

  const patch = modo === "auto"
    ? { own_listing_source: "auto", updated_at: new Date().toISOString() }
    : { own_listing: modo === "proprio", own_listing_source: "manual", updated_at: new Date().toISOString() };
  await sb.from("sku_map").update(patch).eq("seller_sku", seller_sku);
  revalidatePath("/teste-ab");
}
