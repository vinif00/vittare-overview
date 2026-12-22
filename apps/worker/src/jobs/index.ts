import { syncOrders } from "./orders.js";
import { syncFinances } from "./finances.js";
import { syncTraffic } from "./traffic.js";
import { syncInventory } from "./inventory.js";
import { syncListings } from "./listings.js";
import { syncFeeEstimates } from "./fees.js";
import { syncAds } from "./ads.js";
import { syncPricing } from "./pricing.js";
import { syncPriceCycle } from "./priceCycle.js";
import { syncAbTest } from "./abTest.js";
import { syncReturns } from "./returns.js";
import { syncMlItems } from "./mlItems.js";
import { syncMlOrders } from "./mlOrders.js";
import { syncMlStock } from "./mlStock.js";
import { syncMlBilling } from "./mlBilling.js";
import { syncMlVisits } from "./mlVisits.js";
import { syncMlAds } from "./mlAds.js";
import { syncBriefing, syncBriefingSemanal } from "./briefing.js";
import { syncAlerts } from "./alerts.js";
import { syncVendasOntem } from "./vendasOntem.js";
import { syncPrune } from "./prune.js";
import { syncSourcing } from "./sourcing.js";
import { mlConfigured } from "../lib/env.js";

export const JOBS = {
  listings: syncListings,
  orders: syncOrders,
  finances: syncFinances,
  fee_estimates: syncFeeEstimates,
  inventory: syncInventory,
  traffic: syncTraffic,
  ads: syncAds,
  pricing: syncPricing,
  // Experimento de ciclo de preço (0078). Só age se houver linha ativa em price_cycles.
  price_cycle: syncPriceCycle,
  ab_test: syncAbTest,
  returns: syncReturns,
  // Canal Mercado Livre (apartado). Só entram no sync completo se mlConfigured() — ver FULL_SYNC_ORDER.
  ml_items: syncMlItems,
  ml_orders: syncMlOrders,
  ml_stock: syncMlStock,
  ml_billing: syncMlBilling,
  ml_visits: syncMlVisits,
  ml_ads: syncMlAds,
  alerts: syncAlerts,
  vendas_ontem: syncVendasOntem,
  // Manutenção: poda os payloads brutos para o banco não estourar o limite do plano (0027).
  prune: syncPrune,
  // Varredura do Keepa: gasta o saldo de token que houver e sai. Fora do sync completo — ela se
  // pauta pela recarga do bucket, não pelo ritmo dos jobs da Amazon.
  sourcing: syncSourcing,
  briefing: syncBriefing,
  briefing_semanal: syncBriefingSemanal,
} as const;
export type JobName = keyof typeof JOBS;

/** Ordem recomendada para um sync completo (listings primeiro para o mapa SKU existir). */
const AMAZON_SYNC_ORDER: JobName[] = ["listings", "orders", "finances", "fee_estimates", "inventory", "returns", "traffic", "ads", "pricing"];
const ML_SYNC_ORDER: JobName[] = ["ml_items", "ml_orders", "ml_stock", "ml_billing", "ml_visits", "ml_ads"];
export const FULL_SYNC_ORDER: JobName[] = mlConfigured()
  ? [...AMAZON_SYNC_ORDER, ...ML_SYNC_ORDER]
  : AMAZON_SYNC_ORDER;

// Evita rodar o mesmo job em paralelo (cron + "sincronizar agora")
const running = new Set<JobName>();
export async function runJobSafe(name: JobName) {
  if (running.has(name)) return { skipped: true };
  running.add(name);
  try { await JOBS[name](); return { skipped: false }; }
  finally { running.delete(name); }
}
export async function runFullSync() {
  for (const j of FULL_SYNC_ORDER) await runJobSafe(j);
}
