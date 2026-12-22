import { getDailyUnits, getSkuMap } from "@/lib/queries";
import { Empty } from "@/components/Empty";
import { PeriodSelect } from "@/components/PeriodSelect";
import { ProductThumb } from "@/components/ProductThumb";
import { LinkAnuncio, urlAmazon } from "@/components/LinkAnuncio";
import { SortableTable } from "@/components/SortableTable";
import { daysAgoISO, day, n } from "@/lib/format";
import { sortValue } from "@/lib/sort";

/** A linha é indexada por SKU, mas cai no ASIN quando o pedido não trouxe SKU (ver abaixo). */
const PARECE_ASIN = /^B[A-Z0-9]{9}$/;

export default async function DailySalesPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const { days: d } = await searchParams;
  const days = Number(d) || 14;
  const [units, skus] = await Promise.all([getDailyUnits(days), getSkuMap()]);
  const titles = new Map(skus.map((s) => [s.seller_sku, s.title as string | null]));
  const images = new Map(skus.map((s) => [s.seller_sku, s.image_url as string | null]));
  const asins = new Map(skus.map((s) => [s.seller_sku, s.asin as string | null]));
  // A chave da linha é `seller_sku ?? asin` (ver o laço abaixo): quando o SKU faltou, a própria
  // chave JÁ é o ASIN, e é assim que a linha sem SKU também ganha link.
  const asinDaLinha = (sku: string) => asins.get(sku) ?? (PARECE_ASIN.test(sku) ? sku : null);

  const dates: string[] = [];
  for (let i = days - 1; i >= 0; i--) dates.push(daysAgoISO(i));
  const grid = new Map<string, Map<string, number>>();
  for (const u of units) {
    const sku = u.seller_sku ?? u.asin ?? "?";
    if (!grid.has(sku)) grid.set(sku, new Map());
    grid.get(sku)!.set(u.date, (grid.get(sku)!.get(u.date) ?? 0) + Number(u.units));
  }
  const rows = [...grid.entries()].map(([sku, m]) => ({ sku, m, total: [...m.values()].reduce((a, b) => a + b, 0) })).sort((a, b) => b.total - a.total);
  const max = Math.max(1, ...rows.flatMap((r) => [...r.m.values()]));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <h1 className="text-2xl font-semibold">Unidades vendidas por item e dia</h1>
        <PeriodSelect current={days} options={[7, 14, 30]} />
      </div>
      {rows.length === 0 ? <Empty title="Sem vendas no período" /> : (
        <section className="bg-surface border border-line rounded-lg overflow-x-auto">
          <SortableTable>
          <table className="data">
            <thead><tr>
              <th className="sticky left-0 bg-surface">SKU</th>
              {dates.map((dt) => <th key={dt} className="r">{day(dt)}</th>)}
              <th className="r">Total</th><th className="r">Média/dia</th>
            </tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.sku}>
                  {/* a foto vai DENTRO da célula fixa: uma coluna nova quebraria o `sticky left-0` */}
                  <td className="sticky left-0 bg-surface font-medium" data-sort={sortValue(r.sku)}>
                    <div className="flex items-center gap-2">
                      <ProductThumb src={images.get(r.sku)} alt={titles.get(r.sku) ?? r.sku} size={28} />
                      <div className="min-w-0">
                        <LinkAnuncio href={urlAmazon(asinDaLinha(r.sku))}>{r.sku}</LinkAnuncio>
                        <div className="text-xs text-faint max-w-[22ch] truncate">{titles.get(r.sku) ?? ""}</div>
                      </div>
                    </div>
                  </td>
                  {dates.map((dt) => {
                    const v = r.m.get(dt) ?? 0;
                    const a = v === 0 ? 0 : 0.15 + 0.75 * (v / max);
                    return <td key={dt} className="r" data-sort={sortValue(v)} style={{ background: v ? `rgba(15,118,110,${a.toFixed(2)})` : undefined, color: a > 0.55 ? "#fff" : undefined }}>{v || ""}</td>;
                  })}
                  <td className="r font-medium" data-sort={sortValue(r.total)}>{n(r.total)}</td>
                  <td className="r text-muted" data-sort={sortValue(r.total / days)}>{n(r.total / days, 1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </SortableTable>
        </section>
      )}
    </div>
  );
}
