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
    agendarRefresh(job); // não espera: agrega com os jobs vizinhos e roda em background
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
 * Refresh dos caches materializados — agregado, e só dos passos que o sync realmente mexeu.
 *
 * O refresh NUNCA é incremental: `refresh materialized view` reconstrói a view inteira do zero, e o
 * `concurrently` nem torna isso mais barato (monta a versão nova completa e depois aplica a
 * diferença — custa mais CPU, em troca de não travar a leitura). Medido em produção em 13/09/2026,
 * com 12.831 pedidos e ~139 mil eventos financeiros:
 *
 *     mv_product_unit_cost     1,5 s
 *     mv_sale_cost            26,6 s   ← fila FIFO dos dois canais, do primeiro lote até hoje
 *     mv_order_item_margin    47,4 s
 *     mv_ads_spend_daily      18,0 s
 *     mv_ml_order_item_margin  2,5 s
 *
 * Ou seja ~94 s por refresh completo da Amazon. Como `refreshDashboard` era chamado ao fim de CADA
 * job, o cron gastava ~50 min/dia recalculando o mesmo ano inteiro — e o ciclo `orders` → `finances`
 * (que rodam em sequência a cada 2 h) disparava dois refreshes completos com segundos de diferença,
 * sendo que o primeiro era jogado fora.
 *
 * Duas economias, ambas sem mudar o resultado:
 *   1. AGREGAÇÃO por tempo: cada job pede o refresh e a execução espera DEBOUNCE_MS de silêncio.
 *      Jobs que terminam nesse meio tempo entram no mesmo refresh. `orders` + `finances` viram um.
 *   2. PASSOS SOB DEMANDA: só refresca o que o conjunto de jobs pode ter mexido (ver PASSO_POR_JOB).
 *
 * O preço da agregação: o refresh deixa de ser aguardado pelo job, então um worker que reinicia
 * dentro da janela perde aquele refresh. É barato — o próximo job refaz — e nada de errado fica
 * gravado, porque matview desatualizada é foto velha, não dado corrompido.
 */
// `pricing` entra aqui desde a 0033: ele escreve em `sku_pricing`, que alimenta mv_sku_pricing.
// Antes disso a tela de Produtos lia a view viva e estourava o timeout justamente quando o job
// estava escrevendo — ou seja, sempre que se mexia num preço.
const REFRESH_AFTER = new Set(["orders", "finances", "fee_estimates", "listings", "inventory", "returns", "ads", "pricing"]);
// Canal Mercado Livre: cache próprio (mv_ml_order_item_margin, migration 0018).
const ML_REFRESH_AFTER = new Set(["ml_orders", "ml_billing", "ml_items", "ml_ads"]);

/**
 * Que matviews cada job pode ter invalidado. A ordem do array final é a das dependências:
 * mv_sale_cost (custo FIFO por venda) alimenta as duas margens, então vem antes delas.
 *
 * `mv_ads_spend_daily` entra em `ads` E em `finances`: a view lê `ads_daily` e também
 * `financial_events` (fee_type like '%Advertising%' / event_group 'ProductAdsPayment'), que é o
 * fallback de quando não há Ads API. Limitá-la ao job `ads` congelaria esse fallback.
 */
const ORDEM_DOS_PASSOS = [
  "refresh_mv_product_unit_cost",
  "refresh_mv_sale_cost",
  "refresh_mv_order_item_margin",
  "refresh_mv_ml_order_item_margin",
  "refresh_mv_ads_spend_daily",
  "refresh_mv_sku_pricing",
  "refresh_mv_daily_units",
  "refresh_mv_daily_pnl",
  "refresh_mv_stock_coverage",
  "refresh_mv_product_summary_30d",
  "refresh_mv_ml_daily_units",
  "refresh_mv_ml_daily_pnl",
  "refresh_mv_ml_stock_coverage",
  "refresh_mv_ml_product_summary_30d",
] as const;

function passosPara(jobs: Set<string>): string[] {
  // `pricing` roda de hora em hora e NÃO mexe em venda, custo nem taxa — só no preço de oferta.
  // Se ele disparasse os passos pesados, seriam ~94 s de refresh por hora sem nada para recalcular.
  const amazonPesado = [...jobs].some((j) => REFRESH_AFTER.has(j) && j !== "pricing");
  const ml = [...jobs].some((j) => ML_REFRESH_AFTER.has(j));
  const passos = new Set<string>();
  // Custo de reposição e fila FIFO: qualquer venda ou compra nova muda os dois.
  if (amazonPesado) passos.add("refresh_mv_product_unit_cost");
  if (amazonPesado || ml) passos.add("refresh_mv_sale_cost");
  if (amazonPesado) passos.add("refresh_mv_order_item_margin");
  if (ml) passos.add("refresh_mv_ml_order_item_margin");
  if (jobs.has("ads") || jobs.has("finances")) passos.add("refresh_mv_ads_spend_daily");
  // Preço (0033): muda com o job `pricing`, e também quando custo ou taxa mudam — a margem por
  // SKU sai de `v_product_unit_cost_cached` + `v_sku_fee_profile`, não só da oferta.
  if (amazonPesado || jobs.has("pricing")) passos.add("refresh_mv_sku_pricing");
  // Fotos das telas (0086). Unidades e P&L leem a margem já gravada; estoque lê as unidades;
  // o resumo de Produtos lê unidades e estoque. Sem estas fotos a visita recalcula a view viva.
  if (amazonPesado) {
    passos.add("refresh_mv_daily_units");
    passos.add("refresh_mv_daily_pnl");
    passos.add("refresh_mv_stock_coverage");
    passos.add("refresh_mv_product_summary_30d");
  }
  if (ml) {
    passos.add("refresh_mv_ml_daily_units");
    passos.add("refresh_mv_ml_daily_pnl");
    passos.add("refresh_mv_ml_stock_coverage");
    passos.add("refresh_mv_ml_product_summary_30d");
  }
  return ORDEM_DOS_PASSOS.filter((p) => passos.has(p));
}

/** Executa os passos em sequência. Um passo que falha não impede os outros: cache velho é melhor que nenhum. */
async function executarPassos(jobs: Set<string>) {
  const steps = passosPara(jobs);
  if (!steps.length) return;
  const alvo = [...jobs].join("+");
  const t0 = Date.now();
  let failed = 0;
  for (const fn of steps) {
    const t = Date.now();
    const { error } = await db().rpc(fn);
    if (error) { failed++; log.warn({ jobs: alvo, fn, ms: Date.now() - t, err: error.message }, `${fn} falhou (migration 0026 aplicada?)`); }
    else log.info({ jobs: alvo, fn, ms: Date.now() - t }, "cache atualizado");
  }
  if (failed) log.warn({ jobs: alvo, failed, steps: steps.length, ms: Date.now() - t0 }, "dashboard atualizado parcialmente");
  else log.info({ jobs: alvo, steps: steps.length, ms: Date.now() - t0 }, "dashboard atualizado");
}

/** Quanto tempo esperar por mais jobs antes de refrescar. Cobre o `orders` → `finances` do cron. */
const DEBOUNCE_MS = Number(process.env.REFRESH_DEBOUNCE_MS ?? 60_000);

const jobsPendentes = new Set<string>();
let timer: NodeJS.Timeout | null = null;
let rodando = false;

/**
 * Pede um refresh. Volta na hora: quem chama nunca espera os ~94 s.
 * Chamado ao fim de cada job e pelo `POST /refresh` do site (vincular SKU, salvar regras).
 */
export function agendarRefresh(job: string) {
  if (!REFRESH_AFTER.has(job) && !ML_REFRESH_AFTER.has(job)) return;
  jobsPendentes.add(job);
  if (timer) clearTimeout(timer);           // chegou outro job: espera mais um pouco e junta tudo
  timer = setTimeout(() => { void dispararRefresh(); }, DEBOUNCE_MS);
}

async function dispararRefresh() {
  timer = null;
  // Já tem um rodando: os jobs ficam em jobsPendentes e entram no próximo ciclo, logo abaixo.
  if (rodando || !jobsPendentes.size) return;
  rodando = true;
  try {
    while (jobsPendentes.size) {
      const lote = new Set(jobsPendentes);
      jobsPendentes.clear();
      await executarPassos(lote);
    }
  } catch (err) {
    log.warn({ err: err instanceof Error ? err.message : String(err) }, "refresh falhou");
  } finally {
    rodando = false;
  }
}

/**
 * Roda agora o refresh pendente e espera terminar, ignorando o debounce.
 * Para o CLI (`npm run sync -- <job>`), onde o processo morre antes do timer disparar.
 */
export async function flushRefresh() {
  if (timer) { clearTimeout(timer); timer = null; }
  // Um refresh já em curso precisa terminar antes: senão o pedido explícito volta sem foto nova.
  while (rodando) await new Promise((r) => setTimeout(r, 400));
  await dispararRefresh();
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
