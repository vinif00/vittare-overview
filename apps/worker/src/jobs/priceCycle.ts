/**
 * Experimento de ciclo de preço (migration 0078) — roda a cada 1 min.
 *
 * Objetivo (dono, 06/11): vender nas janelas de ~10 min em que a Amazon ainda não reavaliou o preço alto.
 * Checar de minuto em minuto encurta o tempo perdido (alto sem Buy Box / baixo com Buy Box).
 *
 * Hipótese do dono: baixar até o "preço competitivo" faz a Amazon devolver a Buy Box, e ao subir
 * de novo ela não tira. O robô testa isso e registra cada passo em price_cycle_events:
 *
 *   low  → ganhou a Buy Box (e o preço já assentou) → sobe para high_price          [raise]
 *   high → perdeu a Buy Box → registra os minutos que durou e volta ao competitivo   [lost + lower]
 *   high → ficou hold_minutes com a Buy Box → registra "manteve" e continua no alto  [kept]
 *
 * Travas: nunca abaixo de floor_price; no máx. max_lowers_per_day baixas por dia (SP); pausa se o
 * anúncio sumir, se o preço for alterado por fora, ou se o competitivo cair abaixo do piso.
 * Leitura de Buy Box: refreshPricingAsins leve (só getItemOffers) a cada minuto; completa (com
 * competitiveSummary/FOEP, limite 1 a cada 30 s) nos minutos múltiplos de 10.
 */
import { db } from "../lib/supabase.js";
import { env } from "../lib/env.js";
import { log } from "../lib/logger.js";
import { runJob } from "../lib/syncRun.js";
import { setPrice } from "../lib/pricing.js";
import { enviarTelegram, esc } from "../lib/telegram.js";
import { refreshPricingAsins } from "./pricing.js";
import { syncKelogelDip } from "./kelogelDip.js";

interface Cycle {
  tenant_id: string; seller_sku: string; asin: string; enabled: boolean;
  high_price: number; floor_price: number; hold_minutes: number; settle_minutes: number; max_lowers_per_day: number;
  ends_at: string | null; phase: string; phase_started_at: string | null;
  last_set_price: number | null; last_set_at: string | null; kept_logged: boolean;
}
interface Snap {
  my_price: number | null; my_is_buybox: boolean | null; buybox_exists: boolean; buybox_seller_id: string | null;
  competitive_price: number | null; foep_price: number | null; foep_status: string | null; fetched_at: string;
}

const brl = (v: number | null | undefined) => v == null ? "—" : `R$ ${Number(v).toFixed(2).replace(".", ",")}`;
const minutesSince = (iso: string | null) => iso ? (Date.now() - new Date(iso).getTime()) / 60_000 : Infinity;
/** 00:00 de hoje em São Paulo (UTC−3, sem horário de verão desde 2019). */
function inicioDoDiaSP(): string {
  const sp = new Date(Date.now() - 3 * 3600_000);
  return new Date(Date.UTC(sp.getUTCFullYear(), sp.getUTCMonth(), sp.getUTCDate(), 3)).toISOString();
}

export async function syncPriceCycle() {
  await syncKelogelDip().catch((err) => log.warn({ err: String(err) }, "kelogel: ciclo falhou"));
  const tenantId = env().TENANT_ID;
  // Fora do runJob de propósito: sem ciclo ativo (ou sem a migration 0078) não grava sync_runs nem avisa falha.
  const { data: ativos, error } = await db().from("price_cycles").select("*")
    .eq("tenant_id", tenantId).eq("enabled", true).not("phase", "in", "(paused,done)");
  if (error || !ativos?.length) return;

  return runJob("price_cycle", async ({ addRows }) => {
    for (const c of ativos as Cycle[]) {
      try { await passo(c); addRows(1); }
      catch (err) { log.error({ sku: c.seller_sku, err: String(err) }, "price_cycle: passo falhou"); throw err; }
    }
  });
}

async function passo(c: Cycle) {
  const tenantId = c.tenant_id;
  const sku = c.seller_sku;
  const high = Number(c.high_price), floor = Number(c.floor_price);

  const salvar = (patch: Partial<Cycle> & { paused_reason?: string | null }) =>
    db().from("price_cycles").update({ ...patch, updated_at: new Date().toISOString() }).eq("tenant_id", tenantId).eq("seller_sku", sku);
  const evento = async (event: string, phase: string, s: Snap | null, extra: { set_price?: number; note?: string } = {}) => {
    await db().from("price_cycle_events").insert({
      tenant_id: tenantId, seller_sku: sku, event, phase,
      my_price: s?.my_price ?? null, my_is_buybox: s?.my_is_buybox ?? null, buybox_exists: s?.buybox_exists ?? null,
      buybox_seller_id: s?.buybox_seller_id ?? null, competitive_price: s?.competitive_price ?? null, foep_price: s?.foep_price ?? null,
      set_price: extra.set_price ?? null, note: extra.note ?? null,
      minutes_in_phase: Number.isFinite(minutesSince(c.phase_started_at)) ? Math.round(minutesSince(c.phase_started_at) * 10) / 10 : null,
    });
  };
  const pausar = async (motivo: string, s: Snap | null) => {
    await salvar({ phase: "paused", paused_reason: motivo });
    await evento("pause", "paused", s, { note: motivo });
    await enviarTelegram(`⏸️ <b>Ciclo de preço pausado</b> — <code>${esc(sku)}</code>\n${esc(motivo)}`);
  };
  const mudarPreco = async (preco: number, fase: "low" | "high", event: string, s: Snap, note?: string) => {
    const r = await setPrice(sku, preco, { reason: `ciclo de preço: ${event}`, requestedBy: "price_cycle", resync: false });
    if (r.status !== "ACCEPTED") return pausar(`Amazon recusou ${brl(preco)}: ${r.issues.map((i) => i.message).join("; ")}`, s);
    const agora = new Date().toISOString();
    await salvar({ phase: fase, phase_started_at: agora, last_set_price: preco, last_set_at: agora, kept_logged: false });
    await evento(event, fase, s, { set_price: preco, note });
  };

  // Fim do experimento: não mexe no preço, só avisa.
  if (c.ends_at && new Date(c.ends_at).getTime() <= Date.now()) {
    await salvar({ phase: "done" });
    await evento("done", "done", null, { note: "fim do prazo" });
    await enviarTelegram(`🏁 <b>Ciclo de preço encerrado</b> — <code>${esc(sku)}</code> (fim do prazo). O preço ficou como estava; resultado em v_price_cycle_phases.`);
    return;
  }

  await refreshPricingAsins([c.asin], { leve: new Date().getMinutes() % 10 !== 0 });
  const { data: s } = await db().from("sku_pricing")
    .select("my_price, my_is_buybox, buybox_exists, buybox_seller_id, competitive_price, foep_price, foep_status, fetched_at")
    .eq("tenant_id", tenantId).eq("seller_sku", sku).maybeSingle<Snap>();
  if (!s || minutesSince(s.fetched_at) > 5) { await evento("skip", c.phase, s ?? null, { note: "leitura de ofertas falhou ou ficou velha" }); return; }
  if (s.my_price == null) return pausar("Minha oferta não aparece nas ofertas do ASIN (anúncio inativo ou sem estoque?).", s);

  // Antes de assentar, só observa (a Amazon leva alguns minutos para aplicar e reavaliar).
  // Folga de 0,5 min: o cron é de 5 em 5 e a checagem seguinte cai a ~4,9 min da mudança.
  const desdeMudanca = minutesSince(c.last_set_at);
  if (desdeMudanca < c.settle_minutes - 0.5) { await evento("check", c.phase, s, { note: "aguardando preço assentar" }); return; }
  // Preço diferente do último enviado: até 20 min é a Amazon ainda aplicando (espera); depois disso, alguém mudou por fora.
  if (c.last_set_price != null && Math.abs(Number(s.my_price) - Number(c.last_set_price)) > 0.01) {
    if (desdeMudanca < 20) { await evento("check", c.phase, s, { note: `Amazon ainda não aplicou ${brl(c.last_set_price)}` }); return; }
    return pausar(`Preço na Amazon (${brl(s.my_price)}) diferente do último que o robô enviou (${brl(c.last_set_price)}) há ${Math.round(desdeMudanca)} min: alterado por fora?`, s);
  }

  const alvoBaixo = s.competitive_price != null ? Number(s.competitive_price)
    : s.foep_status === "VALID_FOEP" && s.foep_price != null ? Number(s.foep_price) : null;
  const temBuyBox = s.my_is_buybox === true;

  const baixar = async (event: "lower" | "relower") => {
    if (alvoBaixo == null) { await evento("check", c.phase, s, { note: "sem preço competitivo/FOEP para baixar" }); return; }
    if (alvoBaixo < floor) return pausar(`Preço competitivo ${brl(alvoBaixo)} abaixo do piso ${brl(floor)}.`, s);
    if (alvoBaixo >= high) { await evento("check", c.phase, s, { note: `competitivo ${brl(alvoBaixo)} ≥ preço alto; nada a baixar` }); return; }
    const { count } = await db().from("price_cycle_events").select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId).eq("seller_sku", sku).eq("event", "lower").gte("at", inicioDoDiaSP());
    if (event === "lower" && (count ?? 0) >= c.max_lowers_per_day) {
      await evento("limit", c.phase, s, { note: `limite de ${c.max_lowers_per_day} baixas/dia; fica no preço atual até amanhã` });
      return;
    }
    await mudarPreco(alvoBaixo, "low", event, s);
  };

  switch (c.phase) {
    case "idle":
      if (temBuyBox) await mudarPreco(high, "high", "raise", s, "início com Buy Box");
      else await baixar("lower");
      return;

    case "low":
      if (temBuyBox) {
        await mudarPreco(high, "high", "raise", s, `Buy Box voltou após ${Math.round(minutesSince(c.phase_started_at))} min no competitivo`);
      } else if (alvoBaixo != null && alvoBaixo >= floor && alvoBaixo < high && Math.abs(alvoBaixo - Number(s.my_price)) > 0.01) {
        await baixar("relower");   // o competitivo mudou enquanto esperava
      } else {
        await evento("check", "low", s);
      }
      return;

    case "high": {
      const min = Math.round(minutesSince(c.phase_started_at));
      if (temBuyBox) {
        if (!c.kept_logged && min >= c.hold_minutes) {
          await salvar({ kept_logged: true });
          await evento("kept", "high", s, { note: `manteve a Buy Box ${min} min em ${brl(high)}` });
          await enviarTelegram(`✅ <b>Ciclo de preço</b> — <code>${esc(sku)}</code> manteve a Buy Box ${min} min no preço alto (${brl(high)}).`);
        } else await evento("check", "high", s);
        return;
      }
      await evento("lost", "high", s, { note: `perdeu a Buy Box após ~${min} min em ${brl(high)}` + (s.buybox_exists ? ` (foi para ${s.buybox_seller_id})` : " (sem oferta em destaque)") });
      await baixar("lower");
      return;
    }
  }
}
