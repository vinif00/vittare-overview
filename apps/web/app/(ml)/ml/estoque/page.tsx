import { getMlStockCoverage, getMlItems } from "@/lib/ml/queries";
import { Empty } from "@/components/Empty";
import { Kpi } from "@/components/Kpi";
import { LinkAnuncio, urlMl } from "@/components/LinkAnuncio";
import { SortableTable } from "@/components/SortableTable";
import { n } from "@/lib/format";
import { sortValue } from "@/lib/sort";

const levelLabel = { critical: "Crítico", warning: "Atenção", ok: "Ok", no_sales: "Sem giro" } as const;
const levelClass = { critical: "bg-neg-soft text-neg", warning: "bg-warn-soft text-warn", ok: "bg-pos-soft text-pos", no_sales: "bg-bg text-muted" } as const;
const levelRank = { critical: 0, warning: 1, ok: 2, no_sales: 3 } as const;

export default async function MlStockPage() {
  const [rows, items] = await Promise.all([getMlStockCoverage(), getMlItems()]);
  const permalinkByItem = new Map(items.map((i) => [i.item_id, i.permalink]));
  const critical = rows.filter((r) => r.level === "critical").length;
  const warning = rows.filter((r) => r.level === "warning").length;
  const full = rows.filter((r) => r.is_full).length;

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Estoque e cobertura · Mercado Livre</h1>

      {rows.length === 0 ? (
        <Empty title="Nenhum anúncio">Rode <code>npm run sync -- ml_items</code> e <code>ml_stock</code>.</Empty>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-3">
            <Kpi label="Anúncios críticos" value={String(critical)} tone={critical ? "neg" : undefined} hint="abaixo dos dias de alerta" />
            <Kpi label="Em atenção" value={String(warning)} tone={warning ? "warn" : undefined} hint="abaixo da cobertura alvo" />
            <Kpi label="Anúncios no Full" value={`${full}/${rows.length}`} />
          </div>

          <p className="text-xs text-muted">
            Anúncio no Full usa o estoque do fulfillment (<code>/inventories/…/stock</code>); os demais usam a quantidade publicada
            no anúncio, que é o único número que a API expõe. Dias restantes = estoque ÷ (60% média 7d + 40% média 30d).
          </p>

          <section className="bg-surface border border-line rounded-lg overflow-x-auto">
            <SortableTable>
            <table className="data">
              <thead><tr>
                <th data-nosort></th><th>Anúncio</th><th>SKU</th><th>Envio</th><th>Nível</th>
                <th className="r">Estoque</th><th className="r">Indisponível</th>
                <th className="r">Média 7d</th><th className="r">Média 30d</th><th className="r">Dias</th><th className="r">Comprar</th>
              </tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.item_id}-${r.variation_id}`}>
                    <td>{r.thumbnail && <img src={r.thumbnail} alt="" width={28} height={28} className="rounded object-cover" />}</td>
                    <td className="max-w-[30ch] truncate" title={r.title ?? ""} data-sort={sortValue(r.title ?? r.item_id)}>{r.title ?? r.item_id}</td>
                    <td className="text-muted" data-sort={sortValue(r.seller_sku)}><LinkAnuncio href={urlMl(permalinkByItem.get(r.item_id), r.item_id)}>{r.seller_sku ?? "—"}</LinkAnuncio></td>
                    <td className="text-muted" data-sort={sortValue(r.is_full ? "Full" : "Próprio")}>{r.is_full ? "Full" : "Próprio"}</td>
                    <td data-sort={sortValue(levelRank[r.level])}><span className={`px-2 py-0.5 rounded text-xs ${levelClass[r.level]}`}>{levelLabel[r.level]}</span></td>
                    <td className="r font-medium" data-sort={sortValue(r.stock_qty)}>{n(r.stock_qty)}</td>
                    <td className="r text-muted" data-sort={sortValue(r.not_available_qty)}>{r.not_available_qty ? n(r.not_available_qty) : "—"}</td>
                    <td className="r" data-sort={sortValue(r.avg7)}>{n(r.avg7, 1)}</td>
                    <td className="r" data-sort={sortValue(r.avg30)}>{n(r.avg30, 1)}</td>
                    <td className="r font-medium" data-sort={sortValue(r.days_left)}>{r.days_left == null ? "—" : n(r.days_left)}</td>
                    <td className="r" data-sort={sortValue(r.suggested_purchase)}>{r.suggested_purchase > 0 ? n(r.suggested_purchase) : "—"}</td>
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
