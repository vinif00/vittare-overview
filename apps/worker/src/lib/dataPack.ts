/**
 * Pacote de dados para o briefing.
 *
 * Regra que vale para todo este arquivo: **os números saem das views**, calculados em SQL.
 * O modelo que recebe este pacote só interpreta — nunca calcula, nunca inventa. É isso que
 * permite ter análise aberta ("ache o que eu não sei que preciso") sem risco de a mensagem
 * dizer um faturamento errado.
 *
 * Quanto mais rico o pacote, melhor a análise: por isso vêm os dois canais, série diária,
 * comparativo de janelas, publicidade por anúncio, estoque, conversão e saúde do cadastro.
 */
import { db } from "./supabase.js";
import { env } from "./env.js";
import { dateOnly } from "./util.js";

const r2 = (v: unknown) => Math.round(Number(v ?? 0) * 100) / 100;
// Datas no fuso do vendedor, NÃO em UTC: entre 21h e meia-noite em São Paulo o UTC já virou o dia
// seguinte, e o pacote passava a chamar de "ontem" um dia que ainda estava acontecendo.
const dia = (offset: number) => dateOnly(new Date(Date.now() - offset * 86_400_000), "America/Sao_Paulo");

async function q<T>(view: string, cols: string, tune?: (b: any) => any): Promise<T[]> {
  let b: any = db().from(view).select(cols).eq("tenant_id", env().TENANT_ID);
  if (tune) b = tune(b);
  const { data } = await b;
  return (data ?? []) as T[];
}

/** Soma um recorte de dias do P&L, para comparar janelas (7d contra os 7 anteriores, etc.). */
function janela(linhas: any[], de: string, ate: string, campos: string[]) {
  const sel = linhas.filter((l) => l.date >= de && l.date <= ate);
  const out: Record<string, number> = { dias: sel.length };
  for (const c of campos) out[c] = r2(sel.reduce((s, l) => s + Number(l[c] ?? 0), 0));
  return out;
}

export async function montarPacote(escopo: "diario" | "semanal" = "diario") {
  const dias = escopo === "semanal" ? 90 : 30;
  const desde = dia(dias);

  const [pnlA, pnlM, prodA, prodM, covA, covM, adsItem, adsCamp, saude, runs, sets, msets] = await Promise.all([
    q<any>("v_daily_pnl", "date, orders, units, net_revenue, amazon_fees, acquisition_cost, taxes, refunds, ads_spend, net_margin, net_margin_pct, has_estimates, has_missing_cost",
      (b) => b.gte("date", desde).order("date")),
    q<any>("v_ml_daily_pnl", "date, orders, units, net_revenue, ml_fees, acquisition_cost, taxes, ads_spend, storage_fees, other_charges, net_margin, net_margin_pct, tacos",
      (b) => b.gte("date", desde).order("date")),
    q<any>("v_product_summary_30d", "seller_sku, asin, title, units30, revenue30, gross_margin30, margin_pct30, avg_unit_cost, sessions, conversion, buy_box_pct, stock_total, days_left, stock_level"),
    q<any>("v_ml_product_summary_30d", "item_id, seller_sku, title, status, units30, revenue30, gross_margin30, margin_pct30, unit_cost, price, visits30, conversion30, ads_cost30, acos30, roas30, margin_after_ads30, stock_qty, days_left, stock_level"),
    q<any>("v_stock_coverage", "seller_sku, title, fulfillable_qty, inbound_qty, avg7, avg30, days_left, level, suggested_purchase_qty"),
    q<any>("v_ml_stock_coverage", "item_id, seller_sku, title, is_full, stock_qty, avg7, avg30, days_left, level, suggested_purchase"),
    q<any>("v_ml_ads_item_30d", "item_id, ads_cost30, clicks30, prints30, ads_revenue30, ads_units30, acos30, roas30, cpc30"),
    q<any>("ml_ads_campaigns", "name, status, strategy, roas_target, acos_target, daily_budget"),
    q<any>("v_product_link_health", "produto, vendidas, compradas, sem_lastro, situacao, capital_parado", (b) => b.neq("situacao", "ok")),
    q<any>("sync_runs", "job, status, started_at, error", (b) => b.gte("started_at", dia(2)).order("started_at", { ascending: false }).limit(60)),
    q<any>("settings", "tax_pct, lead_time_days, coverage_target_days, stock_alert_days, cost_method"),
    q<any>("ml_settings", "tax_pct, lead_time_days, coverage_target_days, stock_alert_days, cost_method"),
  ]);

  const camposA = ["orders", "units", "net_revenue", "amazon_fees", "acquisition_cost", "taxes", "ads_spend", "net_margin"];
  const camposM = ["orders", "units", "net_revenue", "ml_fees", "acquisition_cost", "taxes", "ads_spend", "other_charges", "net_margin"];

  const top = (arr: any[], campo: string, n: number) =>
    [...arr].sort((a, b) => Number(b[campo] ?? 0) - Number(a[campo] ?? 0)).slice(0, n);
  const bottom = (arr: any[], campo: string, n: number) =>
    [...arr].sort((a, b) => Number(a[campo] ?? 0) - Number(b[campo] ?? 0)).slice(0, n);

  return {
    gerado_em: new Date().toISOString(),
    escopo,
    fuso: "America/Sao_Paulo",
    hoje: dia(0),
    ontem: dia(1),
    dia_em_curso: dia(0),
    aviso_dia_parcial: `O dia ${dia(0)} ainda está acontecendo: as linhas marcadas com parcial=true estão incompletas. Não compare um dia parcial com dias fechados e não conclua nada de queda a partir dele.`,
    aviso_defasagem_ads: "A publicidade da Amazon (ads_daily) chega com ~1 dia de atraso; ads_spend=0 no dia mais recente é normal, não é campanha parada.",
    observacoes_de_metodo: [
      "Margem = receita − taxas do marketplace − custo de aquisição (FIFO, lote realmente consumido) − imposto.",
      "Publicidade e armazenagem são do dia, não do pedido; entram na margem líquida diária.",
      "Amazon e ML consomem a mesma fila de estoque (mesmo EAN), mas os dashboards são separados.",
      "Conversão da Amazon é por sessão; a do ML é por visita única/dia. Não são comparáveis entre si.",
      "ROAS compara investimento com faturamento, não com margem: use margin_after_ads30 para decidir.",
    ],
    configuracoes: { amazon: sets[0] ?? null, ml: msets[0] ?? null },
    amazon: {
      pnl_diario: pnlA.map((d) => ({ ...d, parcial: d.date >= dia(0), net_revenue: r2(d.net_revenue), net_margin: r2(d.net_margin), acquisition_cost: r2(d.acquisition_cost), amazon_fees: r2(d.amazon_fees), ads_spend: r2(d.ads_spend), taxes: r2(d.taxes) })),
      ultimos_7d: janela(pnlA, dia(7), dia(1), camposA),
      sete_dias_anteriores: janela(pnlA, dia(14), dia(8), camposA),
      ultimos_30d: janela(pnlA, dia(30), dia(1), camposA),
      produtos_top_receita: top(prodA, "revenue30", 20),
      produtos_pior_margem: bottom(prodA.filter((p) => Number(p.units30) > 0), "gross_margin30", 10),
      estoque_critico: covA.filter((c) => ["critical", "warning"].includes(c.level)).slice(0, 20),
    },
    mercado_livre: {
      pnl_diario: pnlM.map((d) => ({ ...d, parcial: d.date >= dia(0), net_revenue: r2(d.net_revenue), net_margin: r2(d.net_margin), acquisition_cost: r2(d.acquisition_cost), ml_fees: r2(d.ml_fees), ads_spend: r2(d.ads_spend) })),
      ultimos_7d: janela(pnlM, dia(7), dia(1), camposM),
      sete_dias_anteriores: janela(pnlM, dia(14), dia(8), camposM),
      ultimos_30d: janela(pnlM, dia(30), dia(1), camposM),
      produtos_top_receita: top(prodM, "revenue30", 20),
      produtos_pior_margem_apos_ads: bottom(prodM.filter((p) => Number(p.units30) > 0 || Number(p.ads_cost30) > 0), "margin_after_ads30", 10),
      estoque_critico: covM.filter((c) => ["critical", "warning"].includes(c.level)).slice(0, 20),
      publicidade_por_anuncio: adsItem.filter((a) => Number(a.ads_cost30) > 0),
      campanhas: adsCamp,
    },
    saude_do_cadastro: {
      vinculos_suspeitos: saude.filter((s) => s.situacao === "vende_mais_que_compra").slice(0, 10),
      capital_parado: [...saude.filter((s) => s.situacao === "comprado_sem_venda")]
        .sort((a, b) => Number(b.capital_parado) - Number(a.capital_parado)).slice(0, 10),
      jobs_com_erro: runs.filter((r) => r.status === "error").map((r) => ({ job: r.job, quando: r.started_at, erro: String(r.error ?? "").split("\n")[0].slice(0, 160) })),
    },
  };
}

export type Pacote = Awaited<ReturnType<typeof montarPacote>>;
