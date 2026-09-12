import { syncOrders } from "./orders.js";
import { syncFinances } from "./finances.js";
import { syncTraffic } from "./traffic.js";
import { syncInventory } from "./inventory.js";
import { syncListings } from "./listings.js";
import { syncFeeEstimates } from "./fees.js";
import { syncAds } from "./ads.js";
import { syncPricing } from "./pricing.js";
import { syncReturns } from "./returns.js";

export const JOBS = {
  listings: syncListings,
  orders: syncOrders,
  finances: syncFinances,
  fee_estimates: syncFeeEstimates,
  inventory: syncInventory,
  traffic: syncTraffic,
  ads: syncAds,
  pricing: syncPricing,
  returns: syncReturns,
} as const;
export type JobName = keyof typeof JOBS;

/** Ordem recomendada para um sync completo (listings primeiro para o mapa SKU existir). */
export const FULL_SYNC_ORDER: JobName[] = ["listings", "orders", "finances", "fee_estimates", "inventory", "returns", "traffic", "ads", "pricing"];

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
