/**
 * Mercado Ads (Product Ads) → `ml_ads_campaigns` + `ml_ads_daily`.
 *
 * A conta já tem acesso à API de Ads com o mesmo token do resto (nada a habilitar).
 * Endpoints, descobertos por sondagem em 12/09/2026 (o site de docs bloqueia leitura automática):
 *
 *   GET /advertising/advertisers?product_id=PADS                          → advertiser_id
 *   GET /advertising/{site}/advertisers/{adv}/product_ads/campaigns/search
 *   GET /advertising/{site}/advertisers/{adv}/product_ads/ads/search
 *       header Api-Version: 2 (sem ele o endpoint responde 404)
 *       date_from/date_to (janela máxima de 90 dias), metrics=<lista>, metrics_summary=true
 *
 * A API não devolve série diária: cada chamada é um intervalo agregado. Para ter o gasto por dia
 * (que é o que o P&L precisa, já que a cobrança do faturamento entra um dia atrasada), o job
 * chama um dia por vez. São ~1 chamada/dia de janela — barato.
 */
import { mlRequest } from "../meli/client.js";
import { db } from "../lib/supabase.js";
import { env } from "../lib/env.js";
import { runJob } from "../lib/syncRun.js";
import { chunk, num } from "../lib/util.js";
import { log } from "../lib/logger.js";

const METRICS = [
  "clicks", "prints", "cost", "acos", "roas", "ctr", "cpc", "cvr",
  "direct_amount", "indirect_amount", "total_amount",
  "units_quantity", "organic_units_quantity",
].join(",");

const JANELA_MAX = 90;        // teto da API
const JANELA_INCREMENTAL = 5; // as métricas de ontem ainda se ajustam

interface Advertiser { advertiser_id: number; site_id: string; advertiser_name: string }
interface Campaign {
  id: number; name: string; status: string; strategy: string;
  acos_target?: number | null; roas_target?: number | null;
  budget?: number | null; daily_budget?: number | null;
  channel?: string | null; date_created?: string | null; last_updated?: string | null;
}
interface Ad {
  item_id: string; campaign_id: number; ad_group_id?: number | null; status: string;
  metrics?: Record<string, number>;
}

const V2 = { "Api-Version": "2" };

async function getAdvertiser(): Promise<Advertiser | null> {
  const res = await mlRequest<{ advertisers?: Advertiser[] }>({
    path: "/advertising/advertisers", query: { product_id: "PADS" }, headers: V2,
  });
  const site = env().ML_SITE_ID;
  return res.advertisers?.find((a) => a.site_id === site) ?? res.advertisers?.[0] ?? null;
}

const dia = (d: Date) => d.toISOString().slice(0, 10);

export async function syncMlAds() {
  return runJob("ml_ads", async ({ cursor, setCursor, addRows }) => {
    const tenantId = env().TENANT_ID;
    const adv = await getAdvertiser();
    if (!adv) {
      log.warn("ml_ads: conta sem anunciante de Product Ads");
      return;
    }
    const base = `/advertising/${adv.site_id}/advertisers/${adv.advertiser_id}/product_ads`;
    log.info({ advertiser: adv.advertiser_id, nome: adv.advertiser_name }, "ml_ads: início");

    // ---- campanhas (com o resumo do período, útil para conferir orçamento e alvo) ----
    const camps = await mlRequest<{ results?: Campaign[] }>({
      path: `${base}/campaigns/search`, query: { limit: 100 }, headers: V2,
    });
    const campRows = (camps.results ?? []).map((c) => ({
      tenant_id: tenantId,
      campaign_id: String(c.id),
      advertiser_id: String(adv.advertiser_id),
      name: c.name,
      status: c.status,
      strategy: c.strategy,
      acos_target: c.acos_target ?? null,
      roas_target: c.roas_target ?? null,
      budget: c.budget ?? null,
      daily_budget: c.daily_budget ?? null,
      channel: c.channel ?? null,
      date_created: c.date_created ?? null,
      last_updated: c.last_updated ?? null,
      raw: c as unknown,
      synced_at: new Date().toISOString(),
    }));
    if (campRows.length) {
      const { error } = await db().from("ml_ads_campaigns").upsert(campRows, { onConflict: "tenant_id,campaign_id" });
      if (error) throw new Error(`upsert ml_ads_campaigns: ${error.message}`);
    }

    // ---- métricas por anúncio, dia a dia ----
    const dias = cursor?.backfilled ? JANELA_INCREMENTAL : JANELA_MAX;
    const hoje = new Date();
    let linhas = 0;

    for (let i = dias; i >= 1; i--) {
      const d = dia(new Date(hoje.getTime() - i * 86_400_000));
      let ads: { results?: Ad[] };
      try {
        ads = await mlRequest({
          path: `${base}/ads/search`,
          query: { date_from: d, date_to: d, metrics: METRICS, limit: 100 },
          headers: V2,
        });
      } catch (err) {
        log.warn({ dia: d, err: String(err).slice(0, 200) }, "ml_ads: dia pulado");
        continue;
      }
      // Só grava anúncio que teve alguma atividade no dia; o resto é ruído (22 anúncios × 90 dias).
      const rows = (ads.results ?? [])
        .filter((a) => (a.metrics?.cost ?? 0) > 0 || (a.metrics?.prints ?? 0) > 0)
        .map((a) => ({
          tenant_id: tenantId,
          date: d,
          item_id: a.item_id,
          campaign_id: a.campaign_id ? String(a.campaign_id) : null,
          ad_group_id: a.ad_group_id ? String(a.ad_group_id) : null,
          status: a.status,
          clicks: num(a.metrics?.clicks),
          prints: num(a.metrics?.prints),
          cost: num(a.metrics?.cost),
          direct_amount: num(a.metrics?.direct_amount),
          indirect_amount: num(a.metrics?.indirect_amount),
          total_amount: num(a.metrics?.total_amount),
          units_quantity: num(a.metrics?.units_quantity),
          organic_units_quantity: num(a.metrics?.organic_units_quantity),
          raw: a.metrics as unknown,
          synced_at: new Date().toISOString(),
        }));
      if (!rows.length) continue;
      for (const part of chunk(rows, 300)) {
        const { error } = await db().from("ml_ads_daily").upsert(part, { onConflict: "tenant_id,date,item_id" });
        if (error) throw new Error(`upsert ml_ads_daily: ${error.message}`);
      }
      linhas += rows.length;
      addRows(rows.length);
    }

    setCursor({ backfilled: true, lastRun: new Date().toISOString() });
    log.info({ campanhas: campRows.length, linhas, dias }, "ml_ads: fim");
  });
}
