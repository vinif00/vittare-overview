/**
 * Amazon Ads API — Sponsored Products, relatório "spAdvertisedProduct" (reporting v3), granularidade diária.
 *
 * Fluxo:
 *  1. POST {ADS_ENDPOINT}/reporting/reports  → reportId   (janelas de até 31 dias; lookback máx. ~95 dias)
 *  2. GET  /reporting/reports/{reportId}     até status COMPLETED → url
 *  3. baixar (gzip json), upsert em ads_daily (chave: tenant, date, campaign_id, asin)
 *
 * Headers: Authorization: Bearer <LWA token do ADS_REFRESH_TOKEN>,
 *          Amazon-Advertising-API-ClientId, Amazon-Advertising-API-Scope: <profileId>
 * Docs: https://advertising.amazon.com/API/docs/en-us/reporting/v3/overview
 *
 * Dados de ads consolidam com atraso (atribuição 7 dias) → cada execução refaz D-14..D-1.
 * A view v_ads_spend_daily prefere ads_daily e cai para Finances (CostOfAdvertising) nos dias sem linha.
 */
import { gunzipSync } from "node:zlib";
import { env, adsConfigured } from "../lib/env.js";
import { db } from "../lib/supabase.js";
import { runJob, saveRaw } from "../lib/syncRun.js";
import { log } from "../lib/logger.js";
import { dateOnly, num, chunk, sleep } from "../lib/util.js";

interface AdsRow {
  date: string;
  campaignId: number | string;
  campaignName?: string;
  adGroupId?: number | string;
  adGroupName?: string;
  advertisedAsin?: string;
  advertisedSku?: string;
  impressions?: number;
  clicks?: number;
  cost?: number;
  sales7d?: number;
  purchases7d?: number;
}

// ---------- LWA (mesmo endpoint da SP-API, credenciais do Security Profile de Ads) ----------
let adsToken: { token: string; expiresAt: number } | null = null;
async function getAdsToken(): Promise<string> {
  if (adsToken && adsToken.expiresAt - Date.now() > 60_000) return adsToken.token;
  const e = env();
  const res = await fetch("https://api.amazon.com/auth/o2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token", refresh_token: e.ADS_REFRESH_TOKEN!, client_id: e.ADS_CLIENT_ID!, client_secret: e.ADS_CLIENT_SECRET!,
    }),
  });
  if (!res.ok) throw new Error(`Ads LWA token error ${res.status}: ${await res.text()}`);
  const json = (await res.json()) as { access_token: string; expires_in: number };
  adsToken = { token: json.access_token, expiresAt: Date.now() + json.expires_in * 1000 };
  return adsToken.token;
}

async function adsFetch(path: string, init: RequestInit & { contentType?: string } = {}, retries = 6): Promise<Response> {
  const e = env();
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${e.ADS_ENDPOINT}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${await getAdsToken()}`,
        "Amazon-Advertising-API-ClientId": e.ADS_CLIENT_ID!,
        "Amazon-Advertising-API-Scope": e.ADS_PROFILE_ID!,
        Accept: init.contentType ?? "application/json",
        ...(init.body ? { "Content-Type": init.contentType ?? "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
    if (res.status !== 429 && res.status < 500) return res;
    if (attempt >= retries) return res;
    const retryAfter = Number(res.headers.get("retry-after")) || 0;
    const wait = Math.max(retryAfter * 1000, Math.min(60_000, 1000 * 2 ** attempt)) + Math.random() * 500;
    log.warn({ path, status: res.status, attempt, wait }, "ads retrying");
    await sleep(wait);
  }
}

// ---------- Relatório ----------
const REPORT_CT = "application/vnd.createasyncreportrequest.v3+json";

async function createReport(startDate: string, endDate: string): Promise<string> {
  const body = {
    name: `amz-dash spAdvertisedProduct ${startDate}_${endDate}`,
    startDate, endDate,
    configuration: {
      adProduct: "SPONSORED_PRODUCTS",
      groupBy: ["advertiser"],
      columns: ["date", "campaignId", "campaignName", "adGroupId", "adGroupName", "advertisedAsin", "advertisedSku",
                "impressions", "clicks", "cost", "sales7d", "purchases7d"],
      reportTypeId: "spAdvertisedProduct",
      timeUnit: "DAILY",
      format: "GZIP_JSON",
    },
  };
  const res = await adsFetch("/reporting/reports", { method: "POST", body: JSON.stringify(body), contentType: REPORT_CT });
  const text = await res.text();
  if (res.status === 425) {
    // Pedido duplicado (mesma configuração recente): a Amazon devolve o id do relatório existente na mensagem.
    const m = text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    if (m) { log.info({ reportId: m[0] }, "ads report duplicado — reutilizando"); return m[0]; }
  }
  if (!res.ok) throw new Error(`Ads createReport ${res.status}: ${text.slice(0, 500)}`);
  const json = JSON.parse(text) as { reportId: string };
  return json.reportId;
}

async function waitReport(reportId: string, timeoutMs = 20 * 60_000): Promise<string> {
  const started = Date.now();
  let delay = 5_000;
  for (;;) {
    const res = await adsFetch(`/reporting/reports/${reportId}`, { contentType: REPORT_CT });
    if (!res.ok) throw new Error(`Ads getReport ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const json = (await res.json()) as { status: string; url?: string; failureReason?: string };
    if (json.status === "COMPLETED" && json.url) return json.url;
    if (json.status === "FAILED") throw new Error(`Ads report ${reportId} FAILED: ${json.failureReason ?? ""}`);
    if (Date.now() - started > timeoutMs) throw new Error(`Ads report ${reportId} timeout (${json.status})`);
    await sleep(delay);
    delay = Math.min(delay * 1.5, 60_000);
  }
}

async function downloadReport(url: string): Promise<AdsRow[]> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Ads download ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const text = gunzipSync(buf).toString("utf8");
  return JSON.parse(text) as AdsRow[];
}

// ---------- Job ----------
export async function syncAds(opts: { start?: string; end?: string } = {}) {
  if (!adsConfigured()) { log.info("ads: credenciais não configuradas — pulando (Fase 4)"); return; }
  return runJob("ads", async ({ cursor, setCursor, addRows }) => {
    const tenantId = env().TENANT_ID;
    const end = opts.end ?? dateOnly(new Date(Date.now() - 86_400_000));                  // ontem
    const start = opts.start
      ?? (cursor?.lastDate ? dateOnly(new Date(new Date(cursor.lastDate as string).getTime() - 14 * 86_400_000))
                           : dateOnly(new Date(Date.now() - Math.min(env().BACKFILL_DAYS, 90) * 86_400_000)));

    const days: string[] = [];
    for (let d = new Date(start + "T12:00:00Z"); dateOnly(d) <= end; d = new Date(d.getTime() + 86_400_000)) days.push(dateOnly(d));

    for (const window of chunk(days, 31)) {
      const s = window[0], e = window[window.length - 1];
      const reportId = await createReport(s, e);
      log.info({ reportId, start: s, end: e }, "ads report requested");
      const url = await waitReport(reportId);
      const data = await downloadReport(url);
      await saveRaw("ads:spAdvertisedProduct", `${s}_${e}`, { reportId, count: data.length });

      // Agrega por (date, campaign, asin) — o relatório vem por ad group; a chave da tabela não tem ad group.
      const agg = new Map<string, Record<string, unknown>>();
      for (const r of data) {
        if (!r.date || r.campaignId == null) continue;
        const asin = r.advertisedAsin ?? "";
        const key = `${r.date}|${r.campaignId}|${asin}`;
        const cur = agg.get(key) ?? {
          tenant_id: tenantId, date: r.date, campaign_id: String(r.campaignId), campaign_name: r.campaignName ?? null,
          ad_group_id: r.adGroupId != null ? String(r.adGroupId) : null, asin,
          impressions: 0, clicks: 0, spend: 0, sales_7d: 0, orders_7d: 0, raw: { sku: r.advertisedSku ?? null, adGroups: [] as string[] },
        };
        cur.impressions = (cur.impressions as number) + num(r.impressions);
        cur.clicks = (cur.clicks as number) + num(r.clicks);
        cur.spend = (cur.spend as number) + num(r.cost);
        cur.sales_7d = (cur.sales_7d as number) + num(r.sales7d);
        cur.orders_7d = (cur.orders_7d as number) + num(r.purchases7d);
        if (r.adGroupName) ((cur.raw as { adGroups: string[] }).adGroups).push(r.adGroupName);
        agg.set(key, cur);
      }
      const rows = [...agg.values()];
      for (const part of chunk(rows, 500)) {
        const { error } = await db().from("ads_daily").upsert(part, { onConflict: "tenant_id,date,campaign_id,asin" });
        if (error) throw new Error(`upsert ads_daily: ${error.message}`);
      }
      addRows(rows.length);
      setCursor({ lastDate: e });
      log.info({ start: s, end: e, rows: rows.length }, "ads window ok");
    }
  });
}
