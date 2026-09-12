/**
 * Faturamento do Mercado Livre → `ml_billing_charges` (as taxas REAIS, fechadas).
 *
 * `/orders/search` já traz a comissão estimada (`sale_fee`), mas o que o ML de fato cobrou só
 * aparece no fechamento do período. Cada linha de detalhe vem com o pedido e o anúncio, o que
 * permite atribuir a taxa real ao item vendido (é o equivalente ao `finances` da Amazon).
 *
 * Tipos vistos na conta (detail_sub_type):
 *   CVVML  comissão de venda          CVVPRC custo por cobrar no Mercado Pago
 *   CVVFNU taxa de recebimento        CFONPN taxa de parcelamento
 *   CFFE   frete extra/intermunicipal CXDE   frete extra (envio flex/coleta)
 *   CFWA   armazenamento no Full      PADS   publicidade (sem pedido associado)
 *   B****  estornos/bonificações (detail_type = BONUS)
 *
 * Sinal gravado: cobrança fica NEGATIVA e estorno POSITIVO, igual à convenção da Amazon
 * (`financial_events`), para a margem ser sempre uma soma.
 *
 * Rate limit: os endpoints de billing são bem mais apertados que o resto da API (429 fácil),
 * por isso as páginas são buscadas em série com pausa.
 *
 * Docs: https://developers.mercadolivre.com.br/pt_br/relatorios-de-faturamento
 */
import { mlRequest } from "../meli/client.js";
import { db } from "../lib/supabase.js";
import { env } from "../lib/env.js";
import { runJob } from "../lib/syncRun.js";
import { chunk, num, sleep } from "../lib/util.js";
import { log } from "../lib/logger.js";

interface Detail {
  charge_info?: {
    detail_id?: number;
    creation_date_time?: string;
    transaction_detail?: string;
    detail_amount?: number;
    detail_type?: "CHARGE" | "BONUS" | string;
    detail_sub_type?: string;
  };
  sales_info?: { order_id?: number }[] | null;
  items_info?: { item_id?: string }[] | null;
  document_info?: { document_id?: number } | null;
  currency_info?: { currency_id?: string } | null;
}

const PAGE = 150;
const PAUSA_MS = 1200;          // o billing devolve 429 com facilidade
const PERIODOS_PADRAO = 13;     // o ML guarda 12 meses

/** Chaves de período (primeiro dia de cada mês), da mais recente para trás. */
function periodKeys(n: number): string[] {
  const keys: string[] = [];
  const d = new Date();
  d.setUTCDate(1);
  for (let i = 0; i < n; i++) {
    keys.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`);
    d.setUTCMonth(d.getUTCMonth() - 1);
  }
  return keys;
}

export async function syncMlBilling() {
  return runJob("ml_billing", async ({ cursor, setCursor, addRows }) => {
    const tenantId = env().TENANT_ID;

    // Primeira execução: 13 períodos. Depois: só o mês corrente e o anterior (o resto já fechou).
    const jaFezBackfill = Boolean(cursor?.backfilled);
    const keys = periodKeys(jaFezBackfill ? 2 : PERIODOS_PADRAO);
    log.info({ periodos: keys.length, backfill: !jaFezBackfill }, "ml_billing: início");

    let total = 0;
    for (const key of keys) {
      const linhas = await fetchPeriod(key);
      if (!linhas.length) continue;

      const rows = linhas.map((d) => {
        const c = d.charge_info ?? {};
        const bruto = num(c.detail_amount);
        return {
          tenant_id: tenantId,
          charge_id: String(c.detail_id ?? `${key}-${c.creation_date_time}-${c.detail_sub_type}-${bruto}`),
          period_key: key,
          document_id: d.document_info?.document_id ? String(d.document_info.document_id) : null,
          order_id: d.sales_info?.[0]?.order_id ? String(d.sales_info[0].order_id) : null,
          item_id: d.items_info?.[0]?.item_id ?? null,
          charge_type: c.detail_sub_type ?? null,
          detail: c.transaction_detail ?? null,
          // CHARGE = custo (negativo); BONUS = estorno (positivo)
          amount: c.detail_type === "BONUS" ? bruto : -bruto,
          currency: d.currency_info?.currency_id ?? "BRL",
          charged_at: c.creation_date_time ? `${c.creation_date_time}Z` : null,
          raw: d as unknown,
          synced_at: new Date().toISOString(),
        };
      });

      for (const part of chunk(rows, 300)) {
        const { error } = await db().from("ml_billing_charges").upsert(part, { onConflict: "tenant_id,charge_id" });
        if (error) throw new Error(`upsert ml_billing_charges: ${error.message}`);
      }
      total += rows.length;
      addRows(rows.length);
      log.info({ key, linhas: rows.length }, "ml_billing: período gravado");
    }

    setCursor({ backfilled: true, lastRun: new Date().toISOString() });
    log.info({ linhas: total }, "ml_billing: fim");
  });
}

async function fetchPeriod(key: string): Promise<Detail[]> {
  const out: Detail[] = [];
  for (let offset = 0; ; offset += PAGE) {
    let page: { results?: Detail[]; total?: number };
    try {
      page = await mlRequest({
        path: `/billing/integration/periods/key/${key}/group/ML/details`,
        query: { document_type: "BILL", limit: PAGE, offset },
        maxRetries: 8,
      });
    } catch (err) {
      // Período sem fatura (conta nova, mês ainda não gerado) devolve 404/422 — não é erro do job.
      log.warn({ key, offset, err: String(err).slice(0, 200) }, "ml_billing: período pulado");
      break;
    }
    const rows = page.results ?? [];
    out.push(...rows);
    const total = page.total ?? 0;
    if (!rows.length || offset + rows.length >= total) break;
    await sleep(PAUSA_MS);
  }
  return out;
}
