import { getProductSummary, getSkuMap, getSkuPricing, getLastPriceChanges } from "@/lib/queries";
import { setSkuPrice } from "@/app/(app)/produtos/actions";
import { SubmitButton } from "@/components/SubmitButton";
import { Empty } from "@/components/Empty";
import { Kpi } from "@/components/Kpi";
import { LinkAnuncio, urlAmazon } from "@/components/LinkAnuncio";
import { RecompraSimulador } from "@/components/RecompraSimulador";
import { TableSearchBar } from "@/components/TableSearchBar";
import { SortableTable } from "@/components/SortableTable";
import { money, n, pct, ago, normalizeSearch } from "@/lib/format";
import { sortValue } from "@/lib/sort";

const levelClass: Record<string, string> = {
  critical: "bg-neg-soft text-neg",
  warning: "bg-warn-soft text-warn",
  ok: "bg-pos-soft text-pos",
  no_sales: "bg-bg text-muted",
};

const tone = (v: number | null | undefined) =>
  v == null ? "text-muted" : v < 0 ? "text-neg" : v < 0.08 ? "text-warn" : "text-pos";

type Query = { q?: string };

export default async function ProductsPage({ searchParams }: { searchParams?: Promise<Query> }) {
  const query = (await searchParams)?.q?.trim() ?? "";
  const [allRows, skus, pricing, changes] = await Promise.all([
    getProductSummary(),
    getSkuMap(),
    getSkuPricing(),
    getLastPriceChanges(),
  ]);

  const imageBySku = new Map(skus.map((s) => [s.seller_sku, s.image_url]));
  const pricingBySku = new Map(pricing.map((p) => [p.seller_sku, p]));
  const missing = allRows.filter((r) => r.avg_unit_cost == null);
  const workerConfigured = !!process.env.WORKER_URL && !process.env.WORKER_URL.includes("PLACEHOLDER");
  const lastPricingFetch = pricing.map((r) => r.fetched_at).filter(Boolean).sort().at(-1);

  const qNorm = normalizeSearch(query);
  const rows = qNorm
    ? allRows.filter((r) => {
        const skuMatch = normalizeSearch(r.seller_sku).includes(qNorm);
        const titleMatch = normalizeSearch(r.title).includes(qNorm);
        const asinMatch = normalizeSearch(r.asin).includes(qNorm);
        return skuMatch || titleMatch || asinMatch;
      })
    : allRows;

  const totRevenue = allRows.reduce((s, r) => s + (r.revenue30 ?? 0), 0);
  const totMargin = allRows.reduce((s, r) => s + (r.gross_margin30 ?? 0), 0);
  const totUnits = allRows.reduce((s, r) => s + (r.units30 ?? 0), 0);
  const bbMine = pricing.filter((p) => p.my_is_buybox === true).length;

  // Estoque (disponível + a caminho) vendido no preço da oferta em destaque.
  // Sem oferta ou sem custo o lucro ficaria chute: esses SKUs ficam de fora dos dois totais.
  let estoqueFaturamento = 0;
  let estoqueLucro = 0;
  let estoqueUn = 0;
  let estoqueSkus = 0;
  let estoqueFora = 0;
  for (const r of allRows) {
    const qty = r.stock_total ?? 0;
    if (qty <= 0) continue;
    const pr = pricingBySku.get(r.seller_sku);
    const preco = pr?.buybox_exists ? pr.buybox_landed : null;
    const margem = pr?.margin_at_buybox;
    if (preco == null || margem == null || r.avg_unit_cost == null) {
      estoqueFora += 1;
      continue;
    }
    estoqueFaturamento += qty * preco;
    estoqueLucro += qty * margem;
    estoqueUn += qty;
    estoqueSkus += 1;
  }

  return (
    <div className="space-y-5">
      <div className="flex items-baseline justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-semibold">Produtos e Preços · Amazon</h1>
          <p className="text-xs text-muted mt-0.5">
            Dados unificados de desempenho (30 dias), Buy Box, preços concorrentes e estoque por SKU
            {lastPricingFetch && ` · preços atualizados ${ago(lastPricingFetch)}`}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
        <Kpi label="Receita 30d" value={money(totRevenue)} hint={`${n(totUnits)} un. vendidas`} />
        <Kpi
          label="Margem 30d"
          value={money(totMargin)}
          tone={totMargin >= 0 ? "pos" : "neg"}
          hint={totRevenue ? `${pct(totMargin / totRevenue)} da receita` : undefined}
        />
        <Kpi
          label="Ofertas em destaque"
          value={`${bbMine}/${allRows.length}`}
          tone={bbMine > 0 ? "pos" : undefined}
          hint="Buy Box sua no momento"
        />
        <Kpi
          label="SKUs cadastrados"
          value={String(allRows.length)}
          hint={missing.length > 0 ? `${missing.length} sem custo vinculado` : "todos com custo vinculado"}
          tone={missing.length > 0 ? "warn" : "pos"}
        />
        <Kpi
          label="Faturamento do estoque"
          value={money(estoqueFaturamento)}
          hint={`${n(estoqueUn)} un. em ${estoqueSkus} SKUs no preço da oferta em destaque${estoqueFora > 0 ? ` · ${estoqueFora} de fora` : ""}`}
        />
        <Kpi
          label="Lucro do estoque"
          value={money(estoqueLucro)}
          tone={estoqueLucro >= 0 ? "pos" : "neg"}
          hint={
            estoqueFaturamento > 0
              ? `${pct(estoqueLucro / estoqueFaturamento)} da oferta em destaque · disponível + a caminho`
              : "sem estoque com oferta em destaque e custo"
          }
        />
      </div>

      {missing.length > 0 && (
        <p className="text-xs text-warn bg-warn-soft rounded-md px-3 py-2">
          {missing.length} SKU(s) sem custo de aquisição vinculado: a margem deles está superestimada. Vincule o produto em Configurações → Mapa de SKUs.
        </p>
      )}

      {allRows.length > 0 && (
        <TableSearchBar
          placeholder="Buscar por SKU, nome do produto ou ASIN…"
          totalCount={allRows.length}
          filteredCount={rows.length}
        />
      )}

      {allRows.length === 0 ? (
        <Empty title="Nenhum SKU mapeado">O job &quot;listings&quot; cria o mapa SKU ↔ ASIN a partir da Amazon.</Empty>
      ) : rows.length === 0 ? (
        <Empty title="Nenhum produto encontrado para a busca">
          Tente buscar por outro termo, SKU ou ASIN.
        </Empty>
      ) : (
        <section className="bg-surface border border-line rounded-lg overflow-x-auto">
          <SortableTable>
          <table className="data">
            <thead>
              <tr>
                <th className="w-12" data-nosort></th>
                <th>SKU / Produto</th>
                <th className="r">Meu Preço<div className="text-xs font-normal text-faint">tarifa · FBA · margem · eq.</div></th>
                <th className="r">Vendas 30d<div className="text-xs font-normal text-faint">un. · receita</div></th>
                <th className="r">Margem 30d<div className="text-xs font-normal text-faint">líquida · %</div></th>
                <th className="r">Tráfego<div className="text-xs font-normal text-faint">sessões · conv.</div></th>
                <th className="r">Estoque<div className="text-xs font-normal text-faint">un. · cobertura</div></th>
                <th className="r">Oferta em destaque<div className="text-xs font-normal text-faint">total · margem</div></th>
                <th className="r" title="Preço estimado pela Amazon para ganhar a oferta em destaque (FOEP)">Preço p/ destaque<div className="text-xs font-normal text-faint">FOEP · margem</div></th>
                <th className="r">Custo un.</th>
                <th data-nosort title="Simule a margem no preço atual e na Buy Box ao alterar o preço de custo do fornecedor">Simulador Recompra<div className="text-xs font-normal text-faint">novo custo → margem</div></th>
                <th className="sticky right-0 bg-surface shadow-[-6px_0_8px_-6px_rgba(0,0,0,0.15)]" data-nosort>Ação</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const pr = pricingBySku.get(r.seller_sku);
                const img = imageBySku.get(r.seller_sku);
                const mine = pr?.my_is_buybox === true;
                const feeAmount = pr?.my_price != null && pr.commission_pct != null ? pr.my_price * pr.commission_pct : 0;
                const fbaFee = pr?.fixed_fee ?? 0;
                const bbLabel = !pr?.buybox_exists
                  ? "sem oferta em destaque"
                  : mine
                  ? "sua"
                  : `${pr.buybox_is_fba ? "FBA" : "vendedor (DBA/FBM)"}${pr.buybox_shipping ? ` · frete ${money(pr.buybox_shipping, true)}` : " · frete grátis"}`;
                const diff = pr?.match_price != null && pr?.my_price != null ? pr.match_price - pr.my_price : null;

                return (
                  <tr key={r.seller_sku}>
                    {/* 1. Thumbnail */}
                    <td className="w-12">
                      {img ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={img}
                          alt=""
                          loading="lazy"
                          className="h-11 w-11 rounded-lg object-contain bg-white/90 border border-line"
                        />
                      ) : (
                        <div className="h-10 w-10 rounded bg-bg border border-line" />
                      )}
                    </td>

                    {/* 2. SKU / ASIN / Título */}
                    <td className="font-medium max-w-[26ch]" data-sort={sortValue(r.seller_sku)}>
                      <LinkAnuncio href={urlAmazon(r.asin)}>{r.seller_sku}</LinkAnuncio>
                      <div className="text-xs text-faint flex items-center gap-1.5 flex-wrap">
                        <span>{r.asin}</span>
                        {pr?.offers_count != null && (
                          <span>· {pr.offers_count} {pr.offers_count === 1 ? "oferta" : "ofertas"}</span>
                        )}
                      </div>
                      <div className="text-xs text-muted truncate mt-0.5" title={r.title ?? ""}>
                        {r.title ?? "—"}
                      </div>
                    </td>

                    {/* 3. Meu Preço + Margem Unidade + Breakeven */}
                    <td className="r whitespace-nowrap" data-sort={sortValue(pr?.my_price)}>
                      {pr?.my_price != null ? (
                        <>
                          <div className="font-medium">
                            {money(pr.my_price, true)}
                            {pr.my_shipping ? <span className="text-xs text-faint"> + {money(pr.my_shipping, true)}</span> : null}
                          </div>
                          {(feeAmount > 0 || fbaFee > 0) && (
                            <div
                              className="text-[11px] text-faint"
                              title={`Comissão Amazon (${pct(pr.commission_pct)}): -${money(feeAmount, true)} | Tarifa FBA/fixa: ${fbaFee > 0 ? `-${money(fbaFee, true)}` : "grátis"}`}
                            >
                              -{money(feeAmount, true)}
                              {fbaFee > 0 ? ` · -${money(fbaFee, true)}` : ""}
                            </div>
                          )}
                          <div className={`text-xs ${tone(pr.margin_pct_at_my_price)}`}>
                            {money(pr.margin_at_my_price, true)} · {pct(pr.margin_pct_at_my_price)}
                            {pr.unit_cost == null && <span title="sem custo vinculado"> · s/ custo</span>}
                          </div>
                          {pr.breakeven_price != null && (
                            <div className="text-xs text-faint" title="Preço de equilíbrio (margem zero)">
                              eq. {money(pr.breakeven_price, true)}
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
                    <td className="r whitespace-nowrap" data-sort={sortValue(r.sessions)}>
                      <div>{n(r.sessions)} sessões</div>
                      <div className="text-xs text-muted">
                        {pct(r.conversion)} conv. · {pct(r.buy_box_pct, 0)} BB
                      </div>
                    </td>

                    {/* 7. Estoque & Cobertura */}
                    <td className="r whitespace-nowrap" data-sort={sortValue(r.stock_total)}>
                      <div>{n(r.stock_total)} un.</div>
                      <div className="mt-0.5">
                        <span className={`px-2 py-0.5 rounded text-xs ${levelClass[r.stock_level ?? "no_sales"]}`}>
                          {r.days_left == null ? "—" : `${n(r.days_left)} d`}
                        </span>
                      </div>
                    </td>

                    {/* 8. Oferta em Destaque (Buy Box) */}
                    <td className="r whitespace-nowrap" data-sort={sortValue(pr?.buybox_landed)}>
                      {pr?.buybox_exists ? (
                        <>
                          {mine ? (
                            <div className="text-pos font-medium text-sm flex items-center justify-end gap-1.5">
                              <span className="inline-block w-2 h-2 rounded-full bg-pos"></span>
                              <span>Sua (Buy Box)</span>
                            </div>
                          ) : (
                            <div>
                              <span className="font-medium">{money(pr.buybox_landed, true)}</span>
                              {diff != null && (
                                <span className={`text-xs font-normal ${diff < 0 ? "text-neg" : "text-pos"}`}>
                                  {" "}({diff < 0 ? "−" : "+"}{money(Math.abs(diff), true)})
                                </span>
                              )}
                            </div>
                          )}
                          <div className="text-xs text-faint">
                            {!mine && <span>{bbLabel}</span>}
                            {!mine && pr.margin_at_buybox != null && (
                              <span className={tone(pr.margin_pct_at_buybox)}>
                                {" "}· margem {money(pr.margin_at_buybox, true)} ({pct(pr.margin_pct_at_buybox)})
                              </span>
                            )}
                          </div>
                        </>
                      ) : (
                        <span className="text-faint">Sem destaque</span>
                      )}
                    </td>

                    {/* 9. Preço p/ Destaque (FOEP) */}
                    <td className={`r whitespace-nowrap ${pr?.foep_price != null ? tone(pr.foep_price > 0 ? (pr.margin_at_foep ?? 0) / pr.foep_price : null) : "text-muted"}`} data-sort={sortValue(pr?.foep_price ?? pr?.competitive_price)}>
                      {pr?.foep_price != null ? (
                        <>
                          <div className="font-medium">{money(pr.foep_price, true)}</div>
                          <div className="text-xs opacity-80">margem {money(pr.margin_at_foep, true)}</div>
                        </>
                      ) : pr?.competitive_price != null ? (
                        <>
                          <div className="font-medium text-muted">{money(pr.competitive_price, true)}</div>
                          <div className="text-xs text-faint">competitivo</div>
                        </>
                      ) : (
                        <span className="text-xs text-faint">{pr?.foep_status === "NO_COMPETING_OFFER" ? "sem concorr." : "—"}</span>
                      )}
                    </td>

                    {/* 10. Custo Unitário */}
                    <td className={`r whitespace-nowrap ${r.avg_unit_cost == null ? "text-warn" : "text-muted"}`} data-sort={sortValue(r.avg_unit_cost)}>
                      {r.avg_unit_cost == null ? "sem custo" : money(r.avg_unit_cost, true)}
                    </td>

                    {/* 11. Simulador de Recompra */}
                    <td className="whitespace-nowrap">
                      <RecompraSimulador
                        currentCost={r.avg_unit_cost ?? pr?.unit_cost ?? null}
                        myPrice={pr?.my_price ?? null}
                        buyboxPrice={pr?.buybox_landed ?? pr?.buybox_price ?? null}
                        commissionPct={pr?.commission_pct ?? 0.135}
                        fixedFee={pr?.fixed_fee ?? 6}
                        taxPct={pr?.tax_pct ?? 0}
                      />
                    </td>

                    {/* 11. Ação (Igualar / Subir / Feedback) */}
                    <td className="sticky right-0 bg-surface shadow-[-6px_0_8px_-6px_rgba(0,0,0,0.15)] whitespace-nowrap">
                      {mine && pr?.foep_price != null && pr.my_price != null && pr.foep_price > pr.my_price + 0.5 ? (
                        <form action={setSkuPrice} className="flex items-center gap-1" title="Você já tem a oferta em destaque; a Amazon estima que dá para subir até este preço">
                          <input type="hidden" name="seller_sku" value={r.seller_sku} />
                          <input type="hidden" name="reason" value="subir até o preço p/ destaque" />
                          <input
                            name="price"
                            defaultValue={pr.foep_price.toFixed(2).replace(".", ",")}
                            className="w-20 rounded-md border border-line px-2 py-1 text-right text-sm"
                            inputMode="decimal"
                          />
                          <SubmitButton
                            disabled={!workerConfigured}
                            pendingText="Enviando…"
                            doneText="enviado"
                            className="rounded-md px-2.5 py-1 text-xs border border-pos text-pos hover:bg-pos-soft"
                          >
                            Subir
                          </SubmitButton>
                        </form>
                      ) : mine ? (
                        <span className="text-xs text-pos font-medium">Buy Box sua ✓</span>
                      ) : pr?.match_price != null ? (
                        <form action={setSkuPrice} className="flex items-center gap-1">
                          <input type="hidden" name="seller_sku" value={r.seller_sku} />
                          <input type="hidden" name="reason" value="igualar oferta em destaque" />
                          <input
                            name="price"
                            defaultValue={pr.match_price.toFixed(2).replace(".", ",")}
                            className="w-20 rounded-md border border-line px-2 py-1 text-right text-sm"
                            inputMode="decimal"
                          />
                          <SubmitButton
                            disabled={!workerConfigured}
                            title={workerConfigured ? "Envia o novo preço para a Amazon" : "WORKER_URL não configurado"}
                            pendingText="Enviando…"
                            doneText="enviado"
                            className={`rounded-md px-2.5 py-1 text-xs ${
                              (pr.margin_at_buybox ?? 0) < 0
                                ? "border border-neg text-neg hover:bg-neg-soft"
                                : "bg-ink text-bg hover:opacity-90"
                            }`}
                          >
                            Igualar
                          </SubmitButton>
                        </form>
                      ) : (
                        <span className="text-xs text-muted">—</span>
                      )}
                      {(() => {
                        const c = changes?.get(r.seller_sku);
                        if (!c) return null;
                        const releu = !!pr?.fetched_at && new Date(pr.fetched_at) > new Date(c.requested_at);
                        const velho = Date.now() - new Date(c.requested_at).getTime() > 10 * 60_000;
                        if (c.status !== "error" && (releu || velho)) return null;
                        const cls = c.status === "error" ? "text-neg" : c.status === "accepted" ? "text-pos" : "text-muted";
                        const label = c.status === "error" ? `erro: ${(c.error ?? "").slice(0, 36)}`
                          : c.status === "accepted" ? "aceito pela Amazon" : "enviado";
                        return (
                          <div className={`text-[11px] mt-1 ${cls}`} title={c.error ?? ""}>
                            {money(c.old_price, true)} → {money(c.new_price, true)} · {label}
                          </div>
                        );
                      })()}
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
        <strong>Margem esperada por unidade</strong> desconta comissão da categoria, taxas fixas reais do FBA, custo unitário e alíquota de imposto configurada.
        <strong>Preço p/ destaque</strong> é o valor estimado pela Amazon (FOEP) para vencer a Buy Box.
        <strong>Igualar</strong> preenche o valor total da oferta em destaque (preço + frete da concorrente).
      </p>
    </div>
  );
}
