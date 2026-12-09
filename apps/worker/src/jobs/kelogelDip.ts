/**
 * Ciclo da Kelogel, sem tela. Roda todo minuto junto do price_cycle.
 *
 * No piso (sugerido × 0,90) a marca deixa ficar. Se a oferta em destaque está
 * mais barata e nesse preço a margem ainda é positiva, desce até ela, vende
 * por hold_minutes (2 h) e volta ao piso. Espera rest_minutes (1 h) antes de
 * descer outra vez. Nunca desce para um preço sem margem.
 */
import { db } from "../lib/supabase.js";
import { env } from "../lib/env.js";
import { log } from "../lib/logger.js";
import { setPrice } from "../lib/pricing.js";
import { enviarTelegram, esc } from "../lib/telegram.js";
import { refreshPricingAsins } from "./pricing.js";

interface Regra {
  seller_sku: string;
  asin: string;
  floor_price: number;
  hold_minutes: number;
  rest_minutes: number;
  phase: "rest" | "low";
  phase_started_at: string | null;
  last_set_at: string | null;
  last_error: string | null;
}
interface Oferta {
  my_price: number | null;
  my_is_buybox: boolean | null;
  buybox_exists: boolean | null;
  buybox_landed: number | null;
}
interface Taxa {
  unit_cost: number | null;
  commission_pct: number | null;
  fixed_fee: number | null;
  tax_pct: number | null;
}

const minutos = (iso: string | null) => iso ? (Date.now() - new Date(iso).getTime()) / 60_000 : Infinity;
const brl = (v: number) => `R$ ${v.toFixed(2).replace(".", ",")}`;

function margem(preco: number, t: Taxa): number | null {
  const custo = t.unit_cost, comissao = t.commission_pct, fixa = t.fixed_fee, imposto = t.tax_pct;
  if (custo == null || comissao == null || fixa == null || imposto == null) return null;
  return preco - preco * Number(comissao) - Number(fixa) - Number(custo) - preco * Number(imposto);
}

export async function syncKelogelDip() {
  const tenantId = env().TENANT_ID;
  const { data, error } = await db().from("kelogel_dips").select("*")
    .eq("tenant_id", tenantId).eq("enabled", true);
  if (error || !data?.length) return;

  const regras = data as Regra[];
  try {
    await refreshPricingAsins(regras.map((r) => r.asin), { leve: true });
  } catch (err) {
    log.warn({ err: String(err) }, "kelogel: leitura da oferta em destaque falhou");
    return;
  }

  for (const r of regras) {
    try { await passo(tenantId, r); }
    catch (err) { log.warn({ sku: r.seller_sku, err: String(err) }, "kelogel: passo falhou"); }
  }
}

async function passo(tenantId: string, r: Regra) {
  const sku = r.seller_sku;
  const piso = Number(r.floor_price);
  const gravar = (patch: Record<string, unknown>) =>
    db().from("kelogel_dips").update({ ...patch, updated_at: new Date().toISOString() })
      .eq("tenant_id", tenantId).eq("seller_sku", sku);

  if (r.last_error && minutos(r.last_set_at) < 30) return;

  const { data: oferta } = await db().from("sku_pricing")
    .select("my_price, my_is_buybox, buybox_exists, buybox_landed")
    .eq("tenant_id", tenantId).eq("seller_sku", sku).maybeSingle<Oferta>();
  if (!oferta || oferta.my_price == null) return;

  const meu = Number(oferta.my_price);
  const mudar = async (preco: number, phase: "rest" | "low", motivo: string) => {
    if (Math.abs(preco - meu) < 0.01) {
      await gravar({ phase, phase_started_at: new Date().toISOString(), last_error: null, last_set_price: preco, last_set_at: new Date().toISOString() });
      return;
    }
    const res = await setPrice(sku, preco, { reason: `kelogel: ${motivo}`, requestedBy: "kelogel_dip", resync: false });
    if (res.status !== "ACCEPTED") {
      const msg = res.issues.map((i) => i.message).join("; ") || "Amazon recusou";
      await gravar({ last_error: msg, last_set_at: new Date().toISOString() });
      return;
    }
    const agora = new Date().toISOString();
    await gravar({ phase, phase_started_at: agora, last_set_price: preco, last_set_at: agora, last_error: null });
    log.info({ sku, preco, phase, motivo }, "kelogel: preço alterado");
    await enviarTelegram(`<b>Kelogel</b> <code>${esc(sku)}</code> ${esc(motivo)}: ${esc(brl(meu))} → ${esc(brl(preco))}`);
  };

  if (r.phase === "low") {
    if (minutos(r.phase_started_at) < r.hold_minutes) return;
    await mudar(piso, "rest", "volta ao mínimo");
    return;
  }

  if (r.phase_started_at && minutos(r.phase_started_at) < r.rest_minutes) return;

  const destaque = oferta.buybox_exists && oferta.buybox_landed != null ? Number(oferta.buybox_landed) : null;
  const podeDescer = destaque != null && !oferta.my_is_buybox && destaque + 0.01 < meu;
  if (podeDescer) {
    const { data: taxa } = await db().from("v_sku_pricing_cached")
      .select("unit_cost, commission_pct, fixed_fee, tax_pct")
      .eq("tenant_id", tenantId).eq("seller_sku", sku).maybeSingle<Taxa>();
    const m = taxa ? margem(destaque, taxa) : null;
    if (m != null && m > 0) {
      await mudar(destaque, "low", `desce para a oferta em destaque (${brl(m)} de margem) por ${r.hold_minutes} min`);
      return;
    }
  }

  if (meu + 0.01 < piso) await mudar(piso, "rest", "sobe ao mínimo da Kelogel");
}
