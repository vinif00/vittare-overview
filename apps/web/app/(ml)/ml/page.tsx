import { getMlDailyPnlRange } from "@/lib/ml/queries";
import type { MlDailyPnl } from "@/lib/ml/types";
import { Kpi } from "@/components/Kpi";
import { Empty } from "@/components/Empty";
import { PeriodPicker } from "@/components/PeriodPicker";
import { MlRevenueChart } from "@/components/MlRevenueChart";
import { SortableTable } from "@/components/SortableTable";
import { agruparPor, parsePeriodo } from "@/lib/period";
import { money, n, pct, dayFull } from "@/lib/format";
import { sortValue } from "@/lib/sort";

type Query = { days?: string; from?: string; to?: string; g?: string };

const CABECALHO = { dia: "Dia", semana: "Semana", mes: "Mês" } as const;

export default async function MlOverviewPage({ searchParams }: { searchParams: Promise<Query> }) {
  const p = parsePeriodo(await searchParams);
  const dias = await getMlDailyPnlRange(p.from, p.to);
  // Mesma regra da Amazon: só as razões precisam ser recalculadas sobre o total do balde.
  const rows = agruparPor<MlDailyPnl>(dias, p.g, (b) => {
    b.net_margin_pct = b.net_revenue ? b.net_margin / b.net_revenue : null;
    b.tacos = b.net_revenue ? -b.ads_spend / b.net_revenue : null;
  });

  const sum = (k: keyof MlDailyPnl) => dias.reduce((s, r) => s + Number(r[k] ?? 0), 0);
  const revenue = sum("net_revenue"), net = sum("net_margin"), fees = sum("ml_fees");
  const units = sum("units"), orders = sum("orders"), outras = sum("other_charges");
  const hasEst = dias.some((r) => r.has_estimates), missingCost = dias.some((r) => r.has_missing_cost);
  // Antes de 14/06/2026 não há dado da API do Mercado Ads; o gasto vem do faturamento.
  const adsSemApi = dias.some((r) => r.ads_from_api === false && Number(r.ads_spend ?? 0) !== 0);

  const titulo = p.preset ? `últimos ${p.preset} dias` : `${dayFull(p.from)} a ${dayFull(p.to)}`;

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-semibold">Mercado Livre · {titulo}</h1>
          {dias.length > 0 && (
            <p className="text-xs text-muted mt-0.5">
              {n(dias.length)} {dias.length === 1 ? "dia" : "dias"}
              {p.g !== "dia" && ` · ${n(rows.length)} ${p.g === "mes" ? "meses" : "semanas"}`}
            </p>
          )}
        </div>
        <PeriodPicker p={p} />
      </div>

      {rows.length === 0 ? (
        <Empty title="Nenhuma venda do Mercado Livre no período">
          Escolha outro intervalo acima, ou rode <code>npm run sync -- ml_orders</code> (ou espere o cron) para puxar os pedidos.
        </Empty>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <Kpi label="Receita" value={money(revenue)} hint={`${n(orders)} pedidos · ${n(units)} un.`} />
            <Kpi label="Margem líquida" value={money(net)} tone={net >= 0 ? "pos" : "neg"}
                 hint={revenue ? pct(net / revenue) + " da receita" : undefined} />
            <Kpi label="Taxas ML" value={money(-fees)} hint={revenue ? pct(-fees / revenue) : undefined} />
            <Kpi label="Custo de aquisição" value={money(sum("acquisition_cost"))}
                 hint={revenue ? pct(sum("acquisition_cost") / revenue) : undefined} />
            <Kpi label="Cobranças do período" value={money(-outras)}
                 hint="publicidade + armazenamento Full" />
          </div>

          {(hasEst || missingCost || adsSemApi) && (
            <p className="text-xs text-warn bg-warn-soft rounded-md px-3 py-2">
              {hasEst && "Parte dos dias usa taxas estimadas (sale_fee + frete); o valor real entra quando o período fecha no faturamento. "}
              {missingCost && "Há anúncios sem custo vinculado — veja Configurações. "}
              {adsSemApi && "Antes de 14/06/2026 a publicidade vem do faturamento, não da API do Mercado Ads."}
            </p>
          )}

          <section className="bg-surface border border-line rounded-lg p-4">
            <h2 className="text-sm text-muted mb-2">
              Receita (barras) e margem líquida (linha), por {p.g === "mes" ? "mês" : p.g}
            </h2>
            <MlRevenueChart data={rows} />
          </section>

          <section className="bg-surface border border-line rounded-lg overflow-x-auto">
            <SortableTable>
            <table className="data">
              <thead><tr>
                <th>{CABECALHO[p.g]}</th><th className="r">Pedidos</th><th className="r">Un.</th><th className="r">Receita</th>
                <th className="r">Taxas ML</th><th className="r">Custo</th><th className="r">Imposto</th>
                <th className="r">Publicidade</th><th className="r">Armazenagem</th><th className="r">Margem líq.</th><th className="r">%</th>
              </tr></thead>
              <tbody>
                {[...rows].reverse().map((r) => (
                  <tr key={r.date}>
                    <td title={p.g === "dia" ? undefined : `a partir de ${dayFull(r.date)} · ${r.dias} ${r.dias === 1 ? "dia" : "dias"}`} data-sort={sortValue(r.date)}>
                      {r.rotulo}{r.has_estimates && <span title="taxas estimadas" className="ml-1 text-warn">•</span>}
                    </td>
                    <td className="r" data-sort={sortValue(r.orders)}>{n(r.orders)}</td>
                    <td className="r" data-sort={sortValue(r.units)}>{n(r.units)}</td>
                    <td className="r" data-sort={sortValue(r.net_revenue)}>{money(r.net_revenue, true)}</td>
                    <td className="r text-muted" data-sort={sortValue(r.ml_fees)}>{money(r.ml_fees, true)}</td>
                    <td className="r text-muted" data-sort={sortValue(-r.acquisition_cost)}>{money(-r.acquisition_cost, true)}</td>
                    <td className="r text-muted" data-sort={sortValue(-r.taxes)}>{money(-r.taxes, true)}</td>
                    <td className="r text-muted" data-sort={sortValue(r.ads_spend)}>{money(r.ads_spend, true)}</td>
                    <td className="r text-muted" data-sort={sortValue(r.storage_fees)}>{money(r.storage_fees, true)}</td>
                    <td className={`r font-medium ${r.net_margin >= 0 ? "text-pos" : "text-neg"}`} data-sort={sortValue(r.net_margin)}>{money(r.net_margin, true)}</td>
                    <td className="r" data-sort={sortValue(r.net_margin_pct)}>{pct(r.net_margin_pct)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </SortableTable>
          </section>

          <p className="text-xs text-faint">
            Receita = preço do item × quantidade (o ML já entrega o preço com desconto aplicado); frete pago pelo comprador não é receita.
            Taxas ML incluem comissão, taxa de parcelamento e frete a cargo do vendedor.
          </p>
        </>
      )}
    </div>
  );
}
