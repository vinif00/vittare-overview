/**
 * Poda dos payloads brutos — mantém o banco dentro do limite do plano.
 *
 * Em 13/09/2026 o banco chegou a 0,513 GB contra os 0,5 GB do free tier do Supabase, e passar do
 * limite coloca o projeto em somente-leitura — o que para este worker inteiro. A medição mostrou
 * que 77% de cada linha de `financial_events` é a coluna `raw`, que nenhuma view lê e que ainda é
 * duplicada (um item com 6 tipos de taxa grava 6 linhas com a mesma ItemFeeList).
 *
 * O vazamento contínuo é o `pricing:itemOffers`: o job `pricing` roda de hora em hora e grava 79
 * payloads de ~1 KB que ninguém lê depois de virarem `sku_pricing` — ~60 MB/mês.
 *
 * A política de retenção vive na tabela `raw_retention` (migration 0027), não aqui: assim dá para
 * ajustar um prazo pelo SQL Editor sem redeploy.
 *
 * ⚠️ Isto marca linhas como mortas; quem devolve espaço ao disco é o VACUUM FULL, que não roda
 * dentro de função nem de transação. Ver o rodapé da 0027 para o passo manual — é raro e só vale
 * a pena depois de uma poda grande.
 */
import { db } from "../lib/supabase.js";
import { runJob } from "../lib/syncRun.js";
import { log } from "../lib/logger.js";

type PruneRow = { o_que: string; linhas: number };

export async function syncPrune() {
  return runJob("prune", async ({ addRows }) => {
    const { data, error } = await db().rpc("prune_raw");
    if (error) {
      // Sem a 0027 aplicada a função não existe: avisa e não derruba o cron.
      log.warn({ err: error.message }, "prune: prune_raw falhou (migration 0027 aplicada?)");
      return;
    }
    const rows = (data ?? []) as PruneRow[];
    if (!rows.length) { log.info("prune: nada a podar"); return; }
    for (const r of rows) {
      addRows(Number(r.linhas));
      log.info({ alvo: r.o_que, linhas: Number(r.linhas) }, "prune: podado");
    }
  });
}
