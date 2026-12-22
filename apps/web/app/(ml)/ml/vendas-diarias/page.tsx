import { getMlDailyUnits, getMlItems } from "@/lib/ml/queries";
import { Empty } from "@/components/Empty";
import { ProductThumb } from "@/components/ProductThumb";
import { PeriodSelect } from "@/components/PeriodSelect";
import { LinkAnuncio, urlMl } from "@/components/LinkAnuncio";
import { SortableTable } from "@/components/SortableTable";
import { money, n, day } from "@/lib/format";
import { sortValue } from "@/lib/sort";

export default async function MlDailyUnitsPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const { days: d } = await searchParams;
  const days = Number(d) || 14;
  // `ml_items` pela foto (`thumbnail`) e permalink; em paralelo para não somar latência.
  const [rows, anuncios] = await Promise.all([getMlDailyUnits(days), getMlItems()]);
  const thumbOf = new Map(anuncios.map((i) => [i.item_id, i.thumbnail as string | null]));
  const permalinkOf = new Map(anuncios.map((i) => [i.item_id, i.permalink]));

  // Matriz anúncio × dia (o mesmo formato da tela da Amazon, mas só com dados do ML).
  const dates = [...new Set(rows.map((r) => r.date))].sort();
  const keyOf = (r: (typeof rows)[number]) => `${r.item_id}|${r.variation_id}`;
  const items = new Map<string, { label: string; sku: string | null; thumb: string | null; permalink: string | null; itemId: string; total: number; byDate: Map<string, number> }>();
  for (const r of rows) {
    const k = keyOf(r);
    const cur = items.get(k) ?? { label: r.title ?? r.item_id, sku: r.seller_sku, thumb: thumbOf.get(r.item_id) ?? null, permalink: permalinkOf.get(r.item_id) ?? null, itemId: r.item_id, total: 0, byDate: new Map() };
    cur.byDate.set(r.date, (cur.byDate.get(r.date) ?? 0) + Number(r.units));
    cur.total += Number(r.units);
    items.set(k, cur);
  }
  const ordered = [...items.entries()].sort((a, b) => b[1].total - a[1].total);
  const totalDia = (dt: string) => rows.filter((r) => r.date === dt).reduce((s, r) => s + Number(r.units), 0);
  const receitaDia = (dt: string) => rows.filter((r) => r.date === dt).reduce((s, r) => s + Number(r.revenue), 0);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <h1 className="text-2xl font-semibold">Vendas por dia · Mercado Livre</h1>
        <PeriodSelect current={days} options={[7, 14, 30]} />
      </div>

      {rows.length === 0 ? <Empty title="Sem vendas no período" /> : (
        <section className="bg-surface border border-line rounded-lg overflow-x-auto">
          <SortableTable>
          <table className="data">
            <thead>
              <tr>
                <th className="sticky left-0 bg-surface">Anúncio</th>
                {dates.map((dt) => <th key={dt} className="r">{day(dt)}</th>)}
                <th className="r">Total</th>
              </tr>
            </thead>
            <tbody>
              {ordered.map(([k, it]) => (
                <tr key={k}>
                  {/* a foto vai DENTRO da célula fixa: uma coluna nova quebraria o `sticky left-0` */}
                  <td className="sticky left-0 bg-surface max-w-[30ch]" title={it.label} data-sort={sortValue(it.label)}>
                    <div className="flex items-center gap-2">
                      <ProductThumb src={it.thumb} alt={it.label} size={28} />
                      <span className="truncate">{it.label}{it.sku && <span className="text-faint"> · <LinkAnuncio href={urlMl(it.permalink, it.itemId)}>{it.sku}</LinkAnuncio></span>}</span>
                    </div>
                  </td>
                  {dates.map((dt) => {
                    const v = it.byDate.get(dt) ?? 0;
                    return <td key={dt} className={`r ${v ? "" : "text-faint"}`} data-sort={sortValue(v)}>{v ? n(v) : "·"}</td>;
                  })}
                  <td className="r font-medium" data-sort={sortValue(it.total)}>{n(it.total)}</td>
                </tr>
              ))}
              <tr className="border-t border-line" data-pin="">
                <td className="sticky left-0 bg-surface font-medium">Unidades</td>
                {dates.map((dt) => <td key={dt} className="r font-medium">{n(totalDia(dt))}</td>)}
                <td className="r font-medium">{n(rows.reduce((s, r) => s + Number(r.units), 0))}</td>
              </tr>
              <tr data-pin="">
                <td className="sticky left-0 bg-surface text-muted">Receita</td>
                {dates.map((dt) => <td key={dt} className="r text-muted">{money(receitaDia(dt))}</td>)}
                <td className="r text-muted">{money(rows.reduce((s, r) => s + Number(r.revenue), 0))}</td>
              </tr>
            </tbody>
          </table>
          </SortableTable>
        </section>
      )}
    </div>
  );
}
