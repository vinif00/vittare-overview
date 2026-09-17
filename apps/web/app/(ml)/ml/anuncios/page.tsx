import { getMlProductSummary } from "@/lib/ml/queries";
import { Empty } from "@/components/Empty";
import { LinkAnuncio, urlMl } from "@/components/LinkAnuncio";
import { money, n, pct } from "@/lib/format";

const statusLabel: Record<string, string> = { active: "Ativo", paused: "Pausado", closed: "Encerrado" };
const logisticLabel: Record<string, string> = {
  fulfillment: "Full", self_service: "Flex", drop_off: "Correios", xd_drop_off: "Agência", cross_docking: "Coleta",
};

export default async function MlItemsPage() {
  const rows = await getMlProductSummary();
  const semCusto = rows.filter((r) => r.units30 > 0 && r.unit_cost == null);

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Anúncios · últimos 30 dias</h1>

      {rows.length === 0 ? (
        <Empty title="Nenhum anúncio sincronizado">Rode <code>npm run sync -- ml_items</code>.</Empty>
      ) : (
        <>
          {semCusto.length > 0 && (
            <p className="text-xs text-warn bg-warn-soft rounded-md px-3 py-2">
              {semCusto.length} anúncio(s) venderam sem custo vinculado — a margem deles está superestimada.
              Preencha o GTIN no anúncio do ML ou vincule na mão em Configurações.
            </p>
          )}
          <section className="bg-surface border border-line rounded-lg overflow-x-auto">
            <table className="data">
              <thead><tr>
                <th></th><th>Anúncio</th><th>SKU</th><th>Envio</th><th>Status</th>
                <th className="r">Preço</th><th className="r">Custo</th><th className="r">Un. 30d</th>
                <th className="r">Receita 30d</th><th className="r">Margem 30d</th><th className="r">%</th>
                <th className="r">Visitas</th><th className="r">Conv.</th><th className="r">Ads</th><th className="r">ACOS</th>
                <th className="r">Margem − ads</th><th className="r">Estoque</th><th className="r">Dias</th>
              </tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.item_id}-${r.variation_id}`}>
                    <td>{r.thumbnail && <img src={r.thumbnail} alt="" width={28} height={28} className="rounded object-cover" />}</td>
                    <td className="max-w-[32ch] truncate" title={r.title ?? ""}>
                      {r.permalink ? <a href={r.permalink} target="_blank" rel="noreferrer" className="hover:underline">{r.title}</a> : r.title}
                    </td>
                    <td className="text-muted"><LinkAnuncio href={urlMl(r.permalink, r.item_id)}>{r.seller_sku ?? "—"}</LinkAnuncio></td>
                    <td className="text-muted">{logisticLabel[r.logistic_type ?? ""] ?? r.logistic_type ?? "—"}</td>
                    <td className="text-muted">{statusLabel[r.status ?? ""] ?? r.status}</td>
                    <td className="r">{money(r.price, true)}</td>
                    <td className={`r ${r.unit_cost == null ? "text-warn" : "text-muted"}`}>{r.unit_cost == null ? "sem custo" : money(r.unit_cost, true)}</td>
                    <td className="r">{n(r.units30)}</td>
                    <td className="r">{money(r.revenue30)}</td>
                    <td className={`r ${r.gross_margin30 >= 0 ? "text-pos" : "text-neg"}`}>{money(r.gross_margin30)}</td>
                    <td className="r">{pct(r.margin_pct30)}</td>
                    <td className="r text-muted">{n(r.visits30)}</td>
                    <td className="r">{pct(r.conversion30)}</td>
                    <td className={`r ${Number(r.ads_cost30) > 0 ? "" : "text-faint"}`}>{Number(r.ads_cost30) > 0 ? money(r.ads_cost30, true) : "—"}</td>
                    <td className={`r ${Number(r.acos30 ?? 0) > 0.3 ? "text-warn" : ""}`}>{pct(r.acos30)}</td>
                    <td className={`r font-medium ${Number(r.margin_after_ads30) >= 0 ? "" : "text-neg"}`}>{money(r.margin_after_ads30)}</td>
                    <td className="r">{n(r.stock_qty)}</td>
                    <td className="r">{r.days_left == null ? "—" : n(r.days_left)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <p className="text-xs text-faint">
            Conversão = unidades ÷ visitas únicas do anúncio (métrica do ML; não é comparável com as sessões da Amazon).
            <strong>Margem − ads</strong> desconta o investimento em publicidade daquele anúncio nos últimos 30 dias
            (a armazenagem do Full continua fora, porque é cobrada por período — aparece na Visão geral).
          </p>
        </>
      )}
    </div>
  );
}
