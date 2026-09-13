/**
 * Alertas determinísticos no Telegram — SQL puro, sem IA.
 *
 * Separado do `briefing` de propósito: estes são os avisos que precisam ser sempre iguais, sempre
 * corretos e nunca dependentes de julgamento. O briefing acha o que não é óbvio; isto aqui grita
 * quando algo quebrou.
 *
 * O que dispara:
 *   1. ruptura de estoque de item que gira (dias de cobertura abaixo do alerta configurado)
 *   2. anúncio do ML com ACOS acima do alvo da campanha, ou gastando sem vender
 *   3. publicidade rodando em anúncio pausado ou sem estoque (dinheiro jogado fora)
 *   4. produto vendendo com margem negativa nos últimos 30 dias
 *   5. job de sincronização com erro
 *   6. vínculo suspeito no cadastro (vende mais do que comprou)
 *
 * Cada alerta só é enviado se houver algo a dizer; dia limpo não gera mensagem.
 */
import { db } from "../lib/supabase.js";
import { env } from "../lib/env.js";
import { runJob } from "../lib/syncRun.js";
import { enviarTelegram, telegramConfigured, esc } from "../lib/telegram.js";
import { log } from "../lib/logger.js";

const brl = (v: unknown) => `R$ ${Number(v ?? 0).toFixed(2).replace(".", ",")}`;
const n0 = (v: unknown) => String(Math.round(Number(v ?? 0)));

async function sel<T>(view: string, cols: string, tune?: (b: any) => any): Promise<T[]> {
  let b: any = db().from(view).select(cols).eq("tenant_id", env().TENANT_ID);
  if (tune) b = tune(b);
  const { data, error } = await b;
  if (error) { log.warn({ view, err: error.message }, "alerts: consulta falhou"); return []; }
  return (data ?? []) as T[];
}

export async function syncAlerts() {
  return runJob("alerts", async () => {
    if (!telegramConfigured()) { log.warn("alerts: Telegram não configurado"); return; }
    const blocos: string[] = [];

    // 1. Estoque crítico — os dois canais
    const covA = await sel<any>("v_stock_coverage", "seller_sku, title, fulfillable_qty, days_left, level, suggested_purchase_qty",
      (b) => b.eq("level", "critical").order("days_left", { nullsFirst: true }).limit(10));
    const covM = await sel<any>("v_ml_stock_coverage", "seller_sku, item_id, title, stock_qty, days_left, level, suggested_purchase, is_full",
      (b) => b.eq("level", "critical").order("days_left", { nullsFirst: true }).limit(10));
    if (covA.length || covM.length) {
      const linhas = [
        ...covA.map((c) => `• <b>AMZ</b> ${esc(c.seller_sku)} — ${n0(c.fulfillable_qty)} un, ${c.days_left == null ? "sem giro" : n0(c.days_left) + " dias"} · comprar ${n0(c.suggested_purchase_qty)}`),
        ...covM.map((c) => `• <b>ML</b> ${esc(c.seller_sku ?? c.item_id)} — ${n0(c.stock_qty)} un, ${c.days_left == null ? "sem giro" : n0(c.days_left) + " dias"} · comprar ${n0(c.suggested_purchase)}`),
      ];
      blocos.push(`🔴 <b>Estoque crítico</b>\n${linhas.join("\n")}`);
    }

    // 2 e 3. Publicidade: ACOS alto, gasto sem retorno, gasto em anúncio parado
    const ads = await sel<any>("v_ml_ads_item_30d", "item_id, ads_cost30, ads_revenue30, acos30, roas30, clicks30", (b) => b.gt("ads_cost30", 0));
    const prod = await sel<any>("v_ml_product_summary_30d", "item_id, seller_sku, title, status, stock_qty, margin_after_ads30, gross_margin30");
    const info = new Map(prod.map((p) => [p.item_id, p]));
    const camp = await sel<any>("ml_ads_campaigns", "roas_target, acos_target, status", (b) => b.eq("status", "active"));
    const alvoRoas = Number(camp[0]?.roas_target ?? 0);

    const queimando = ads.filter((a) => Number(a.ads_revenue30) === 0 && Number(a.ads_cost30) >= 5);
    const acosRuim = ads.filter((a) => Number(a.ads_revenue30) > 0 && alvoRoas > 0 && Number(a.roas30) < alvoRoas / 2);
    const semEstoque = ads.filter((a) => {
      const p = info.get(a.item_id);
      return p && (Number(p.stock_qty) === 0 || p.status !== "active");
    });
    if (queimando.length || acosRuim.length || semEstoque.length) {
      const linhas: string[] = [];
      for (const a of semEstoque) {
        const p = info.get(a.item_id);
        linhas.push(`• <b>${esc(p?.seller_sku ?? a.item_id)}</b> gastou ${brl(a.ads_cost30)} em 30d e está ${p?.status !== "active" ? "pausado" : "sem estoque"} — pausar o anúncio`);
      }
      for (const a of queimando.filter((x) => !semEstoque.includes(x))) {
        const p = info.get(a.item_id);
        linhas.push(`• <b>${esc(p?.seller_sku ?? a.item_id)}</b> ${brl(a.ads_cost30)} e ${n0(a.clicks30)} cliques sem nenhuma venda atribuída`);
      }
      for (const a of acosRuim.filter((x) => !semEstoque.includes(x))) {
        const p = info.get(a.item_id);
        linhas.push(`• <b>${esc(p?.seller_sku ?? a.item_id)}</b> ROAS ${Number(a.roas30).toFixed(2)} (alvo ${alvoRoas}) · margem após ads ${brl(p?.margin_after_ads30)}`);
      }
      blocos.push(`📉 <b>Publicidade sem retorno</b>\n${linhas.slice(0, 8).join("\n")}`);
    }

    // 4. Produto vendendo no prejuízo
    const prejA = await sel<any>("v_product_summary_30d", "seller_sku, units30, gross_margin30",
      (b) => b.gt("units30", 0).lt("gross_margin30", 0).order("gross_margin30").limit(6));
    const prejM = prod.filter((p) => Number(p.gross_margin30) < 0).sort((a, b) => Number(a.gross_margin30) - Number(b.gross_margin30)).slice(0, 6);
    if (prejA.length || prejM.length) {
      const linhas = [
        ...prejA.map((p) => `• <b>AMZ</b> ${esc(p.seller_sku)} — ${n0(p.units30)} un, margem ${brl(p.gross_margin30)}`),
        ...prejM.map((p) => `• <b>ML</b> ${esc(p.seller_sku ?? p.item_id)} — margem ${brl(p.gross_margin30)}`),
      ];
      blocos.push(`⚠️ <b>Vendendo no prejuízo (30 dias)</b>\n${linhas.join("\n")}`);
    }

    // 5. Jobs com erro
    const runs = await sel<any>("sync_runs", "job, status, started_at, error",
      (b) => b.eq("status", "error").gte("started_at", new Date(Date.now() - 26 * 3600_000).toISOString()).order("started_at", { ascending: false }).limit(6));
    if (runs.length) {
      blocos.push(`🛠 <b>Sincronização com erro</b>\n${runs.map((r) => `• <code>${esc(r.job)}</code> — ${esc(String(r.error ?? "").split("\n")[0].slice(0, 90))}`).join("\n")}`);
    }

    // 6. Cadastro: vende mais do que comprou (vínculo trocado ou nota faltando)
    const saude = await sel<any>("v_product_link_health", "produto, vendidas, compradas, sem_lastro",
      (b) => b.eq("situacao", "vende_mais_que_compra").gt("sem_lastro", 10).order("sem_lastro", { ascending: false }).limit(5));
    if (saude.length) {
      blocos.push(`🔗 <b>Cadastro para conferir</b>\n${saude.map((s) => `• ${esc(String(s.produto).slice(0, 40))} — vendeu ${n0(s.vendidas)}, comprou ${n0(s.compradas)}`).join("\n")}`);
    }

    if (!blocos.length) { log.info("alerts: nada a alertar"); return; }
    const ok = await enviarTelegram(blocos.join("\n\n"), { silencioso: true });
    log.info({ blocos: blocos.length, enviado: ok }, "alerts: fim");
  });
}
