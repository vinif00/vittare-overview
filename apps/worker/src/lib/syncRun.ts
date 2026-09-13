import { db } from "./supabase.js";
import { env } from "./env.js";
import { log } from "./logger.js";

/** Envolve um job: registra em sync_runs, captura erro, persiste cursor. */
export async function runJob<T>(
  job: string,
  fn: (ctx: { cursor: Record<string, unknown> | null; setCursor: (c: Record<string, unknown>) => void; addRows: (n: number) => void }) => Promise<T>,
): Promise<T | undefined> {
  const tenantId = env().TENANT_ID;
  const started = Date.now();

  const { data: run } = await db().from("sync_runs").insert({ tenant_id: tenantId, job }).select("id").single();
  const { data: cur } = await db().from("sync_cursors").select("cursor").eq("tenant_id", tenantId).eq("job", job).maybeSingle();

  let rows = 0;
  let newCursor: Record<string, unknown> | null = null;
  log.info({ job, cursor: cur?.cursor }, "job start");

  try {
    const result = await fn({
      cursor: (cur?.cursor as Record<string, unknown>) ?? null,
      setCursor: (c) => (newCursor = c),
      addRows: (n) => (rows += n),
    });
    if (newCursor) {
      await db().from("sync_cursors").upsert({ tenant_id: tenantId, job, cursor: newCursor, updated_at: new Date().toISOString() });
    }
    await db().from("sync_runs").update({ status: "ok", finished_at: new Date().toISOString(), rows_written: rows, cursor: newCursor }).eq("id", run!.id);
    log.info({ job, rows, ms: Date.now() - started }, "job ok");
    await refreshDashboard(job);
    return result;
  } catch (err) {
    const message = err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : String(err);
    // O cursor só é setado depois que os dados já foram persistidos → seguro salvar mesmo com erro (retoma de onde parou).
    if (newCursor) {
      await db().from("sync_cursors").upsert({ tenant_id: tenantId, job, cursor: newCursor, updated_at: new Date().toISOString() });
    }
    await db().from("sync_runs").update({ status: "error", finished_at: new Date().toISOString(), rows_written: rows, error: message.slice(0, 4000) }).eq("id", run!.id);
    log.error({ job, err: message }, "job error");
    await notifyFailure(job, message);
    return undefined;
  }
}

/**
 * Atualiza a materialização da margem (migration 0005). Jobs que não mexem em pedidos/taxas/custo não precisam.
 * Se a migration ainda não foi aplicada, só loga um aviso.
 */
const REFRESH_AFTER = new Set(["orders", "finances", "fee_estimates", "listings", "inventory", "returns", "ads"]);
// Canal Mercado Livre: cache próprio (mv_ml_order_item_margin, migration 0018) e função própria.
// Um canal nunca dispara o refresh do outro.
const ML_REFRESH_AFTER = new Set(["ml_orders", "ml_billing", "ml_items", "ml_ads"]);

// Um passo por chamada (migration 0026). Antes era uma RPC só com 4 (Amazon) / 2 (ML) refreshes
// dentro; depois do backfill de 1 ano o conjunto passou a estourar o statement timeout e o site
// ficava com a foto antiga. Separado, um passo lento não derruba os outros e o log diz qual foi.
// A ordem importa: mv_sale_cost (custo FIFO por venda) alimenta as duas margens.
const REFRESH_STEPS = [
  "refresh_mv_product_unit_cost",
  "refresh_mv_sale_cost",
  "refresh_mv_order_item_margin",
  "refresh_mv_ads_spend_daily",
];
const ML_REFRESH_STEPS = ["refresh_mv_sale_cost", "refresh_mv_ml_order_item_margin"];

export async function refreshDashboard(job: string) {
  const ml = ML_REFRESH_AFTER.has(job);
  if (!ml && !REFRESH_AFTER.has(job)) return;
  const steps = ml ? ML_REFRESH_STEPS : REFRESH_STEPS;
  const t0 = Date.now();
  let failed = 0;
  for (const fn of steps) {
    const t = Date.now();
    const { error } = await db().rpc(fn);
    // Segue para o próximo passo mesmo com erro: um cache velho é melhor que quatro.
    if (error) { failed++; log.warn({ job, fn, ms: Date.now() - t, err: error.message }, `${fn} falhou (migration 0026 aplicada?)`); }
    else log.info({ job, fn, ms: Date.now() - t }, "cache atualizado");
  }
  if (failed) log.warn({ job, failed, steps: steps.length, ms: Date.now() - t0 }, "dashboard atualizado parcialmente");
  else log.info({ job, ms: Date.now() - t0 }, "dashboard atualizado");
}

/**
 * Refresh pedido pelo site (POST /refresh), com coalescência.
 *
 * Vincular 12 SKUs em sequência dispararia 12 refreshes completos enfileirados. Aqui, enquanto um
 * está rodando, os pedidos que chegam viram UM único refresh extra no fim — que é o suficiente,
 * porque o refresh recalcula tudo de qualquer jeito e só o resultado final importa.
 */
const refreshPendente = new Set<string>();
const refreshRodando = new Set<string>();

export async function agendarRefresh(job: string) {
  if (refreshRodando.has(job)) { refreshPendente.add(job); return; }
  refreshRodando.add(job);
  try {
    do {
      refreshPendente.delete(job);
      await refreshDashboard(job);
    } while (refreshPendente.has(job));
  } catch (err) {
    log.warn({ job, err: err instanceof Error ? err.message : String(err) }, "refresh sob demanda falhou");
  } finally {
    refreshRodando.delete(job);
  }
}

async function notifyFailure(job: string, message: string) {
  const e = env();
  if (!e.TELEGRAM_BOT_TOKEN || !e.TELEGRAM_CHAT_ID) return;
  try {
    await fetch(`https://api.telegram.org/bot${e.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: e.TELEGRAM_CHAT_ID, text: `⚠️ Sync "${job}" falhou:\n${message.slice(0, 500)}` }),
    });
  } catch { /* ignore */ }
}

export async function saveRaw(source: string, key: string | null, payload: unknown) {
  await db().from("raw_payloads").insert({ tenant_id: env().TENANT_ID, source, key, payload });
}
