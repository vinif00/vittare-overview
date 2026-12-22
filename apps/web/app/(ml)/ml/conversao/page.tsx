import { getMlConversion, getMlItems } from "@/lib/ml/queries";
import { Empty } from "@/components/Empty";
import { Kpi } from "@/components/Kpi";
import { ProductThumb } from "@/components/ProductThumb";
import { PeriodSelect } from "@/components/PeriodSelect";
import { LinkAnuncio, urlMl } from "@/components/LinkAnuncio";
import { SortableTable } from "@/components/SortableTable";
import { money, n, pct } from "@/lib/format";
import { sortValue } from "@/lib/sort";

export default async function MlConversionPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const { days: d } = await searchParams;
  const days = Number(d) || 30;
  const [rows, items] = await Promise.all([getMlConversion(days), getMlItems()]);

  const titleOf = new Map(items.map((i) => [i.item_id, i.title ?? i.item_id]));
  const skuOf = new Map(items.map((i) => [i.item_id, i.seller_sku]));
  const thumbOf = new Map(items.map((i) => [i.item_id, i.thumbnail as string | null]));
  const permalinkOf = new Map(items.map((i) => [i.item_id, i.permalink]));

  const agg = new Map<string, { visits: number; units: number; revenue: number }>();
  for (const r of rows) {
    const cur = agg.get(r.item_id) ?? { visits: 0, units: 0, revenue: 0 };
    cur.visits += Number(r.visits ?? 0);
    cur.units += Number(r.units ?? 0);
    cur.revenue += Number(r.revenue ?? 0);
    agg.set(r.item_id, cur);
  }
  const ordered = [...agg.entries()].sort((a, b) => b[1].visits - a[1].visits);
  const totVisits = ordered.reduce((s, [, v]) => s + v.visits, 0);
  const totUnits = ordered.reduce((s, [, v]) => s + v.units, 0);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <h1 className="text-2xl font-semibold">Conversão · últimos {days} dias</h1>
        <PeriodSelect current={days} options={[7, 30, 90, 150]} />
      </div>

      {rows.length === 0 ? (
        <Empty title="Sem visitas sincronizadas">Rode <code>npm run sync -- ml_visits</code>.</Empty>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-3">
            <Kpi label="Visitas" value={n(totVisits)} hint="visitas únicas por dia" />
            <Kpi label="Unidades vendidas" value={n(totUnits)} />
            <Kpi label="Conversão" value={pct(totVisits ? totUnits / totVisits : null)} />
          </div>

          <p className="text-xs text-muted">
            O ML conta <strong>visitas únicas por dia</strong> e o dado fecha com até 48 h de atraso; o histórico da API
            vai até 150 dias. Não é a mesma métrica que "sessões" da Amazon — as duas nunca são somadas.
          </p>

          <section className="bg-surface border border-line rounded-lg overflow-x-auto">
            <SortableTable>
            <table className="data">
              <thead><tr>
                <th>Anúncio</th><th>SKU</th><th className="r">Visitas</th><th className="r">Unidades</th>
                <th className="r">Conversão</th><th className="r">Receita</th><th className="r">R$/visita</th>
              </tr></thead>
              <tbody>
                {ordered.map(([itemId, v]) => (
                  <tr key={itemId}>
                    <td className="max-w-[36ch]" title={titleOf.get(itemId) ?? itemId} data-sort={sortValue(titleOf.get(itemId) ?? itemId)}><div className="flex items-center gap-2"><ProductThumb src={thumbOf.get(itemId)} alt={titleOf.get(itemId) ?? itemId} size={28} /><span className="truncate">{titleOf.get(itemId) ?? itemId}</span></div></td>
                    <td className="text-muted" data-sort={sortValue(skuOf.get(itemId))}><LinkAnuncio href={urlMl(permalinkOf.get(itemId), itemId)}>{skuOf.get(itemId) ?? "—"}</LinkAnuncio></td>
                    <td className="r" data-sort={sortValue(v.visits)}>{n(v.visits)}</td>
                    <td className="r" data-sort={sortValue(v.units)}>{n(v.units)}</td>
                    <td className={`r ${v.visits > 30 && v.units === 0 ? "text-warn" : ""}`} data-sort={sortValue(v.visits ? v.units / v.visits : null)}>
                      {v.visits ? pct(v.units / v.visits) : "—"}
                    </td>
                    <td className="r" data-sort={sortValue(v.revenue)}>{money(v.revenue)}</td>
                    <td className="r text-muted" data-sort={sortValue(v.visits ? v.revenue / v.visits : null)}>{v.visits ? money(v.revenue / v.visits, true) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </SortableTable>
          </section>
          <p className="text-xs text-faint">Linha em amarelo na conversão: anúncio com visitas mas sem nenhuma venda no período.</p>
        </>
      )}
    </div>
  );
}
