import { getMlAdsDaily, getMlAdsByItem, getMlAdsCampaigns, getMlProductSummary } from "@/lib/ml/queries";
import { Empty } from "@/components/Empty";
import { Kpi } from "@/components/Kpi";
import { ProductThumb } from "@/components/ProductThumb";
import { PeriodSelect } from "@/components/PeriodSelect";
import { LinkAnuncio, urlMl } from "@/components/LinkAnuncio";
import { SortableTable } from "@/components/SortableTable";
import { money, n, pct, day } from "@/lib/format";
import { sortValue } from "@/lib/sort";

export default async function MlAdsPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const { days: d } = await searchParams;
  const days = Number(d) || 30;
  const [serie, porItem, campanhas, produtos] = await Promise.all([
    getMlAdsDaily(days), getMlAdsByItem(), getMlAdsCampaigns(), getMlProductSummary(),
  ]);

  const custo = serie.reduce((s, x) => s + Number(x.ads_cost), 0);
  const receita = serie.reduce((s, x) => s + Number(x.ads_revenue), 0);
  const cliques = serie.reduce((s, x) => s + Number(x.clicks), 0);
  const impressoes = serie.reduce((s, x) => s + Number(x.prints), 0);
  const unidades = serie.reduce((s, x) => s + Number(x.ads_units), 0);

  // margem do anúncio (30 d) vem do resumo; a publicidade é por anúncio, não por variação
  const margemPorItem = new Map<string, number>();
  const infoPorItem = new Map<string, { sku: string | null; title: string | null; thumb: string | null; stock: number | null; status: string | null; permalink: string | null }>();
  for (const p of produtos) {
    margemPorItem.set(p.item_id, (margemPorItem.get(p.item_id) ?? 0) + Number(p.gross_margin30 ?? 0));
    if (!infoPorItem.has(p.item_id)) infoPorItem.set(p.item_id, { sku: p.seller_sku, title: p.title, thumb: p.thumbnail, stock: p.stock_qty, status: p.status, permalink: p.permalink });
  }
  const gastando = porItem.filter((a) => Number(a.ads_cost30) > 0);
  const margemTotal = gastando.reduce((s, a) => s + (margemPorItem.get(a.item_id) ?? 0), 0);
  const custo30 = gastando.reduce((s, a) => s + Number(a.ads_cost30), 0);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <h1 className="text-2xl font-semibold">Publicidade · Mercado Ads</h1>
        <PeriodSelect current={days} options={[7, 30, 90]} />
      </div>

      {serie.length === 0 ? (
        <Empty title="Sem dados de publicidade">Rode <code>npm run sync -- ml_ads</code>.</Empty>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <Kpi label="Investido" value={money(custo)} hint={`${n(cliques)} cliques · CPC ${money(cliques ? custo / cliques : null, true)}`} />
            <Kpi label="Vendas atribuídas" value={money(receita)} hint={`${n(unidades)} unidades`} />
            <Kpi label="ROAS" value={custo ? (receita / custo).toFixed(2) : "—"} tone={receita / (custo || 1) >= 4 ? "pos" : "warn"} hint="retorno por real investido" />
            <Kpi label="ACOS" value={pct(receita ? custo / receita : null)} hint="investimento ÷ venda atribuída" />
            <Kpi label="Impressões" value={n(impressoes)} hint={`CTR ${pct(impressoes ? cliques / impressoes : null, 2)}`} />
          </div>

          <p className="text-xs text-warn bg-warn-soft rounded-md px-3 py-2">
            <strong>ROAS alto não significa lucro.</strong> Ele compara investimento com <em>faturamento</em>, não com margem.
            Num produto de margem fina, um ROAS de 7 ainda pode dar prejuízo — a coluna "margem − ads" abaixo é a que decide.
          </p>

          <section className="bg-surface border border-line rounded-lg overflow-x-auto">
            <SortableTable>
            <table className="data">
              <thead><tr>
                <th>Anúncio</th><th>SKU</th><th className="r">Investido</th><th className="r">Cliques</th><th className="r">CPC</th>
                <th className="r">Vendas ads</th><th className="r">ROAS</th><th className="r">ACOS</th>
                <th className="r">Margem 30d</th><th className="r">Margem − ads</th><th className="r">Estoque</th>
              </tr></thead>
              <tbody>
                {gastando.map((a) => {
                  const info = infoPorItem.get(a.item_id);
                  const margem = margemPorItem.get(a.item_id) ?? 0;
                  const liquido = margem - Number(a.ads_cost30);
                  return (
                    <tr key={a.item_id}>
                      <td className="max-w-[28ch]" title={info?.title ?? a.item_id} data-sort={sortValue(info?.title ?? a.item_id)}><div className="flex items-center gap-2"><ProductThumb src={info?.thumb} alt={info?.title ?? a.item_id} size={28} /><span className="truncate">{info?.title ?? a.item_id}</span></div></td>
                      <td className="text-muted" data-sort={sortValue(info?.sku)}><LinkAnuncio href={urlMl(info?.permalink, a.item_id)}>{info?.sku ?? "—"}</LinkAnuncio></td>
                      <td className="r font-medium" data-sort={sortValue(a.ads_cost30)}>{money(a.ads_cost30, true)}</td>
                      <td className="r" data-sort={sortValue(a.clicks30)}>{n(a.clicks30)}</td>
                      <td className="r text-muted" data-sort={sortValue(a.cpc30)}>{money(a.cpc30, true)}</td>
                      <td className="r" data-sort={sortValue(a.ads_revenue30)}>{money(a.ads_revenue30)}</td>
                      <td className={`r ${Number(a.roas30 ?? 0) >= 4 ? "text-pos" : Number(a.roas30 ?? 0) > 0 ? "text-warn" : "text-muted"}`} data-sort={sortValue(a.roas30)}>
                        {a.roas30 == null ? "—" : Number(a.roas30).toFixed(2)}
                      </td>
                      <td className="r" data-sort={sortValue(a.acos30)}>{pct(a.acos30)}</td>
                      <td className={`r ${margem >= 0 ? "" : "text-neg"}`} data-sort={sortValue(margem)}>{money(margem, true)}</td>
                      <td className={`r font-medium ${liquido >= 0 ? "text-pos" : "text-neg"}`} data-sort={sortValue(liquido)}>{money(liquido, true)}</td>
                      <td className={`r ${!info?.stock ? "text-warn" : ""}`} data-sort={sortValue(info?.stock ?? 0)}>{n(info?.stock ?? 0)}</td>
                    </tr>
                  );
                })}
                <tr className="border-t border-line" data-pin="">
                  <td colSpan={8} className="font-medium">Total dos anúncios com investimento</td>
                  <td className="r">{money(margemTotal, true)}</td>
                  <td className={`r font-medium ${margemTotal - custo30 >= 0 ? "text-pos" : "text-neg"}`}>{money(margemTotal - custo30, true)}</td>
                  <td></td>
                </tr>
              </tbody>
            </table>
            </SortableTable>
          </section>

          <section className="bg-surface border border-line rounded-lg overflow-x-auto">
            <h2 className="text-sm text-muted px-4 pt-3">Por dia</h2>
            <SortableTable>
            <table className="data">
              <thead><tr>
                <th>Dia</th><th className="r">Investido</th><th className="r">Cliques</th><th className="r">Impressões</th>
                <th className="r">CTR</th><th className="r">Vendas ads</th><th className="r">Un. ads</th><th className="r">Un. orgânicas</th>
              </tr></thead>
              <tbody>
                {[...serie].reverse().map((x) => (
                  <tr key={x.date}>
                    <td data-sort={sortValue(x.date)}>{day(x.date)}</td>
                    <td className="r" data-sort={sortValue(x.ads_cost)}>{money(x.ads_cost, true)}</td>
                    <td className="r" data-sort={sortValue(x.clicks)}>{n(x.clicks)}</td>
                    <td className="r text-muted" data-sort={sortValue(x.prints)}>{n(x.prints)}</td>
                    <td className="r text-muted" data-sort={sortValue(x.prints ? x.clicks / x.prints : null)}>{pct(x.prints ? x.clicks / x.prints : null, 2)}</td>
                    <td className="r" data-sort={sortValue(x.ads_revenue)}>{money(x.ads_revenue)}</td>
                    <td className="r" data-sort={sortValue(x.ads_units)}>{n(x.ads_units)}</td>
                    <td className="r text-muted" data-sort={sortValue(x.organic_units)}>{n(x.organic_units)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </SortableTable>
          </section>

          {campanhas.length > 0 && (
            <section className="bg-surface border border-line rounded-lg p-4">
              <h2 className="font-medium mb-2">Campanhas</h2>
              <SortableTable>
              <table className="data">
                <thead><tr><th>Campanha</th><th>Status</th><th>Estratégia</th><th className="r">Alvo ROAS</th><th className="r">Alvo ACOS</th><th className="r">Orçamento/dia</th></tr></thead>
                <tbody>
                  {campanhas.map((c) => (
                    <tr key={c.campaign_id}>
                      <td className="font-medium" data-sort={sortValue(c.name)}>{c.name}</td>
                      <td className={c.status === "active" ? "text-pos" : "text-muted"} data-sort={sortValue(c.status)}>{c.status}</td>
                      <td className="text-muted" data-sort={sortValue(c.strategy)}>{c.strategy}</td>
                      <td className="r" data-sort={sortValue(c.roas_target)}>{c.roas_target ?? "—"}</td>
                      <td className="r" data-sort={sortValue(c.acos_target)}>{c.acos_target ? `${c.acos_target}%` : "—"}</td>
                      <td className="r" data-sort={sortValue(c.daily_budget)}>{money(c.daily_budget, true)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </SortableTable>
            </section>
          )}

          <p className="text-xs text-faint">
            Fonte: API do Mercado Ads, por dia e por anúncio. O gasto que aparece no P&amp;L usa esta série
            (a cobrança do faturamento entra um dia depois); o faturamento serve de conferência mensal.
          </p>
        </>
      )}
    </div>
  );
}
