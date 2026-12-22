/**
 * Worker: agenda os jobs (node-cron) e expõe um HTTP mínimo para
 *   GET  /health
 *   POST /sync?job=<nome|all>   (header: x-sync-secret) — usado pelo botão "Sincronizar agora"
 * Fuso: TZ do .env (America/Sao_Paulo).
 */
import http from "node:http";
import cron from "node-cron";
import { env, mlConfigured, telegramConfiguredEnv, keepaConfigured } from "./lib/env.js";
import { log } from "./lib/logger.js";
import { JOBS, runJobSafe, runFullSync, type JobName } from "./jobs/index.js";
import { setPrice } from "./lib/pricing.js";
import { db } from "./lib/supabase.js";
import { agendarRefresh, flushRefresh } from "./lib/syncRun.js";

const e = env();
const tz = e.TZ;

// ---- Agenda ----
const every2h = "0 */2 * * *";
cron.schedule(every2h, () => runJobSafe("orders").then(() => runJobSafe("finances")), { timezone: tz });
cron.schedule("0 */6 * * *", () => runJobSafe("inventory"), { timezone: tz });
cron.schedule("0 5 * * *", () => runJobSafe("listings").then(() => runJobSafe("fee_estimates")), { timezone: tz });
cron.schedule("0 6 * * *", () => runJobSafe("traffic"), { timezone: tz });
cron.schedule("0 7 * * *", () => runJobSafe("ads"), { timezone: tz });
cron.schedule("15 * * * *", () => runJobSafe("pricing"), { timezone: tz });
cron.schedule("* * * * *", () => runJobSafe("price_cycle"), { timezone: tz });      // a cada 1 min; no-op sem ciclo ativo (0078)
cron.schedule("* * * * *", () => runJobSafe("ab_test"), { timezone: tz });          // a cada 1 min; no-op sem teste A/B aberto (0088)
cron.schedule("30 6 * * *", () => runJobSafe("returns"), { timezone: tz });
// Manutenção: poda diária dos payloads brutos (0027). Fora do horário dos syncs pesados.
cron.schedule("45 4 * * *", () => runJobSafe("prune"), { timezone: tz });
// Sourcing: a varredura do Keepa gasta o saldo de token que houver e sai. De 15 em 15 minutos
// porque a recarga é de 1 token/min — cada execução encontra ~15. Quem não tem saldo sai na hora,
// consultando só o `/token`, que é de graça. Sem KEEPA_API_KEY, nenhum cron é criado.
if (keepaConfigured()) {
  cron.schedule("*/15 * * * *", () => runJobSafe("sourcing"), { timezone: tz });
  log.info({ tz }, "cron do sourcing agendado: varredura do Keepa a cada 15 min");
}

// Telegram: alertas duros (SQL) e briefing analítico (Claude). Só com o bot configurado.
if (telegramConfiguredEnv()) {
  cron.schedule("0 7 * * *", () => runJobSafe("briefing"), { timezone: tz });
  cron.schedule("15 7 * * *", () => runJobSafe("vendas_ontem"), { timezone: tz });
  cron.schedule("30 8 * * *", () => runJobSafe("alerts"), { timezone: tz });
  cron.schedule("30 18 * * *", () => runJobSafe("alerts"), { timezone: tz });
  cron.schedule("0 9 * * 0", () => runJobSafe("briefing_semanal"), { timezone: tz });
  log.info({ tz }, "cron do Telegram agendado: briefing 07:00 | vendas ontem 07:15 | alertas 08:30 e 18:30 | análise semanal domingo 09:00");
}

log.info({ tz }, "cron agendado: orders+finances 2h | inventory 6h | prune 04:45 | listings+fees 05:00 | traffic 06:00 | returns 06:30 | ads 07:00 | pricing :15");

// Canal Mercado Livre — só quando as ML_* existem (produção não tem: nenhum cron novo é criado).
if (mlConfigured()) {
  cron.schedule("20 * * * *", () => runJobSafe("ml_orders"), { timezone: tz });
  cron.schedule("50 */6 * * *", () => runJobSafe("ml_stock"), { timezone: tz });
  cron.schedule("10 5 * * *", () => runJobSafe("ml_items"), { timezone: tz });
  cron.schedule("40 6 * * *", () => runJobSafe("ml_visits"), { timezone: tz });
  cron.schedule("0 9 * * *", () => runJobSafe("ml_billing"), { timezone: tz });
  cron.schedule("50 6 * * *", () => runJobSafe("ml_ads"), { timezone: tz });
  log.info({ tz }, "cron do Mercado Livre agendado: ml_orders :20 | ml_stock 6h | ml_items 05:10 | ml_visits 06:40 | ml_ads 06:50 | ml_billing 09:00");
}

// ---- Sync inicial ao subir ----
// Só em produção (Railway: NODE_ENV=production no Dockerfile) ou com RUN_ON_START=true.
// Em dev o `tsx watch` reinicia a cada edição de arquivo e dispararia um sync completo toda vez (queima cota da Amazon).
// Execuções que ficaram "running" de um processo anterior (deploy/reinício) nunca vão terminar → marca como erro.
//
// A referência é o INSTANTE EM QUE ESTE PROCESSO SUBIU, não "10 minutos atrás" como antes: nenhum
// job desta instância pode ter começado antes dela existir, então todo `running` anterior é órfão,
// por mais recente que seja. Com a régua de 10 min, um job morto no meio de um deploy ficava
// `running` para sempre — aconteceu em 13/09/2026 com o `traffic`, que morreu 2 min antes do worker
// novo subir e escapou da limpeza. Pior que o registro sujo: `alerts` só procura status `error`,
// então um job travado em `running` é justamente o que ninguém é avisado.
const subiuEm = new Date().toISOString();
db().from("sync_runs").update({ status: "error", finished_at: subiuEm, error: "interrompido (worker reiniciou)" })
  .eq("status", "running").lt("started_at", subiuEm)
  .then(({ error, count }) => {
    if (error) log.warn({ err: error.message }, "limpeza de sync_runs falhou");
    else if (count) log.info({ orfaos: count }, "sync_runs órfãos marcados como erro");
  });

const runOnStart = process.env.RUN_ON_START === "true" || (process.env.NODE_ENV === "production" && process.env.RUN_ON_START !== "false");
if (runOnStart) {
  runFullSync().catch((err) => log.error({ err }, "sync inicial falhou"));
} else {
  log.info("dev: sem sync na largada (use `npm run sync -- <job>` ou o cron)");
}

// ---- HTTP ----
http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (req.method === "GET" && url.pathname === "/health") {
    res.writeHead(200, { "content-type": "application/json" }); return void res.end(JSON.stringify({ ok: true, ts: new Date().toISOString() }));
  }
  if (req.method === "POST" && url.pathname === "/sync") {
    if (req.headers["x-sync-secret"] !== e.SYNC_SECRET) { res.writeHead(401); return void res.end(); }
    const job = url.searchParams.get("job") ?? "all";
    if (job !== "all" && !(job in JOBS)) { res.writeHead(400); return void res.end("job inválido"); }
    // responde já e roda em background
    res.writeHead(202, { "content-type": "application/json" }); res.end(JSON.stringify({ started: job }));
    if (job === "all") runFullSync().catch(() => {}); else runJobSafe(job as JobName).catch(() => {});
    return;
  }
  // POST /refresh?canal=amazon|ml  (header: x-sync-secret) — o site pede para recalcular os caches
  // depois de vincular um SKU ou salvar as regras.
  //
  // Por que não deixar o site chamar refresh_dashboard() direto: depois da 0026 a função realmente
  // executa (antes morria nos 8 s do PostgREST e o cache nunca atualizava), e reconstruir a fila
  // FIFO dos dois canais + a matview de 11 mil linhas leva ~1 min. Vinculando 12 SKUs, isso era
  // 12 minutos de espera na tela — e a Vercel mata a server action no meio do caminho.
  // Aqui responde 202 na hora e refresca em background, onde não existe limite de HTTP.
  if (req.method === "POST" && url.pathname === "/refresh") {
    if (req.headers["x-sync-secret"] !== e.SYNC_SECRET) { res.writeHead(401); return void res.end(); }
    const canal = url.searchParams.get("canal") === "ml" ? "ml_orders" : "orders";
    // agora=1: o botão Atualizar do site. Pula o debounce de 60 s e refresca em background.
    const agora = url.searchParams.get("agora") === "1";
    res.writeHead(202, { "content-type": "application/json" }); res.end(JSON.stringify({ refreshing: canal, agora }));
    agendarRefresh(canal);
    if (agora) void flushRefresh();
    return;
  }
  // POST /price  { sku, price, reason? }  (header: x-sync-secret) — botão "Igualar" / edição de preço no site
  if (req.method === "POST" && url.pathname === "/price") {
    if (req.headers["x-sync-secret"] !== e.SYNC_SECRET) { res.writeHead(401); return void res.end(); }
    let body = "";
    for await (const chunk of req) body += chunk;
    try {
      const { sku, price, reason, requestedBy } = JSON.parse(body || "{}") as { sku?: string; price?: number; reason?: string; requestedBy?: string };
      if (!sku || !(Number(price) > 0)) { res.writeHead(400); return void res.end("sku e price obrigatórios"); }
      const result = await setPrice(sku, Number(price), { reason, requestedBy });
      res.writeHead(result.status === "ACCEPTED" ? 200 : 422, { "content-type": "application/json" });
      return void res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(500, { "content-type": "application/json" });
      return void res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
  }
  res.writeHead(404); res.end();
}).listen(e.WORKER_PORT, () => log.info({ port: e.WORKER_PORT }, "worker http up"));
