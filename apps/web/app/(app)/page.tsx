import { getDailyPnlRange } from "@/lib/queries";
import { Kpi } from "@/components/Kpi";
import { Empty } from "@/components/Empty";
import { PeriodPicker } from "@/components/PeriodPicker";
import { RevenueMarginChart } from "@/components/RevenueMarginChart";
import { SortableTable } from "@/components/SortableTable";
import { agrupar, parsePeriodo } from "@/lib/period";
import { money, n, pct, dayFull } from "@/lib/format";
import { sortValue } from "@/lib/sort";

type Query = { days?: string; from?: string; to?: string; g?: string };

const CABECALHO = { dia: "Dia", semana: "Semana", mes: "Mês" } as const;

export default async function OverviewPage({ searchParams }: { searchParams: Promise<Query> }) {
  const p = parsePeriodo(await searchParams);
  const dias = await getDailyPnlRange(p.from, p.to);
  const rows = agrupar(dias, p.g);

  // Os totais somam os DIAS, não os baldes: dá no mesmo, e não depende do agrupamento escolhido.
  const sum = (k: keyof (typeof dias)[number]) => dias.reduce((s, r) => s + Number(r[k] ?? 0), 0);
  const revenue = sum("net_revenue"), net = sum("net_margin"), ads = sum("ads_spend");
  const units = sum("units"), orders = sum("orders");
  const hasEst = dias.some((r) => r.has_estimates), missingCost = dias.some((r) => r.has_missing_cost);

  const titulo = p.preset
    ? `Últimos ${p.preset} dias`
    : `${dayFull(p.from)} a ${dayFull(p.to)}`;

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-semibold">{titulo}</h1>
          {dias.length > 0 && (
            <p className="text-xs text-muted mt-0.5">
              {n(dias.length)} {dias.length === 1 ? "dia com venda" : "dias com venda"}
              {p.g !== "dia" && ` · ${n(rows.length)} ${p.g === "mes" ? "meses" : "semanas"}`}
            </p>
          )}
        </div>
        <PeriodPicker p={p} />
      </div>

      {rows.length === 0 ? (
        <Empty title="Nenhuma venda no período">
          Escolha outro intervalo acima. Se a conta é nova, rode o worker (ou &quot;Sincronizar agora&quot; em Configurações) para puxar os pedidos da Amazon.
        </Empty>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <Kpi label="Receita líquida" value={money(revenue)} hint={`${n(orders)} pedidos · ${n(units)} un. · reembolso já saiu`} />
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
            <h2 className="text-sm text-muted mb-2">
              Receita (barras) e margem líquida (linha), por {p.g === "mes" ? "mês" : p.g}
            </h2>
            <RevenueMarginChart data={rows} />
          </section>

          <section className="bg-surface border border-line rounded-lg overflow-x-auto">
            <SortableTable>
            <table className="data">
              <thead><tr>
                <th>{CABECALHO[p.g]}</th><th className="r">Pedidos</th><th className="r">Un.</th><th className="r">Receita</th>
                <th className="r">Taxas</th><th className="r">Custo</th><th className="r">Imposto</th>
                <th className="r" title="Taxa Amazon retida no reembolso (20% da comissão + FBA) e o custo do produto reembolsado que não voltou vendável. A receita do dia já saiu sem o valor devolvido ao cliente.">Reemb.</th>
                <th className="r">Ads</th><th className="r">Margem líq.</th><th className="r">%</th>
              </tr></thead>
              <tbody>
                {[...rows].reverse().map((r) => (
                  <tr key={r.date}>
                    <td title={p.g === "dia" ? undefined : `a partir de ${dayFull(r.date)} · ${r.dias} ${r.dias === 1 ? "dia" : "dias"} com venda`} data-sort={sortValue(r.date)}>
                      {r.rotulo}{r.has_estimates && <span title="taxas estimadas" className="ml-1 text-warn">•</span>}
                    </td>
                    <td className="r" data-sort={sortValue(r.orders)}>{n(r.orders)}</td>
                    <td className="r" data-sort={sortValue(r.units)}>{n(r.units)}</td>
                    <td className="r" data-sort={sortValue(r.net_revenue)}>{money(r.net_revenue, true)}</td>
                    <td className="r text-muted" data-sort={sortValue(r.amazon_fees)}>{money(r.amazon_fees, true)}</td>
                    <td className="r text-muted" data-sort={sortValue(-r.acquisition_cost)}>{money(-r.acquisition_cost, true)}</td>
                    <td className="r text-muted" data-sort={sortValue(-r.taxes)}>{money(-r.taxes, true)}</td>
                    <td className="r text-muted" data-sort={sortValue(r.refunds)}>{money(r.refunds, true)}</td>
                    <td className="r text-muted" data-sort={sortValue(-r.ads_spend)}>{money(-r.ads_spend, true)}</td>
                    <td className={`r font-medium ${r.net_margin >= 0 ? "text-pos" : "text-neg"}`} data-sort={sortValue(r.net_margin)}>{money(r.net_margin, true)}</td>
                    <td className="r" data-sort={sortValue(r.net_margin_pct)}>{pct(r.net_margin_pct)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </SortableTable>
          </section>
        </>
      )}
    </div>
  );
}
