/**
 * GET_SALES_AND_TRAFFIC_REPORT — sessões, page views, conversão, Buy Box por ASIN/dia.
 * Formato: JSON. Dados consolidam com ~2 dias de atraso → pedir D-3..D-1 e upsert. Um relatório por dia (ver abaixo).
 * Docs: https://developer-docs.amazon.com/sp-api/docs/report-type-values-analytics
 */
import { fetchReport } from "../spapi/reports.js";
import { db } from "../lib/supabase.js";
import { env } from "../lib/env.js";
import { runJob, saveRaw } from "../lib/syncRun.js";
import { dateOnly, num, chunk } from "../lib/util.js";

interface SalesTrafficReport {
  salesAndTrafficByAsin?: {
    parentAsin?: string;
    childAsin?: string;
    date?: string;
    salesByAsin?: { unitsOrdered?: number; orderedProductSales?: { amount?: number } };
    trafficByAsin?: { sessions?: number; pageViews?: number; unitSessionPercentage?: number; buyBoxPercentage?: number };
  }[];
}

export async function syncTraffic(opts: { start?: string; end?: string } = {}) {
  return runJob("traffic", async ({ cursor, setCursor, addRows }) => {
    const tenantId = env().TENANT_ID;
    const end = opts.end ?? dateOnly(new Date(Date.now() - 86_400_000));            // ontem
    const start = opts.start
      ?? (cursor?.lastDate ? dateOnly(new Date(new Date(cursor.lastDate as string).getTime() - 2 * 86_400_000))
                           : dateOnly(new Date(Date.now() - Math.min(env().BACKFILL_DAYS, 35) * 86_400_000)));

    // A seção salesAndTrafficByAsin vem agregada na janela inteira (sem `date` por linha), mesmo com
    // dateGranularity=DAY. Para ter tráfego por ASIN por dia, cada relatório cobre exatamente 1 dia.
    // createReport ≈ 1 req/min → backfill limitado a 35 dias (o que as telas usam); depois é incremental (D-3..D-1).
    const days: string[] = [];
    for (let d = new Date(start + "T12:00:00Z"); dateOnly(d) <= end; d = new Date(d.getTime() + 86_400_000)) days.push(dateOnly(d));
    for (const window of chunk(days, 1)) {
      const s = window[0], e = window[window.length - 1];
      const text = await fetchReport("GET_SALES_AND_TRAFFIC_REPORT", {
        dataStartTime: `${s}T00:00:00Z`, dataEndTime: `${e}T23:59:59Z`,
        reportOptions: { dateGranularity: "DAY", asinGranularity: "CHILD" },
      });
      const json = JSON.parse(text) as SalesTrafficReport;
      await saveRaw("report:GET_SALES_AND_TRAFFIC_REPORT", `${s}_${e}`, { count: json.salesAndTrafficByAsin?.length ?? 0 });
      const rows: Record<string, unknown>[] = [];
      for (const r of json.salesAndTrafficByAsin ?? []) {
        if (!r.childAsin) continue;
        rows.push({
          tenant_id: tenantId, date: r.date ?? s, asin: r.childAsin, parent_asin: r.parentAsin ?? null,
          sessions: r.trafficByAsin?.sessions ?? 0, page_views: r.trafficByAsin?.pageViews ?? 0,
          unit_session_pct: r.trafficByAsin?.unitSessionPercentage != null ? num(r.trafficByAsin.unitSessionPercentage) / 100 : null,
          buy_box_pct: r.trafficByAsin?.buyBoxPercentage != null ? num(r.trafficByAsin.buyBoxPercentage) / 100 : null,
          ordered_units: r.salesByAsin?.unitsOrdered ?? 0, ordered_revenue: num(r.salesByAsin?.orderedProductSales?.amount), raw: r,
        });
      }
      // Grava e avança o cursor por janela: se a Amazon devolver 429 (quota) no meio, o progresso fica salvo
      // e a próxima execução retoma da última janela concluída.
      for (const part of chunk(rows, 500)) {
        const { error } = await db().from("traffic_daily").upsert(part, { onConflict: "tenant_id,date,asin" });
        if (error) throw new Error(`upsert traffic_daily: ${error.message}`);
      }
      addRows(rows.length);
      setCursor({ lastDate: e });
    }
  });
}
