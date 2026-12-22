import { getAdsDaily, getSkuMap } from "@/lib/queries";
import { Kpi } from "@/components/Kpi";
import { Empty } from "@/components/Empty";
import { PeriodSelect } from "@/components/PeriodSelect";
import { AdsChart } from "@/components/AdsChart";
import { ProductThumb } from "@/components/ProductThumb";
import { SortableTable } from "@/components/SortableTable";
import { money, n, pct, day } from "@/lib/format";
import { sortValue } from "@/lib/sort";

// `img` é opcional porque a mesma tabela agrupa por dia, campanha e ASIN — só o último é produto.
interface Agg { key: string; label: string; sub?: string; img?: string | null; impressions: number; clicks: number; spend: number; sales: number; orders: number }

function aggregate<T extends { impressions: number; clicks: number; spend: number; sales_7d: number; orders_7d: number }>(
  rows: T[], keyOf: (r: T) => string, labelOf: (r: T) => { label: string; sub?: string; img?: string | null },
): Agg[] {
  const m = new Map<string, Agg>();
  for (const r of rows) {
    const key = keyOf(r);
    const cur = m.get(key) ?? { key, ...labelOf(r), impressions: 0, clicks: 0, spend: 0, sales: 0, orders: 0 };
    cur.impressions += Number(r.impressions); cur.clicks += Number(r.clicks); cur.spend += Number(r.spend);
    cur.sales += Number(r.sales_7d); cur.orders += Number(r.orders_7d);
    m.set(key, cur);
  }
  return [...m.values()].sort((a, b) => b.spend - a.spend);
}

const acos = (a: Agg) => (a.sales > 0 ? a.spend / a.sales : null);
const ctr = (a: Agg) => (a.impressions > 0 ? a.clicks / a.impressions : null);
const cpc = (a: Agg) => (a.clicks > 0 ? a.spend / a.clicks : null);

function AdsTable({ title, rows, first }: { title: string; rows: Agg[]; first: string }) {
  return (
    <section className="bg-surface border border-line rounded-lg overflow-x-auto">
      <h2 className="text-sm text-muted px-4 pt-3">{title}</h2>
      <SortableTable>
      <table className="data">
        <thead><tr>
          <th>{first}</th><th className="r">Impr.</th><th className="r">Cliques</th><th className="r">CTR</th><th className="r">CPC</th>
          <th className="r">Gasto</th><th className="r">Vendas 7d</th><th className="r">Pedidos</th><th className="r">ACOS</th>
        </tr></thead>
        <tbody>
          {rows.map((a) => {
            const ac = acos(a);
            return (
              <tr key={a.key}>
                <td className="max-w-[36ch] font-medium" title={a.label} data-sort={sortValue(a.label)}>
                        <div className="flex items-center gap-2">
                          {a.img !== undefined && <ProductThumb src={a.img} alt={a.label} size={28} />}
                          <div className="min-w-0">
                            <div className="truncate">{a.label}</div>
                            {a.sub && <div className="text-xs text-faint font-normal">{a.sub}</div>}
                          </div>
                        </div>
                      </td>
                <td className="r" data-sort={sortValue(a.impressions)}>{n(a.impressions)}</td>
                <td className="r" data-sort={sortValue(a.clicks)}>{n(a.clicks)}</td>
                <td className="r" data-sort={sortValue(ctr(a))}>{pct(ctr(a), 2)}</td>
                <td className="r" data-sort={sortValue(cpc(a))}>{money(cpc(a), true)}</td>
                <td className="r" data-sort={sortValue(a.spend)}>{money(a.spend, true)}</td>
                <td className="r" data-sort={sortValue(a.sales)}>{money(a.sales, true)}</td>
                <td className="r" data-sort={sortValue(a.orders)}>{n(a.orders)}</td>
                <td className={`r font-medium ${ac == null ? "text-neg" : ac > 0.35 ? "text-warn" : "text-pos"}`} data-sort={sortValue(ac)}>{ac == null ? (a.spend > 0 ? "sem venda" : "—") : pct(ac)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      </SortableTable>
    </section>
  );
}

export default async function AdsPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const { days: d } = await searchParams;
  const days = Number(d) || 30;
  const [rows, skus] = await Promise.all([getAdsDaily(days), getSkuMap()]);
  const titleByAsin = new Map(skus.filter((s) => s.asin).map((s) => [s.asin as string, s.title ?? s.seller_sku]));
  const imageByAsin = new Map(skus.filter((s) => s.asin).map((s) => [s.asin as string, s.image_url as string | null]));

  const total = aggregate(rows, () => "all", () => ({ label: "Total" }))[0];
  const byDay = aggregate(rows, (r) => r.date, (r) => ({ label: r.date })).sort((a, b) => a.key.localeCompare(b.key));
  const byCampaign = aggregate(rows, (r) => r.campaign_id, (r) => ({ label: r.campaign_name ?? r.campaign_id }));
  // `img: … ?? null` (nunca undefined) para a célula saber que ESTA linha é produto e reservar
  // o espaço da miniatura, mesmo quando o SKU não tem foto. Dia e campanha ficam sem a coluna.
  const byAsin = aggregate(rows.filter((r) => r.asin), (r) => r.asin,
    (r) => ({ label: titleByAsin.get(r.asin) ?? r.asin, sub: r.asin, img: imageByAsin.get(r.asin) ?? null }));

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <h1 className="text-2xl font-semibold">Publicidade <span className="text-muted font-normal text-base">Sponsored Products · últimos {days} dias</span></h1>
        <PeriodSelect current={days} />
      </div>

      {rows.length === 0 ? (
        <Empty title="Nenhum dado de anúncios ainda">Rode o job "ads" no worker (npm run sync -- ads). Ele puxa o relatório diário de produtos anunciados da Ads API.</Empty>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <Kpi label="Gasto" value={money(total.spend)} hint={`${n(total.clicks)} cliques · CPC ${money(cpc(total), true)}`} />
            <Kpi label="Vendas atribuídas (7d)" value={money(total.sales)} hint={`${n(total.orders)} pedidos`} />
            <Kpi label="ACOS" value={pct(acos(total))} tone={acos(total) == null ? "neg" : (acos(total) as number) > 0.35 ? "warn" : "pos"} hint="gasto ÷ vendas atribuídas" />
            <Kpi label="ROAS" value={total.spend > 0 ? `${(total.sales / total.spend).toFixed(2).replace(".", ",")}x` : "—"} />
            <Kpi label="CTR" value={pct(ctr(total), 2)} hint={`${n(total.impressions)} impressões`} />
          </div>

          <section className="bg-surface border border-line rounded-lg p-4">
            <h2 className="text-sm text-muted mb-2">Vendas atribuídas (barras) e gasto (linha), por dia</h2>
            <AdsChart data={byDay.map((a) => ({ date: day(a.key), gasto: a.spend, vendas: a.sales }))} />
          </section>

          <AdsTable title="Por campanha" rows={byCampaign} first="Campanha" />
          <AdsTable title="Por produto anunciado" rows={byAsin} first="Produto" />

          <p className="text-xs text-faint">A Amazon atribui vendas até 7 dias após o clique; os últimos dias ainda sobem. O gasto entra na margem da Visão geral por dia.</p>
        </>
      )}
    </div>
  );
}
