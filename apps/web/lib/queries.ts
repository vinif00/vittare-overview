import { createClient } from "@/lib/supabase/server";
import type { DailyPnl, DailyUnits, StockCoverage, ProductSummary30d, SyncRun, Settings, AmazonOrder, AdsDaily, SkuPricing } from "@amz/db";
import { daysAgoISO } from "./format";

// RLS garante que só o tenant do usuário logado é retornado — não precisamos filtrar tenant_id aqui.

export async function getDailyPnl(days: number): Promise<DailyPnl[]> {
  const sb = await createClient();
  const { data } = await sb.from("v_daily_pnl").select("*").gte("date", daysAgoISO(days)).order("date", { ascending: true });
  return (data ?? []) as DailyPnl[];
}

/**
 * P&L diário por intervalo de datas (Visão geral com período personalizado).
 * `limit` alto de propósito: um ano são ~365 linhas e o padrão do PostgREST cortaria em silêncio
 * se um dia o histórico crescer — um gráfico truncado sem aviso é pior que uma consulta lenta.
 */
export async function getDailyPnlRange(from: string, to: string): Promise<DailyPnl[]> {
  const sb = await createClient();
  const { data } = await sb.from("v_daily_pnl").select("*")
    .gte("date", from).lte("date", to)
    .order("date", { ascending: true }).limit(4000);
  return (data ?? []) as DailyPnl[];
}

export async function getDailyUnits(days: number): Promise<DailyUnits[]> {
  const sb = await createClient();
  const { data } = await sb.from("v_daily_units").select("*").gte("date", daysAgoISO(days)).order("date");
  return (data ?? []) as DailyUnits[];
}

export async function getStockCoverage(): Promise<StockCoverage[]> {
  const sb = await createClient();
  const { data } = await sb.from("v_stock_coverage").select("*").order("days_left", { ascending: true, nullsFirst: false });
  return (data ?? []) as StockCoverage[];
}

export async function getProductSummary(): Promise<ProductSummary30d[]> {
  const sb = await createClient();
  const { data, error } = await sb.from("v_product_summary_30d").select("*").order("revenue30", { ascending: false });
  if (error) console.error("getProductSummary falhou:", error.message);
  return (data ?? []) as ProductSummary30d[];
}

export async function getRecentOrders(limit = 100): Promise<AmazonOrder[]> {
  const sb = await createClient();
  const { data } = await sb.from("amazon_orders").select("*").order("purchase_date", { ascending: false }).limit(limit);
  return (data ?? []) as AmazonOrder[];
}

export async function getSyncRuns(limit = 30): Promise<SyncRun[]> {
  const sb = await createClient();
  const { data } = await sb.from("sync_runs").select("*").order("started_at", { ascending: false }).limit(limit);
  return (data ?? []) as SyncRun[];
}

export async function getLastSyncAt(): Promise<string | null> {
  const sb = await createClient();
  const { data } = await sb.from("sync_runs").select("finished_at").eq("status", "ok").order("finished_at", { ascending: false }).limit(1).maybeSingle();
  return data?.finished_at ?? null;
}

export async function getSettings(): Promise<Settings | null> {
  const sb = await createClient();
  const { data } = await sb.from("settings").select("*").maybeSingle();
  return data as Settings | null;
}

export async function getSkuMap() {
  const sb = await createClient();
  const { data } = await sb.from("sku_map").select("*").order("seller_sku");
  return data ?? [];
}

export async function getAdsDaily(days: number): Promise<AdsDaily[]> {
  const sb = await createClient();
  const { data } = await sb.from("ads_daily").select("date, campaign_id, campaign_name, ad_group_id, asin, impressions, clicks, spend, sales_7d, orders_7d")
    .gte("date", daysAgoISO(days)).order("date", { ascending: true }).limit(20000);
  return (data ?? []) as AdsDaily[];
}

/**
 * Preços e margens por SKU — lê a materialização (0033), não a view viva.
 *
 * A `v_sku_pricing` leva 8.004 ms contra o statement timeout de 8.000 ms do Supabase: estava
 * exatamente na borda, e estourava sempre que o job `pricing` escrevia em `sku_pricing` (a tabela
 * que ela lê) — que é justamente o que acontece ao clicar em "Igualar"/"Subir" na tela. Como o
 * `data ?? []` abaixo transforma erro em lista vazia, a tela mostrava "sem dados de preço" sem
 * nenhum aviso de que havia falhado.
 */
export async function getSkuPricing(): Promise<SkuPricing[]> {
  const sb = await createClient();
  const { data, error } = await sb.from("v_sku_pricing_cached").select("*");
  // O `?? []` é proposital para não derrubar a página inteira, mas silenciar por completo foi o que
  // tornou o problema acima invisível por semanas. Ao menos deixa rastro no log do servidor.
  if (error) console.error("getSkuPricing falhou:", error.message);
  return (data ?? []) as SkuPricing[];
}

export interface PriceChange { id: number; seller_sku: string; old_price: number | null; new_price: number; status: string; error: string | null; requested_at: string; applied_at: string | null }
/** Última alteração de preço por SKU (auditoria do botão Igualar/Subir). */
export async function getLastPriceChanges(): Promise<Map<string, PriceChange>> {
  const sb = await createClient();
  const { data } = await sb.from("price_changes").select("id, seller_sku, old_price, new_price, status, error, requested_at, applied_at").order("requested_at", { ascending: false }).limit(300);
  const m = new Map<string, PriceChange>();
  for (const r of (data ?? []) as PriceChange[]) if (!m.has(r.seller_sku)) m.set(r.seller_sku, r);
  return m;
}
