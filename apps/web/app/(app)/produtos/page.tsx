import { getProductSummary, getSkuMap, getSkuPricing, getLastPriceChanges } from "@/lib/queries";
import { PricingTable } from "@/components/PricingTable";
import { Empty } from "@/components/Empty";
import { LinkAnuncio, urlAmazon } from "@/components/LinkAnuncio";
import { money, n, pct } from "@/lib/format";

const levelClass: Record<string, string> = { critical: "bg-neg-soft text-neg", warning: "bg-warn-soft text-warn", ok: "bg-pos-soft text-pos", no_sales: "bg-bg text-muted" };

export default async function ProductsPage() {
  const [rows, skus, pricing, changes] = await Promise.all([getProductSummary(), getSkuMap(), getSkuPricing(), getLastPriceChanges()]);
  const imageBySku = new Map(skus.map((s) => [s.seller_sku, s.image_url]));
  const missing = rows.filter((r) => r.avg_unit_cost == null);
  return (
    <div className="space-y-4">
      <div className="flex items-baseline justify-between gap-4 flex-wrap">
        <h1 className="text-xl font-semibold">Produtos <span className="text-muted font-normal text-base">últimos 30 dias</span></h1>
        <a href="#precos" className="text-sm text-accent hover:underline">↓ Preço e oferta em destaque</a>
      </div>
      {missing.length > 0 && (
        <p className="text-xs text-warn bg-warn-soft rounded-md px-3 py-2">{missing.length} SKU(s) sem custo de aquisição: a margem deles está superestimada. Vincule o EAN em Configurações → Mapa de SKUs.</p>
      )}
      {rows.length === 0 ? <Empty title="Nenhum SKU mapeado">O job "listings" cria o mapa SKU ↔ ASIN a partir da Amazon.</Empty> : (
        <section className="bg-surface border border-line rounded-lg overflow-x-auto">
          <table className="data">
            <thead><tr>
              <th></th><th>SKU</th><th>Produto</th><th className="r">Un.</th><th className="r">Receita</th><th className="r">Margem</th><th className="r">%</th>
              <th className="r">Sessões</th><th className="r">Conv.</th><th className="r">Buy Box</th><th className="r">Custo un.</th><th className="r">Estoque</th><th className="r">Dias</th>
            </tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.seller_sku}>
                  <td className="w-12">{imageBySku.get(r.seller_sku) ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={imageBySku.get(r.seller_sku) as string} alt="" loading="lazy" className="h-10 w-10 rounded object-contain bg-white border border-line" />
                  ) : <div className="h-10 w-10 rounded bg-bg border border-line" />}</td>
                  <td className="font-medium">
                    <LinkAnuncio href={urlAmazon(r.asin)}>{r.seller_sku}</LinkAnuncio>
                    <div className="text-xs text-faint">{r.asin}</div>
                  </td>
                  <td className="max-w-[28ch] truncate" title={r.title ?? ""}>{r.title ?? "—"}</td>
                  <td className="r">{n(r.units30)}</td>
                  <td className="r">{money(r.revenue30)}</td>
                  <td className={`r font-medium ${r.gross_margin30 >= 0 ? "text-pos" : "text-neg"}`}>{money(r.gross_margin30)}</td>
                  <td className="r">{pct(r.margin_pct30)}</td>
                  <td className="r">{n(r.sessions)}</td>
                  <td className="r">{pct(r.conversion)}</td>
                  <td className="r">{pct(r.buy_box_pct, 0)}</td>
                  <td className={`r ${r.avg_unit_cost == null ? "text-warn" : ""}`}>{r.avg_unit_cost == null ? "sem custo" : money(r.avg_unit_cost, true)}</td>
                  <td className="r">{n(r.stock_total)}</td>
                  <td className="r"><span className={`px-2 py-0.5 rounded text-xs ${levelClass[r.stock_level ?? "no_sales"]}`}>{r.days_left == null ? "—" : n(r.days_left)}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <PricingTable rows={pricing} imageBySku={imageBySku} units30BySku={new Map(rows.map((r) => [r.seller_sku, r.units30]))} changes={changes} />
    </div>
  );
}
