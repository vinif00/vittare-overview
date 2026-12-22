import { getStockCoverage, getSkuMap } from "@/lib/queries";
import { Empty } from "@/components/Empty";
import { Kpi } from "@/components/Kpi";
import { ProductThumb } from "@/components/ProductThumb";
import { LinkAnuncio, urlAmazon } from "@/components/LinkAnuncio";
import { SortableTable } from "@/components/SortableTable";
import { n, dayFull, ago } from "@/lib/format";
import { sortValue } from "@/lib/sort";

const levelLabel = { critical: "Crítico", warning: "Atenção", ok: "Ok", no_sales: "Sem giro" } as const;
const levelRank = { critical: 0, warning: 1, ok: 2, no_sales: 3 } as const;
const levelClass = { critical: "bg-neg-soft text-neg", warning: "bg-warn-soft text-warn", ok: "bg-pos-soft text-pos", no_sales: "bg-bg text-muted" } as const;

export default async function StockPage() {
  // A foto vem de `sku_map.image_url` (0010); em paralelo para não somar latência.
  const [rows, skus] = await Promise.all([getStockCoverage(), getSkuMap()]);
  const imageBySku = new Map(skus.map((s) => [s.seller_sku, s.image_url]));
  // `v_stock_coverage` não traz o ASIN; ele vem do mesmo `sku_map` que já buscamos para a foto.
  const asinBySku = new Map(skus.map((s) => [s.seller_sku, s.asin as string | null]));
  const critical = rows.filter((r) => r.level === "critical").length;
  const warning = rows.filter((r) => r.level === "warning").length;
  return (
    <div className="space-y-4">
      <div className="flex items-baseline justify-between gap-4 flex-wrap">
        <h1 className="text-2xl font-semibold">Estoque e cobertura</h1>
        {rows[0] && <span className="text-xs text-muted">snapshot {ago(rows[0].snapshot_at)}</span>}
      </div>
      {rows.length === 0 ? <Empty title="Nenhum snapshot de estoque">O job "inventory" puxa o estoque FBA a cada 6 horas.</Empty> : (
        <>
          <div className="grid grid-cols-3 gap-3">
            <Kpi label="SKUs críticos" value={String(critical)} tone={critical ? "neg" : undefined} hint="< dias de alerta" />
            <Kpi label="Em atenção" value={String(warning)} tone={warning ? "warn" : undefined} hint="< 30 dias" />
            <Kpi label="SKUs em estoque" value={String(rows.length)} />
          </div>
          <p className="text-xs text-muted">Dias restantes = (disponível + a caminho) ÷ média diária (60% últimos 7 dias, 40% últimos 30). Sugestão de compra cobre lead time + cobertura alvo das configurações.</p>
          <section className="bg-surface border border-line rounded-lg overflow-x-auto">
            <SortableTable>
            <table className="data">
              <thead><tr>
                <th className="w-12" data-nosort></th><th>SKU</th><th>Produto</th><th>Nível</th><th className="r">Disponível</th><th className="r">A caminho</th>
                <th className="r">Média 7d</th><th className="r">Média 30d</th><th className="r">Dias restantes</th><th>Acaba em</th><th className="r">Comprar</th>
              </tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.seller_sku}>
                    <td className="w-12"><ProductThumb src={imageBySku.get(r.seller_sku)} alt={r.title ?? r.seller_sku} /></td>
                    <td className="font-medium" data-sort={sortValue(r.seller_sku)}><LinkAnuncio href={urlAmazon(asinBySku.get(r.seller_sku))}>{r.seller_sku}</LinkAnuncio></td>
                    <td className="max-w-[28ch] truncate" title={r.title ?? ""} data-sort={sortValue(r.title)}>{r.title ?? "—"}</td>
                    <td data-sort={sortValue(levelRank[r.level])}><span className={`px-2 py-0.5 rounded text-xs ${levelClass[r.level]}`}>{levelLabel[r.level]}</span></td>
                    <td className="r" data-sort={sortValue(r.fulfillable_qty)}>{n(r.fulfillable_qty)}</td>
                    <td className="r text-muted" data-sort={sortValue(r.inbound_qty)}>{n(r.inbound_qty)}</td>
                    <td className="r" data-sort={sortValue(r.avg7)}>{n(r.avg7, 1)}</td>
                    <td className="r" data-sort={sortValue(r.avg30)}>{n(r.avg30, 1)}</td>
                    <td className="r font-medium" data-sort={sortValue(r.days_left)}>{r.days_left == null ? "—" : n(r.days_left)}</td>
                    <td data-sort={sortValue(r.stockout_date)}>{r.stockout_date ? dayFull(r.stockout_date) : "—"}</td>
                    <td className="r" data-sort={sortValue(r.suggested_purchase_qty)}>{r.suggested_purchase_qty > 0 ? n(r.suggested_purchase_qty) : "—"}</td>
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
