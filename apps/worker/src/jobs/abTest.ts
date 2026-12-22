/**
 * Teste A/B de preço (migration 0088). Roda a cada 1 min.
 *
 * Metade da duração no preço A, metade no preço B. No fim devolve o preço original.
 * Pausa se o anúncio some, o estoque zera, o preço muda por fora, ou o SKU entra
 * no ciclo de preço / Kelogel. Sem teste aberto, sai sem gravar sync_runs.
 */
import { db } from "../lib/supabase.js";
import { env } from "../lib/env.js";
import { log } from "../lib/logger.js";
import { runJob } from "../lib/syncRun.js";
import { setPrice } from "../lib/pricing.js";

interface Teste {
  id: number;
  tenant_id: string;
  seller_sku: string;
  asin: string | null;
  duration_days: number;
  price_a: number;
  price_b: number;
  original_price: number | null;
  status: string;
  phase_a_started_at: string | null;
  phase_b_started_at: string | null;
  last_set_price: number | null;
  last_set_at: string | null;
  requested_action: string | null;
}

const ABERTOS = ["queued", "running_a", "running_b", "paused"];
const minutos = (iso: string | null) => iso ? (Date.now() - new Date(iso).getTime()) / 60_000 : Infinity;
const perto = (a: number, b: number) => Math.abs(a - b) < 0.015;

export async function syncAbTest() {
  const tenantId = env().TENANT_ID;
  const { data, error } = await db().from("ab_tests").select("*")
    .eq("tenant_id", tenantId).in("status", ABERTOS);
  if (error || !data?.length) return;

  return runJob("ab_test", async ({ addRows }) => {
    for (const t of data as Teste[]) {
      try { await passo(t); addRows(1); }
      catch (err) { log.error({ id: t.id, sku: t.seller_sku, err: String(err) }, "ab_test: passo falhou"); throw err; }
    }
  });
}

async function passo(t: Teste) {
  const tenantId = t.tenant_id;
  const sku = t.seller_sku;
  const salvar = (patch: Record<string, unknown>) =>
    db().from("ab_tests").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", t.id);
  const evento = (event: string, status: string, extra: { set_price?: number; note?: string } = {}) =>
    db().from("ab_test_events").insert({
      tenant_id: tenantId, test_id: t.id, event, status,
      set_price: extra.set_price ?? null, note: extra.note ?? null,
    });

  if (t.requested_action === "cancel") return encerrar(t, "cancelled", "cancelado na tela", true);
  if (t.requested_action === "pause" && t.status !== "paused") {
    await restaurar(t);
    await salvar({ status: "paused", paused_reason: "pausado na tela", requested_action: null });
    await evento("pause", "paused", { note: "pausado na tela" });
    return;
  }
  if (t.requested_action === "resume" && t.status === "paused") {
    await salvar({ status: t.phase_b_started_at ? "running_b" : t.phase_a_started_at ? "running_a" : "queued", paused_reason: null, requested_action: null });
    await evento("resume", t.phase_b_started_at ? "running_b" : t.phase_a_started_at ? "running_a" : "queued");
    t = { ...t, status: t.phase_b_started_at ? "running_b" : t.phase_a_started_at ? "running_a" : "queued", requested_action: null };
  } else if (t.requested_action) {
    await salvar({ requested_action: null });
  }

  if (t.status === "paused") return;

  const conflito = await conflitoSku(tenantId, sku);
  if (conflito) return pausar(t, conflito, t.status !== "queued");

  const { data: mapa } = await db().from("sku_map")
    .select("own_listing, status, price, asin")
    .eq("tenant_id", tenantId).eq("seller_sku", sku).maybeSingle();
  if (!mapa?.own_listing) return pausar(t, "SKU sem a tag de anúncio próprio.", t.status !== "queued");
  if (mapa.status !== "Active") return pausar(t, `Anúncio ${mapa.status ?? "sem status"}.`, t.status !== "queued");

  const { data: oferta } = await db().from("sku_pricing").select("my_price").eq("tenant_id", tenantId).eq("seller_sku", sku).maybeSingle();
  const atual = oferta?.my_price != null ? Number(oferta.my_price) : mapa.price != null ? Number(mapa.price) : null;

  const { data: estoque } = await db().from("v_stock_coverage").select("fulfillable_qty, stock_total")
    .eq("tenant_id", tenantId).eq("seller_sku", sku).maybeSingle();
  const disponivel = estoque?.fulfillable_qty ?? estoque?.stock_total ?? null;
  if (disponivel != null && Number(disponivel) <= 0) return pausar(t, "Sem estoque disponível.", t.status !== "queued");

  if (t.status === "queued") {
    if (atual == null || !(atual > 0)) return pausar(t, "Sem preço atual para guardar como original.", false);
    const alvo = Number(t.price_a);
    if (!perto(atual, alvo)) {
      const r = await setPrice(sku, alvo, { reason: `teste A/B #${t.id}: preço A`, requestedBy: "ab_test", resync: false });
      if (r.status !== "ACCEPTED") return pausar(t, `Amazon recusou o preço A: ${(r.issues ?? []).map((i) => i.message).join("; ")}`, false);
    }
    const agora = new Date().toISOString();
    await salvar({
      status: "running_a", original_price: atual, asin: t.asin ?? mapa.asin,
      phase_a_started_at: agora, last_set_price: alvo, last_set_at: agora, paused_reason: null,
    });
    await evento("start_a", "running_a", { set_price: alvo, note: `original ${atual}` });
    return;
  }

  if (t.last_set_price != null && atual != null && !perto(atual, Number(t.last_set_price))) {
    if (minutos(t.last_set_at) < 20) return;
    return pausar(t, `Preço na Amazon (${atual}) diferente do último enviado (${t.last_set_price}).`, false);
  }

  const inicio = t.phase_a_started_at ? new Date(t.phase_a_started_at).getTime() : Date.now();
  const metade = t.duration_days * 86_400_000 / 2;
  const fim = t.duration_days * 86_400_000;

  if (t.status === "running_a" && Date.now() >= inicio + metade) {
    const alvo = Number(t.price_b);
    if (atual == null || !perto(atual, alvo)) {
      const r = await setPrice(sku, alvo, { reason: `teste A/B #${t.id}: preço B`, requestedBy: "ab_test", resync: false });
      if (r.status !== "ACCEPTED") return pausar(t, `Amazon recusou o preço B: ${(r.issues ?? []).map((i) => i.message).join("; ")}`, true);
    }
    const agora = new Date().toISOString();
    await salvar({ status: "running_b", phase_b_started_at: agora, last_set_price: alvo, last_set_at: agora });
    await evento("start_b", "running_b", { set_price: alvo });
    return;
  }

  if ((t.status === "running_a" || t.status === "running_b") && Date.now() >= inicio + fim) {
    await encerrar(t, "done", "fim da duração", true);
  }
}

async function conflitoSku(tenantId: string, sku: string): Promise<string | null> {
  const { data: ciclo } = await db().from("price_cycles").select("enabled, phase")
    .eq("tenant_id", tenantId).eq("seller_sku", sku).maybeSingle();
  if (ciclo?.enabled && ciclo.phase !== "paused" && ciclo.phase !== "done") return "Ciclo de preço ativo neste SKU.";
  const { data: kel } = await db().from("kelogel_dips").select("enabled")
    .eq("tenant_id", tenantId).eq("seller_sku", sku).maybeSingle();
  if (kel?.enabled) return "Ciclo Kelogel ativo neste SKU.";
  return null;
}

async function pausar(t: Teste, motivo: string, restaurarPreco: boolean) {
  if (restaurarPreco) await restaurar(t);
  await db().from("ab_tests").update({
    status: "paused", paused_reason: motivo, requested_action: null, updated_at: new Date().toISOString(),
  }).eq("id", t.id);
  await db().from("ab_test_events").insert({
    tenant_id: t.tenant_id, test_id: t.id, event: "pause", status: "paused", note: motivo,
  });
  log.warn({ id: t.id, sku: t.seller_sku, motivo }, "ab_test pausado");
}

async function restaurar(t: Teste) {
  if (t.original_price == null) return;
  const original = Number(t.original_price);
  const { data: oferta } = await db().from("sku_pricing").select("my_price")
    .eq("tenant_id", t.tenant_id).eq("seller_sku", t.seller_sku).maybeSingle();
  if (oferta?.my_price != null && perto(Number(oferta.my_price), original)) return;
  await setPrice(t.seller_sku, original, { reason: `teste A/B #${t.id}: preço original`, requestedBy: "ab_test", resync: false });
}

async function encerrar(t: Teste, status: "done" | "cancelled", note: string, restaurarPreco: boolean) {
  if (restaurarPreco) await restaurar(t);
  const agora = new Date().toISOString();
  await db().from("ab_tests").update({
    status, ended_at: agora, requested_action: null, paused_reason: status === "cancelled" ? note : null,
    last_set_price: t.original_price, last_set_at: agora, updated_at: agora,
  }).eq("id", t.id);
  await db().from("ab_test_events").insert({
    tenant_id: t.tenant_id, test_id: t.id, event: status, status, set_price: t.original_price, note,
  });
}
