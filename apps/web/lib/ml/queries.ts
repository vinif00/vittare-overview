// Leituras do canal Mercado Livre. Arquivo separado de lib/queries.ts (Amazon) de propósito:
// os canais são apartados e nenhuma tela mistura os dois. RLS já filtra o tenant.
import { createClient } from "@/lib/supabase/server";
import { daysAgoISO } from "@/lib/format";
import type {
  MlDailyPnl, MlDailyUnits, MlStockCoverage, MlProductSummary30d,
  MlItemConversion, MlOrder, MlItem, MlSettings, MlBillingSummaryRow,
  MlAdsDaily, MlAdsItem30d, MlAdsCampaign,
} from "./types";

// O PostgREST corta em 1000 linhas por resposta (padrão do Supabase). As consultas que podem passar
// disso — visitas por dia, unidades por dia, faturamento — precisam paginar, senão truncam em silêncio.
const PAGE = 1000;
type Ranged<T> = { range: (from: number, to: number) => PromiseLike<{ data: T[] | null }> };
async function fetchAll<T>(build: () => Ranged<T>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data } = await build().range(from, from + PAGE - 1);
    const rows = data ?? [];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

export async function getMlDailyPnl(days: number): Promise<MlDailyPnl[]> {
  const sb = await createClient();
  const { data } = await sb.from("v_ml_daily_pnl").select("*").gte("date", daysAgoISO(days)).order("date");
  return (data ?? []) as MlDailyPnl[];
}

/** P&L do ML por intervalo de datas (Visão geral com período personalizado — ver lib/period.ts). */
export async function getMlDailyPnlRange(from: string, to: string): Promise<MlDailyPnl[]> {
  const sb = await createClient();
  const { data } = await sb.from("v_ml_daily_pnl").select("*")
    .gte("date", from).lte("date", to).order("date").limit(4000);
  return (data ?? []) as MlDailyPnl[];
}

export async function getMlDailyUnits(days: number): Promise<MlDailyUnits[]> {
  const sb = await createClient();
  return fetchAll<MlDailyUnits>(() => sb.from("v_ml_daily_units").select("*").gte("date", daysAgoISO(days)).order("date"));
}

export async function getMlStockCoverage(): Promise<MlStockCoverage[]> {
  const sb = await createClient();
  const { data } = await sb.from("v_ml_stock_coverage").select("*").order("days_left", { ascending: true, nullsFirst: false });
  return (data ?? []) as MlStockCoverage[];
}

export async function getMlProductSummary(): Promise<MlProductSummary30d[]> {
  const sb = await createClient();
  const { data } = await sb.from("v_ml_product_summary_30d").select("*").order("revenue30", { ascending: false });
  return (data ?? []) as MlProductSummary30d[];
}

export async function getMlConversion(days: number): Promise<MlItemConversion[]> {
  const sb = await createClient();
  return fetchAll<MlItemConversion>(() => sb.from("v_ml_item_conversion").select("*").gte("date", daysAgoISO(days)).order("date"));
}

export async function getMlOrders(limit = 100): Promise<MlOrder[]> {
  const sb = await createClient();
  const { data } = await sb.from("ml_orders").select("*").order("date_created", { ascending: false }).limit(limit);
  return (data ?? []) as MlOrder[];
}

export async function getMlItems(): Promise<MlItem[]> {
  const sb = await createClient();
  const { data } = await sb.from("ml_items").select("*").order("status").order("title");
  return (data ?? []) as MlItem[];
}

export async function getMlSettings(): Promise<MlSettings | null> {
  const sb = await createClient();
  const { data } = await sb.from("ml_settings").select("*").maybeSingle();
  return (data as MlSettings) ?? null;
}

/** Produtos internos (EAN das notas) para o vínculo manual anúncio → produto. */
export async function getProductsForLink() {
  const sb = await createClient();
  const { data } = await sb.from("v_products").select("product_id, ean, name").order("name");
  return (data ?? []) as { product_id: string; ean: string | null; name: string | null }[];
}

/** Cobranças do faturamento agrupadas por tipo, para a tela de configurações/auditoria. */
export async function getMlBillingSummary(days = 90): Promise<MlBillingSummaryRow[]> {
  const sb = await createClient();
  const data = await fetchAll<{ charge_type: string | null; detail: string | null; amount: number }>(
    () => sb.from("ml_billing_charges").select("charge_type, detail, amount")
            .gte("charged_at", daysAgoISO(days)).order("charge_type"));
  const map = new Map<string, MlBillingSummaryRow>();
  for (const r of data) {
    const key = r.charge_type ?? "—";
    const cur = map.get(key) ?? { charge_type: key, detail: r.detail, total: 0, lines: 0 };
    cur.total += Number(r.amount ?? 0);
    cur.lines += 1;
    if (!cur.detail && r.detail) cur.detail = r.detail;
    map.set(key, cur);
  }
  return [...map.values()].sort((a, b) => a.total - b.total);
}

export async function getMlAdsDaily(days: number): Promise<MlAdsDaily[]> {
  const sb = await createClient();
  const { data } = await sb.from("v_ml_ads_daily").select("*").gte("date", daysAgoISO(days)).order("date");
  return (data ?? []) as MlAdsDaily[];
}

export async function getMlAdsByItem(): Promise<MlAdsItem30d[]> {
  const sb = await createClient();
  const { data } = await sb.from("v_ml_ads_item_30d").select("*").order("ads_cost30", { ascending: false });
  return (data ?? []) as MlAdsItem30d[];
}

export async function getMlAdsCampaigns(): Promise<MlAdsCampaign[]> {
  const sb = await createClient();
  const { data } = await sb.from("ml_ads_campaigns").select("*").order("name");
  return (data ?? []) as MlAdsCampaign[];
}

export async function getMlLastSyncAt(): Promise<string | null> {
  const sb = await createClient();
  const { data } = await sb.from("sync_runs").select("finished_at")
    .like("job", "ml_%").eq("status", "ok")
    .order("finished_at", { ascending: false }).limit(1).maybeSingle();
  return data?.finished_at ?? null;
}

export async function getMlSyncRuns(limit = 20) {
  const sb = await createClient();
  const { data } = await sb.from("sync_runs").select("*").like("job", "ml_%")
    .order("started_at", { ascending: false }).limit(limit);
  return data ?? [];
}
