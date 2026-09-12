/**
 * Visitas por anúncio → `ml_visits_daily`.
 *
 * `/items/{id}/visits/time_window` devolve uma série diária de visitas ÚNICAS por dia.
 * Limites da API: janela máxima de 150 dias e atraso de até 48 h no fechamento do dia.
 *
 * Não somar com `traffic_daily` (sessões da Amazon): são métricas diferentes de canais diferentes.
 * Primeira execução: 150 dias por anúncio. Depois: 5 dias (cobre o atraso e eventuais correções).
 *
 * Docs: https://developers.mercadolivre.com.br/pt_br/metricas
 */
import { mlRequest } from "../meli/client.js";
import { db } from "../lib/supabase.js";
import { env } from "../lib/env.js";
import { runJob } from "../lib/syncRun.js";
import { chunk } from "../lib/util.js";
import { log } from "../lib/logger.js";

interface VisitsWindow {
  item_id: string;
  total_visits: number;
  results?: { date: string; total: number }[];
}

const JANELA_MAX = 150;
const JANELA_INCREMENTAL = 5;

export async function syncMlVisits() {
  return runJob("ml_visits", async ({ cursor, setCursor, addRows }) => {
    const tenantId = env().TENANT_ID;

    // Um anúncio pode ter várias variações (linhas em ml_items); as visitas são do anúncio.
    const { data: items, error } = await db()
      .from("ml_items")
      .select("item_id")
      .eq("tenant_id", tenantId);
    if (error) throw new Error(`ml_items: ${error.message}`);

    const itemIds = [...new Set((items ?? []).map((i) => String(i.item_id)))];
    if (!itemIds.length) {
      log.info("ml_visits: nenhum anúncio (rode ml_items antes)");
      return;
    }

    const jaFezBackfill = Boolean(cursor?.backfilled);
    const last = jaFezBackfill ? JANELA_INCREMENTAL : JANELA_MAX;
    log.info({ anuncios: itemIds.length, dias: last }, "ml_visits: início");

    const rows: Record<string, unknown>[] = [];
    let semVisitas = 0;

    for (const itemId of itemIds) {
      try {
        const res = await mlRequest<VisitsWindow>({
          path: `/items/${itemId}/visits/time_window`,
          query: { last, unit: "day" },
        });
        if (!res.total_visits) semVisitas++;
        for (const r of res.results ?? []) {
          if (!r.total) continue;                      // não guarda dia zerado (a série é densa)
          rows.push({
            tenant_id: tenantId,
            date: r.date.slice(0, 10),
            item_id: itemId,
            visits: r.total,
            synced_at: new Date().toISOString(),
          });
        }
      } catch (err) {
        log.warn({ itemId, err: String(err).slice(0, 200) }, "ml_visits: anúncio pulado");
      }
    }

    for (const part of chunk(rows, 500)) {
      const { error: upErr } = await db()
        .from("ml_visits_daily")
        .upsert(part, { onConflict: "tenant_id,date,item_id" });
      if (upErr) throw new Error(`upsert ml_visits_daily: ${upErr.message}`);
    }
    addRows(rows.length);
    setCursor({ backfilled: true, lastRun: new Date().toISOString() });
    log.info({ linhas: rows.length, semVisitas }, "ml_visits: fim");
  });
}
