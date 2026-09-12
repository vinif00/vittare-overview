import { getDailyPnl } from "@/lib/queries";
import { Kpi } from "@/components/Kpi";
import { Empty } from "@/components/Empty";
import { PeriodSelect } from "@/components/PeriodSelect";
import { RevenueMarginChart } from "@/components/RevenueMarginChart";
import { money, n, pct, day } from "@/lib/format";

export default async function OverviewPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const { days: d } = await searchParams;
  const days = Number(d) || 30;
  const rows = await getDailyPnl(days);
  const sum = (k: keyof (typeof rows)[number]) => rows.reduce((s, r) => s + Number(r[k] ?? 0), 0);
  const revenue = sum("net_revenue"), net = sum("net_margin"), ads = sum("ads_spend"), units = sum("units"), orders = sum("orders");
  const hasEst = rows.some((r) => r.has_estimates), missingCost = rows.some((r) => r.has_missing_cost);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <h1 className="text-xl font-semibold">Últimos {days} dias</h1>
        <PeriodSelect current={days} />
      </div>

      {rows.length === 0 ? (
        <Empty title="Nenhuma venda sincronizada ainda">Rode o worker (ou clique em "Sincronizar agora" em Configurações) para puxar os pedidos da Amazon.</Empty>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <Kpi label="Receita líquida" value={money(revenue)} hint={`${n(orders)} pedidos · ${n(units)} un.`} />
            <Kpi label="Margem líquida" value={money(net)} tone={net >= 0 ? "pos" : "neg"} hint={revenue ? pct(net / revenue) + " da receita" : undefined} />
            <Kpi label="Publicidade" value={money(ads)} hint={revenue ? `TACOS ${pct(ads / revenue)}` : undefined} />
            <Kpi label="Taxas Amazon" value={money(-sum("amazon_fees"))} hint={revenue ? pct(-sum("amazon_fees") / revenue) : undefined} />
            <Kpi label="Custo de aquisição" value={money(sum("acquisition_cost"))} hint={revenue ? pct(sum("acquisition_cost") / revenue) : undefined} />
          </div>

          {(hasEst || missingCost) && (
            <p className="text-xs text-warn bg-warn-soft rounded-md px-3 py-2">
              {hasEst && "Alguns pedidos ainda usam taxas estimadas (a Amazon confirma após o envio). "}
              {missingCost && "Há SKUs sem custo de aquisição mapeado — veja Produtos."}
            </p>
          )}

          <section className="bg-surface border border-line rounded-lg p-4">
            <h2 className="text-sm text-muted mb-2">Receita (barras) e margem líquida (linha), por dia</h2>
            <RevenueMarginChart data={rows} />
          </section>

          <section className="bg-surface border border-line rounded-lg overflow-x-auto">
            <table className="data">
              <thead><tr>
                <th>Dia</th><th className="r">Pedidos</th><th className="r">Un.</th><th className="r">Receita</th>
                <th className="r">Taxas</th><th className="r">Custo</th><th className="r">Imposto</th><th className="r">Reemb.</th>
                <th className="r">Ads</th><th className="r">Margem líq.</th><th className="r">%</th>
              </tr></thead>
              <tbody>
                {[...rows].reverse().map((r) => (
                  <tr key={r.date}>
                    <td>{day(r.date)}{r.has_estimates && <span title="taxas estimadas" className="ml-1 text-warn">•</span>}</td>
                    <td className="r">{n(r.orders)}</td><td className="r">{n(r.units)}</td>
                    <td className="r">{money(r.net_revenue, true)}</td>
                    <td className="r text-muted">{money(r.amazon_fees, true)}</td>
                    <td className="r text-muted">{money(-r.acquisition_cost, true)}</td>
                    <td className="r text-muted">{money(-r.taxes, true)}</td>
                    <td className="r text-muted">{money(r.refunds, true)}</td>
                    <td className="r text-muted">{money(-r.ads_spend, true)}</td>
                    <td className={`r font-medium ${r.net_margin >= 0 ? "text-pos" : "text-neg"}`}>{money(r.net_margin, true)}</td>
                    <td className="r">{pct(r.net_margin_pct)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}
    </div>
  );
}
