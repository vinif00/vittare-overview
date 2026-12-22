import { getMlProductSummary, getMlSettings } from "@/lib/ml/queries";
import { Empty } from "@/components/Empty";
import { Kpi } from "@/components/Kpi";
import { LinkAnuncio, urlMl } from "@/components/LinkAnuncio";
import { RecompraSimulador } from "@/components/RecompraSimulador";
import { TableSearchBar } from "@/components/TableSearchBar";
import { SortableTable } from "@/components/SortableTable";
import { money, n, pct, normalizeSearch } from "@/lib/format";
import { sortValue } from "@/lib/sort";

const statusLabel: Record<string, string> = {
  active: "Ativo",
  paused: "Pausado",
  closed: "Encerrado",
};

const logisticLabel: Record<string, string> = {
  fulfillment: "Full",
  self_service: "Flex",
  drop_off: "Correios",
  xd_drop_off: "Agência",
  cross_docking: "Coleta",
};

const levelClass: Record<string, string> = {
  critical: "bg-neg-soft text-neg",
  warning: "bg-warn-soft text-warn",
  ok: "bg-pos-soft text-pos",
  no_sales: "bg-bg text-muted",
};

const tone = (v: number | null | undefined) =>
  v == null ? "text-muted" : v < 0 ? "text-neg" : v < 0.08 ? "text-warn" : "text-pos";

type Query = { q?: string };

export default async function MlItemsPage({ searchParams }: { searchParams?: Promise<Query> }) {
  const query = (await searchParams)?.q?.trim() ?? "";
  const [allRows, settings] = await Promise.all([getMlProductSummary(), getMlSettings()]);
  const taxPct = settings?.tax_pct ?? 0.095;

  const qNorm = normalizeSearch(query);
  const rows = qNorm
    ? allRows.filter((r) => {
        const skuMatch = normalizeSearch(r.seller_sku).includes(qNorm);
        const titleMatch = normalizeSearch(r.title).includes(qNorm);
        const itemMatch = normalizeSearch(r.item_id).includes(qNorm);
        return skuMatch || titleMatch || itemMatch;
      })
    : allRows;

  const totRevenue = allRows.reduce((s, r) => s + (r.revenue30 ?? 0), 0);
  const totUnits = allRows.reduce((s, r) => s + (r.units30 ?? 0), 0);
  const totMargin = allRows.reduce((s, r) => s + (r.gross_margin30 ?? 0), 0);
  const totAds = allRows.reduce((s, r) => s + (r.ads_cost30 ?? 0), 0);
  const totMarginAfterAds = allRows.reduce((s, r) => s + (r.margin_after_ads30 ?? 0), 0);
  const fullCount = allRows.filter((r) => r.logistic_type === "fulfillment").length;
  const semCusto = allRows.filter((r) => r.unit_cost == null);

  return (
    <div className="space-y-5">
      <div className="flex items-baseline justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-semibold">Anúncios e Produtos · Mercado Livre</h1>
          <p className="text-xs text-muted mt-0.5">
            Desempenho (30 dias), preços, margens, tráfego, publicidade e estoque por anúncio
          </p>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Kpi label="Receita 30d" value={money(totRevenue)} hint={`${n(totUnits)} un. vendidas`} />
        <Kpi
          label="Margem 30d"
          value={money(totMargin)}
          tone={totMargin >= 0 ? "pos" : "neg"}
          hint={totRevenue ? `${pct(totMargin / totRevenue)} da receita` : undefined}
        />
        <Kpi
          label="Margem pós-ads"
          value={money(totMarginAfterAds)}
          tone={totMarginAfterAds >= 0 ? "pos" : "neg"}
          hint={`Ads: ${money(totAds, true)} · ACOS ${pct(totRevenue ? totAds / totRevenue : null)}`}
        />
        <Kpi
          label="Anúncios no Full"
          value={`${fullCount}/${allRows.length}`}
          hint={semCusto.length > 0 ? `${semCusto.length} sem custo vinculado` : "todos com custo vinculado"}
          tone={semCusto.length > 0 ? "warn" : "pos"}
        />
      </div>

      {semCusto.length > 0 && (
        <p className="text-xs text-warn bg-warn-soft rounded-md px-3 py-2">
          {semCusto.length} anúncio(s) sem custo de aquisição vinculado: a margem deles está superestimada.
          Preencha o GTIN no anúncio do ML ou vincule na mão em Configurações.
        </p>
      )}

      {allRows.length > 0 && (
        <TableSearchBar
          placeholder="Buscar por SKU, título do anúncio ou MLB…"
          totalCount={allRows.length}
          filteredCount={rows.length}
        />
      )}

      {allRows.length === 0 ? (
        <Empty title="Nenhum anúncio sincronizado">Rode <code>npm run sync -- ml_items</code>.</Empty>
      ) : rows.length === 0 ? (
        <Empty title="Nenhum anúncio encontrado para a busca">
          Tente buscar por outro termo, SKU ou ID do Mercado Livre (MLB).
        </Empty>
      ) : (
        <section className="bg-surface border border-line rounded-lg overflow-x-auto">
          <SortableTable>
          <table className="data">
            <thead>
              <tr>
                <th className="w-12" data-nosort></th>
                <th>SKU / Anúncio</th>
                <th className="r">Preço Atual<div className="text-xs font-normal text-faint">tarifa · frete · margem · eq.</div></th>
                <th className="r">Vendas 30d<div className="text-xs font-normal text-faint">un. · receita</div></th>
                <th className="r">Margem 30d<div className="text-xs font-normal text-faint">bruta · %</div></th>
                <th className="r">Tráfego<div className="text-xs font-normal text-faint">visitas · conv.</div></th>
                <th className="r">Estoque<div className="text-xs font-normal text-faint">un. · cobertura</div></th>
                <th className="r">Mercado Ads<div className="text-xs font-normal text-faint">investido · ACOS</div></th>
                <th className="r">Margem − ads<div className="text-xs font-normal text-faint">líquida final</div></th>
                <th className="r">Custo un.</th>
                <th data-nosort title="Simule a margem líquida no preço de venda ao alterar o preço de custo do fornecedor">Simulador Recompra<div className="text-xs font-normal text-faint">novo custo → margem</div></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const price = r.price ?? 0;
                const cost = r.unit_cost ?? 0;
                const fallbackCommission = 0.12;

                // Prioridade para taxa e frete atuais:
                // 1. Se o anúncio tem frete/comissão registrados no último pedido realizado, usa o frete do último envio e a comissão real
                // 2. Senão, se teve vendas nos 30d, usa a margem real média do banco
                // 3. Fallback: comissão padrão de 12% sem frete fixo
                const hasLastOrder = r.last_shipping_seller != null || r.last_commission_pct != null;
                const commissionPct = r.last_commission_pct ?? fallbackCommission;
                const shippingFee = r.last_shipping_seller ?? 0;
                const feeAmount = price > 0 ? price * commissionPct : 0;

                const hasSales = r.units30 > 0 && r.gross_margin30 != null && r.unit_cost != null;
                const realUnitMargin = hasSales ? r.gross_margin30 / r.units30 : null;

                const effectiveFeePerUnit =
                  hasLastOrder
                    ? shippingFee
                    : hasSales && price > 0 && r.unit_cost != null && realUnitMargin != null
                    ? Math.max(0, price * (1 - taxPct) - r.unit_cost - realUnitMargin)
                    : 0;

                const unitMargin =
                  price > 0 && r.unit_cost != null
                    ? hasLastOrder
                      ? price * (1 - commissionPct - taxPct) - shippingFee - cost
                      : hasSales
                      ? realUnitMargin
                      : price * (1 - fallbackCommission - taxPct) - cost
                    : null;
                const unitMarginPct = price > 0 && unitMargin != null ? unitMargin / price : null;

                const breakeven =
                  1 - (hasLastOrder ? commissionPct : fallbackCommission) - taxPct > 0 && r.unit_cost != null
                    ? hasLastOrder
                      ? (cost + shippingFee) / (1 - commissionPct - taxPct)
                      : hasSales && realUnitMargin != null
                      ? (cost + effectiveFeePerUnit) / (1 - taxPct)
                      : cost / (1 - fallbackCommission - taxPct)
                    : null;

                const logisticName = logisticLabel[r.logistic_type ?? ""] ?? r.logistic_type ?? "—";
                const isFulfillment = r.logistic_type === "fulfillment";

                return (
                  <tr key={`${r.item_id}-${r.variation_id}`}>
                    {/* 1. Thumbnail */}
                    <td className="w-12">
                      {r.thumbnail ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={r.thumbnail}
                          alt=""
                          loading="lazy"
                          className="h-10 w-10 rounded object-contain bg-white border border-line"
                        />
                      ) : (
                        <div className="h-10 w-10 rounded bg-bg border border-line" />
                      )}
                    </td>

                    {/* 2. SKU / Item ID / Título */}
                    <td className="font-medium max-w-[26ch]" data-sort={sortValue(r.seller_sku ?? r.item_id)}>
                      <LinkAnuncio href={urlMl(r.permalink, r.item_id)}>
                        {r.seller_sku ?? r.item_id}
                      </LinkAnuncio>
                      <div className="text-xs text-faint flex items-center gap-1.5 flex-wrap">
                        <span>{r.item_id}</span>
                        {r.variation_id && <span>· variação</span>}
                        <span className={`px-1.5 py-0.2 rounded text-[10px] ${isFulfillment ? "bg-pos-soft text-pos font-medium" : "bg-bg text-muted"}`}>
                          {logisticName}
                        </span>
                        <span className="text-muted text-[10px]">· {statusLabel[r.status ?? ""] ?? r.status}</span>
                      </div>
                      <div className="text-xs text-muted truncate mt-0.5" title={r.title ?? ""}>
                        {r.permalink ? (
                          <a href={r.permalink} target="_blank" rel="noreferrer" className="hover:underline">
                            {r.title}
                          </a>
                        ) : (
                          r.title ?? "—"
                        )}
                      </div>
                    </td>

                    {/* 3. Preço Atual + Deduções (Tarifa · Frete) + Margem/unidade + Breakeven */}
                    <td className="r whitespace-nowrap" data-sort={sortValue(r.price)}>
                      {r.price != null ? (
                        <>
                          <div className="font-medium">{money(r.price, true)}</div>
                          {(feeAmount > 0 || shippingFee > 0) && (
                            <div
                              className="text-[11px] text-faint"
                              title={`Tarifa ML (${pct(commissionPct)}): -${money(feeAmount, true)} | Frete vendedor: ${shippingFee > 0 ? `-${money(shippingFee, true)}` : "grátis / comprador"}`}
                            >
                              -{money(feeAmount, true)}
                              {shippingFee > 0 ? ` · -${money(shippingFee, true)}` : ""}
                            </div>
                          )}
                          <div className={`text-xs ${tone(unitMarginPct)}`}>
                            {unitMargin != null ? `${money(unitMargin, true)} · ${pct(unitMarginPct)}` : "—"}
                            {r.unit_cost == null && <span title="sem custo vinculado"> · s/ custo</span>}
                          </div>
                          {breakeven != null && (
                            <div className="text-xs text-faint" title="Preço de equilíbrio (margem zero)">
                              eq. {money(breakeven, true)}
                            </div>
                          )}
                        </>
                      ) : (
                        <span className="text-faint">—</span>
                      )}
                    </td>

                    {/* 4. Vendas 30d */}
                    <td className="r whitespace-nowrap" data-sort={sortValue(r.units30)}>
                      <div className="font-medium">{n(r.units30)} un.</div>
                      <div className="text-xs text-muted">{money(r.revenue30)}</div>
                    </td>

                    {/* 5. Margem 30d */}
                    <td className="r whitespace-nowrap" data-sort={sortValue(r.gross_margin30)}>
                      <div className={`font-medium ${r.gross_margin30 >= 0 ? "text-pos" : "text-neg"}`}>
                        {money(r.gross_margin30)}
                      </div>
                      <div className="text-xs text-muted">{pct(r.margin_pct30)}</div>
                    </td>

                    {/* 6. Tráfego & Conversão */}
                    <td className="r whitespace-nowrap" data-sort={sortValue(r.visits30)}>
                      <div>{n(r.visits30)} visitas</div>
                      <div className="text-xs text-muted">{pct(r.conversion30)} conv.</div>
                    </td>

                    {/* 7. Estoque & Cobertura */}
                    <td className="r whitespace-nowrap" data-sort={sortValue(r.stock_qty)}>
                      <div>{n(r.stock_qty)} un.</div>
                      <div className="mt-0.5">
                        <span className={`px-2 py-0.5 rounded text-xs ${levelClass[r.stock_level ?? "no_sales"]}`}>
                          {r.days_left == null ? "—" : `${n(r.days_left)} d`}
                        </span>
                      </div>
                    </td>

                    {/* 8. Mercado Ads */}
                    <td className="r whitespace-nowrap" data-sort={sortValue(r.ads_cost30)}>
                      <div className={Number(r.ads_cost30) > 0 ? "font-medium" : "text-faint"}>
                        {Number(r.ads_cost30) > 0 ? money(r.ads_cost30, true) : "—"}
                      </div>
                      {Number(r.ads_cost30) > 0 && (
                        <div className={`text-xs ${Number(r.acos30 ?? 0) > 0.3 ? "text-warn" : "text-muted"}`}>
                          ACOS {pct(r.acos30)}
                        </div>
                      )}
                    </td>

                    {/* 9. Margem − Ads (Líquida Final) */}
                    <td className="r whitespace-nowrap" data-sort={sortValue(r.margin_after_ads30)}>
                      <div className={`font-medium ${Number(r.margin_after_ads30) >= 0 ? "text-pos" : "text-neg"}`}>
                        {money(r.margin_after_ads30)}
                      </div>
                      <div className="text-xs text-faint">
                        {r.revenue30 > 0 ? pct(r.margin_after_ads30 / r.revenue30) : "—"}
                      </div>
                    </td>

                    {/* 10. Custo Unitário */}
                    <td className={`r whitespace-nowrap ${r.unit_cost == null ? "text-warn" : "text-muted"}`} data-sort={sortValue(r.unit_cost)}>
                      {r.unit_cost == null ? "sem custo" : money(r.unit_cost, true)}
                    </td>

                    {/* 11. Simulador de Recompra */}
                    <td className="whitespace-nowrap">
                      <RecompraSimulador
                        currentCost={r.unit_cost}
                        myPrice={r.price}
                        commissionPct={hasLastOrder ? commissionPct : hasSales ? 0 : fallbackCommission}
                        fixedFee={effectiveFeePerUnit}
                        taxPct={taxPct}
                        label="No anúncio:"
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </SortableTable>
        </section>
      )}

      <p className="text-xs text-faint">
        <strong>Conversão</strong> = unidades ÷ visitas únicas do anúncio no Mercado Livre.
        <strong>Margem − ads</strong> desconta o investimento do Mercado Ads dos últimos 30 dias.
        <strong>Simulador de Recompra</strong> calcula a margem líquida unitária em tempo real ao digitar o novo custo do fornecedor.
      </p>
    </div>
  );
}
