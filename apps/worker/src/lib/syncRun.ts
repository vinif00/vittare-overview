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

export async function refreshDashboard(job: string) {
  const ml = ML_REFRESH_AFTER.has(job);
  if (!ml && !REFRESH_AFTER.has(job)) return;
  const fn = ml ? "refresh_ml_dashboard" : "refresh_dashboard";
  const t = Date.now();
  const { error } = await db().rpc(fn);
  if (error) log.warn({ job, fn, err: error.message }, `${fn} falhou (migration aplicada?)`);
  else log.info({ job, fn, ms: Date.now() - t }, "dashboard atualizado");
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
