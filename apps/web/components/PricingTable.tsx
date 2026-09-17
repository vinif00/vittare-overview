import type { SkuPricing } from "@amz/db";
import { money, pct, ago } from "@/lib/format";
import type { PriceChange } from "@/lib/queries";
import { setSkuPrice } from "@/app/(app)/produtos/actions";
import { SubmitButton } from "@/components/SubmitButton";
import { LinkAnuncio, urlAmazon } from "@/components/LinkAnuncio";

const tone = (v: number | null | undefined) => (v == null ? "text-muted" : v < 0 ? "text-neg" : v < 0.08 ? "text-warn" : "text-pos");

export function PricingTable({ rows, imageBySku, units30BySku, changes }: {
  rows: SkuPricing[]; imageBySku: Map<string, string | null>; units30BySku: Map<string, number>; changes?: Map<string, PriceChange>;
}) {
  const hasData = rows.some((r) => r.fetched_at);
  const sorted = [...rows].sort((a, b) => (units30BySku.get(b.seller_sku) ?? 0) - (units30BySku.get(a.seller_sku) ?? 0));
  const fetched = rows.map((r) => r.fetched_at).filter(Boolean).sort().at(-1);
  const workerConfigured = !!process.env.WORKER_URL && !process.env.WORKER_URL.includes("PLACEHOLDER");

  return (
    <section id="precos" className="space-y-2 scroll-mt-4">
      <div className="flex items-baseline justify-between gap-4 flex-wrap">
        <h2 className="font-medium">Preço e oferta em destaque <span className="text-muted font-normal text-sm">{fetched ? `atualizado ${ago(fetched)}` : ""}</span></h2>
        <p className="text-xs text-muted">Margem esperada por unidade = preço − comissão − taxas fixas − custo − imposto, com as taxas reais do SKU. "Igualar" usa o preço que a Amazon estima para ganhar a oferta em destaque; sem essa estimativa, usa o total da oferta em destaque (preço + frete dela), já que meu frete é grátis. Quando a oferta já é sua e a Amazon indica folga, aparece "Subir".</p>
      </div>
      {!hasData ? (
        <p className="text-sm text-muted bg-surface border border-dashed border-line rounded-lg p-4">Sem dados de preço ainda. Rode o job "pricing" no worker (npm run sync -- pricing).</p>
      ) : (
        <div className="bg-surface border border-line rounded-lg overflow-x-auto">
          <table className="data">
            <thead><tr>
              <th></th><th>SKU</th>
              <th className="r">Meu preço<div className="text-xs font-normal text-faint">margem/un.</div></th>
              <th className="r">Oferta em destaque<div className="text-xs font-normal text-faint">total · margem no total</div></th>
              <th className="r" title="Preço estimado pela Amazon para ganhar a oferta em destaque">Preço p/ destaque</th>
              <th className="r" title="'Preço competitivo' informado pela Amazon">Preço competitivo</th>
              <th className="r">Equilíbrio</th><th className="sticky right-0 bg-surface shadow-[-6px_0_8px_-6px_rgba(0,0,0,0.15)]">Ação</th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => {
                const img = imageBySku.get(r.seller_sku);
                const mine = r.my_is_buybox === true;
                const bbLabel = !r.buybox_exists ? "sem oferta em destaque"
                  : mine ? "sua" : `${r.buybox_is_fba ? "FBA" : "vendedor (DBA/FBM)"}${r.buybox_shipping ? ` · frete ${money(r.buybox_shipping, true)}` : " · frete grátis"}`;
                const diff = r.match_price != null && r.my_price != null ? r.match_price - r.my_price : null;
                return (
                  <tr key={r.seller_sku}>
                    <td className="w-12">{img ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={img} alt="" loading="lazy" className="h-9 w-9 rounded object-contain bg-white border border-line" />
                    ) : <div className="h-9 w-9 rounded bg-bg border border-line" />}</td>
                    <td className="font-medium">
                      <LinkAnuncio href={urlAmazon(r.asin)}>{r.seller_sku}</LinkAnuncio>
                      <div className="text-xs text-faint">{r.asin} · {r.offers_count ?? 0} ofertas</div>
                    </td>
                    <td className="r">
                      {money(r.my_price, true)}{r.my_shipping ? <span className="text-xs text-faint"> + frete {money(r.my_shipping, true)}</span> : null}
                      <div className={`text-xs ${tone(r.margin_pct_at_my_price)}`}>{money(r.margin_at_my_price, true)} · {pct(r.margin_pct_at_my_price)}{r.unit_cost == null && <span title="sem custo vinculado"> · s/ custo</span>}</div>
                    </td>
                    <td className={`r ${mine ? "text-pos" : ""}`}>
                      {r.buybox_exists ? <>
                        {money(r.buybox_price, true)}{r.buybox_shipping ? <span className="text-xs"> + {money(r.buybox_shipping, true)} = {money(r.buybox_landed, true)}</span> : null}
                        {diff != null && <span className={`text-xs ${diff < 0 ? "text-neg" : "text-pos"}`}> ({diff < 0 ? "−" : "+"}{money(Math.abs(diff), true)})</span>}
                        <div className="text-xs text-faint">{bbLabel} · <span className={tone(r.margin_pct_at_buybox)}>margem {money(r.margin_at_buybox, true)} · {pct(r.margin_pct_at_buybox)}</span></div>
                      </> : <span className="text-faint">—</span>}
                    </td>
                    <td className={`r ${r.foep_price != null ? tone(r.foep_price > 0 ? (r.margin_at_foep ?? 0) / r.foep_price : null) : "text-muted"}`}>
                      {r.foep_price != null ? <>{money(r.foep_price, true)}<div className="text-xs opacity-80">margem {money(r.margin_at_foep, true)}</div></> : <span className="text-xs text-faint">{r.foep_status === "NO_COMPETING_OFFER" ? "sem concorrente" : "—"}</span>}
                    </td>
                    <td className={`r ${r.competitive_price != null ? tone(r.competitive_price > 0 ? (r.margin_at_competitive ?? 0) / r.competitive_price : null) : "text-muted"}`}>
                      {r.competitive_price != null ? <>{money(r.competitive_price, true)}<div className="text-xs opacity-80">margem {money(r.margin_at_competitive, true)}</div></> : <span className="text-xs text-faint">{r.was_price != null ? `anterior ${money(r.was_price, true)}` : "—"}</span>}
                    </td>
                    <td className="r text-muted" title="preço em que a margem fica zero">{money(r.breakeven_price, true)}</td>
                    <td className="sticky right-0 bg-surface shadow-[-6px_0_8px_-6px_rgba(0,0,0,0.15)]">
                      {mine && r.foep_price != null && r.my_price != null && r.foep_price > r.my_price + 0.5 ? (
                        <form action={setSkuPrice} className="flex items-center gap-1" title="Você já tem a oferta em destaque; a Amazon estima que dá para subir até este preço">
                          <input type="hidden" name="seller_sku" value={r.seller_sku} />
                          <input type="hidden" name="reason" value="subir até o preço p/ destaque" />
                          <input name="price" defaultValue={r.foep_price.toFixed(2).replace(".", ",")} className="w-24 rounded-md border border-line px-2 py-1 text-right text-sm" inputMode="decimal" />
                          <SubmitButton disabled={!workerConfigured} pendingText="Enviando…" doneText="enviado" className="rounded-md px-3 py-1 text-sm border border-pos text-pos">Subir</SubmitButton>
                        </form>
                      ) : mine ? <span className="text-xs text-pos">você tem a oferta em destaque</span> : r.match_price != null ? (
                        <form action={setSkuPrice} className="flex items-center gap-1">
                          <input type="hidden" name="seller_sku" value={r.seller_sku} />
                          <input type="hidden" name="reason" value="igualar oferta em destaque" />
                          <input name="price" defaultValue={r.match_price.toFixed(2).replace(".", ",")} className="w-24 rounded-md border border-line px-2 py-1 text-right text-sm" inputMode="decimal" />
                          <SubmitButton disabled={!workerConfigured} title={workerConfigured ? "Envia o novo preço para a Amazon" : "WORKER_URL não configurado"} pendingText="Enviando…" doneText="enviado"
                            className={`rounded-md px-3 py-1 text-sm ${(r.margin_at_buybox ?? 0) < 0 ? "border border-neg text-neg" : "bg-ink text-bg"}`}>Igualar</SubmitButton>
                        </form>
                      ) : <span className="text-xs text-muted">—</span>}
                      {(() => { const c = changes?.get(r.seller_sku); if (!c) return null;
                        // Esta linha é feedback de uma ação RECENTE ("mandei, e agora?"), não um
                        // registro permanente — o histórico fica em `price_changes`. Ela some assim
                        // que deixa de informar, pelo que vier primeiro:
                        //   a) o job `pricing` releu os preços → o valor está na coluna ao lado;
                        //   b) passaram 10 minutos → a Amazon já aplicou (ou não) e a coluna manda.
                        // Antes ela ficava para sempre: um SHIAFOOT alterado no Seller Central dois
                        // dias antes exibia "aceito, mas a Amazon ainda mostra R$ 144,54" — alarme
                        // falso, porque o preço tinha sido mudado por fora, não ignorado. Aviso que
                        // não some vira ruído, e ruído faz ignorar o aviso que importa.
                        const releu = !!r.fetched_at && new Date(r.fetched_at) > new Date(c.requested_at);
                        const velho = Date.now() - new Date(c.requested_at).getTime() > 10 * 60_000;
                        // Erro continua visível: é acionável e não se resolve sozinho.
                        if (c.status !== "error" && (releu || velho)) return null;
                        const cls = c.status === "error" ? "text-neg" : c.status === "accepted" ? "text-pos" : "text-muted";
                        const label = c.status === "error" ? `erro: ${(c.error ?? "").slice(0, 60)}`
                          : c.status === "accepted" ? "aceito pela Amazon, aguardando aplicar" : "enviado, aguardando";
                        return <div className={`text-xs mt-1 ${cls}`} title={c.error ?? ""}>{money(c.old_price, true)} → {money(c.new_price, true)} · {label} · {ago(c.requested_at)}</div>; })()}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
