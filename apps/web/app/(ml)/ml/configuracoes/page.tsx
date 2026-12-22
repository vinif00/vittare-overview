import { getMlSettings, getMlItems, getMlSyncRuns, getProductsForLink, getMlBillingSummary } from "@/lib/ml/queries";
import { saveMlSettings, linkMlItem, syncMlNow } from "./actions";
import { ago, money, n } from "@/lib/format";
import { suggestProduct } from "@/lib/match";
import { SubmitButton } from "@/components/SubmitButton";
import { ProductThumb } from "@/components/ProductThumb";
import { LinkAnuncio, urlMl } from "@/components/LinkAnuncio";
import { SortableTable } from "@/components/SortableTable";
import { sortValue } from "@/lib/sort";

const input = "mt-1 w-full rounded-full border border-line px-4 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-accent/40";

export default async function MlSettingsPage() {
  const [settings, items, runs, products, billing] = await Promise.all([
    getMlSettings(), getMlItems(), getMlSyncRuns(20), getProductsForLink(), getMlBillingSummary(90),
  ]);
  const ativos = items.filter((i) => i.status !== "closed");
  const unlinked = ativos.filter((i) => !i.product_id);
  const linked = ativos.filter((i) => !!i.product_id);
  const workerConfigured = !!process.env.WORKER_URL && !process.env.WORKER_URL.includes("PLACEHOLDER");

  return (
    <div className="space-y-8">
      <h1 className="text-2xl font-semibold">Configurações · Mercado Livre</h1>

      <section className="bg-surface border border-line rounded-lg p-4 space-y-3">
        <h2 className="font-medium">Sincronização</h2>
        <p className="text-sm text-muted">
          Pedidos de hora em hora, estoque Full a cada 6 h, anúncios 05:10, visitas 06:40 e faturamento 09:00.
          Estes jobs são independentes dos da Amazon.
        </p>
        {!workerConfigured && <p className="text-xs text-warn bg-warn-soft rounded-md px-3 py-2">WORKER_URL / SYNC_SECRET não configurados — o botão não dispara nada.</p>}
        <form action={syncMlNow} className="flex gap-2 flex-wrap">
          <select name="job" className="rounded-full border border-line px-4 py-2 text-sm">
            <option value="ml_orders">Pedidos</option>
            <option value="ml_items">Anúncios</option>
            <option value="ml_stock">Estoque Full</option>
            <option value="ml_visits">Visitas</option>
            <option value="ml_ads">Publicidade</option>
            <option value="ml_billing">Faturamento</option>
          </select>
          <SubmitButton pendingText="Disparando…" doneText="disparado" className="rounded-full bg-ink text-bg px-4 py-2 text-sm font-medium">Sincronizar agora</SubmitButton>
        </form>
        <div className="overflow-x-auto">
          <SortableTable>
          <table className="data">
            <thead><tr><th>Job</th><th>Início</th><th>Status</th><th className="r">Linhas</th><th>Erro</th></tr></thead>
            <tbody>
              {runs.length === 0 && <tr><td colSpan={5} className="text-muted">Nenhuma sincronização do ML ainda.</td></tr>}
              {runs.map((r) => (
                <tr key={r.id}>
                  <td data-sort={sortValue(r.job)}>{r.job}</td>
                  <td data-sort={sortValue(r.started_at)}>{ago(r.started_at)}</td>
                  <td className={r.status === "ok" ? "text-pos" : r.status === "error" ? "text-neg" : "text-muted"} data-sort={sortValue(r.status)}>{r.status}</td>
                  <td className="r" data-sort={sortValue(r.rows_written)}>{r.rows_written}</td>
                  <td className="max-w-[40ch] truncate text-xs text-neg" title={r.error ?? ""} data-sort={sortValue(r.error)}>{r.error?.split("\n")[0] ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </SortableTable>
        </div>
      </section>

      <section className="bg-surface border border-line rounded-lg p-4">
        <h2 className="font-medium mb-1">Regras de cálculo do canal</h2>
        <p className="text-sm text-muted mb-3">
          Independentes das da Amazon. O custo unitário vem das mesmas notas fiscais (<code>itens_nfe</code>),
          porque o estoque é o mesmo; o resto (imposto, cobertura, alerta) é só deste canal.
        </p>
        <form action={saveMlSettings} className="grid grid-cols-2 md:grid-cols-5 gap-3 items-end">
          <label className="text-sm"><span className="text-muted">Custo unitário</span>
            <select name="cost_method" defaultValue={settings?.cost_method ?? "stock"} className={input}>
              <option value="stock">Últimas N compradas (N = estoque)</option>
              <option value="avg">Média de todas as compras</option>
              <option value="last">Último lote</option>
            </select></label>
          <label className="text-sm"><span className="text-muted">Imposto sobre receita (%)</span>
            <input name="tax_pct" defaultValue={((settings?.tax_pct ?? 0) * 100).toString()} className={input} inputMode="decimal" /></label>
          <label className="text-sm"><span className="text-muted">Lead time (dias)</span>
            <input name="lead_time_days" type="number" defaultValue={settings?.lead_time_days ?? 30} className={input} /></label>
          <label className="text-sm"><span className="text-muted">Cobertura alvo (dias)</span>
            <input name="coverage_target_days" type="number" defaultValue={settings?.coverage_target_days ?? 45} className={input} /></label>
          <label className="text-sm"><span className="text-muted">Alerta de estoque (dias)</span>
            <input name="stock_alert_days" type="number" defaultValue={settings?.stock_alert_days ?? 14} className={input} /></label>
          <SubmitButton pendingText="Salvando…" doneText="salvo" className="rounded-full bg-ink text-bg px-4 py-2 text-sm font-medium col-span-2 md:col-span-1 justify-center">Salvar</SubmitButton>
        </form>
      </section>

      <section className="bg-surface border border-line rounded-lg p-4 space-y-3">
        <h2 className="font-medium">Anúncios sem produto vinculado <span className="text-muted font-normal">({unlinked.length})</span></h2>
        <p className="text-sm text-muted">
          O vínculo automático usa o GTIN do anúncio. Sem GTIN, o produto mais parecido pelo título vem pré-selecionado
          (<span className="text-pos">verde</span> = sugestão forte, <span className="text-warn">amarelo</span> = confira).
          Sem vínculo, a margem do anúncio sai sem custo de aquisição.
        </p>
        {unlinked.length === 0 ? <p className="text-sm text-pos">Todos os anúncios ativos estão vinculados.</p> : (
          <div className="space-y-2">
            {unlinked.map((i) => {
              const sug = suggestProduct(i.title, products);
              const tone = !sug ? "" : sug.score >= 0.45 ? "border-pos" : "border-warn";
              return (
                <form key={`${i.item_id}-${i.variation_id}`} action={linkMlItem}
                      className="grid grid-cols-1 md:grid-cols-[10rem_1fr_minmax(0,1fr)_5rem_auto] gap-2 items-center text-sm">
                  <input type="hidden" name="item_id" value={i.item_id} />
                  <input type="hidden" name="variation_id" value={i.variation_id} />
                  <span className="font-medium truncate flex items-center gap-2" title={i.seller_sku ?? i.item_id}><ProductThumb src={i.thumbnail} alt={i.title ?? i.item_id} size={28} /><LinkAnuncio href={urlMl(i.permalink, i.item_id)} className="truncate">{i.seller_sku ?? i.item_id}</LinkAnuncio></span>
                  <span className="text-muted truncate" title={i.title ?? ""}>{i.title ?? "—"}</span>
                  <select name="product_id" defaultValue={sug?.product_id ?? ""} className={`rounded-md border px-2 py-1 min-w-0 ${tone || "border-line"}`}>
                    <option value="">— produto interno —</option>
                    {products.map((p) => <option key={p.product_id} value={p.product_id}>{p.name ?? p.ean}</option>)}
                  </select>
                  <input name="units_per_sku" defaultValue={String(i.units_per_sku ?? 1)} inputMode="decimal"
                         title="Unidades do produto interno por unidade vendida (kit/fardo)" className="rounded-md border border-line px-2 py-1" />
                  <SubmitButton pendingText="Vinculando…" doneText="vinculado" className="rounded-md border border-line px-3 py-1">Vincular</SubmitButton>
                </form>
              );
            })}
          </div>
        )}
      </section>

      <section className="bg-surface border border-line rounded-lg p-4 space-y-3">
        <h2 className="font-medium">Anúncios vinculados <span className="text-muted font-normal">({linked.length})</span></h2>
        <div className="overflow-x-auto">
          <SortableTable>
          <table className="data">
            <thead><tr><th>SKU</th><th>Anúncio</th><th data-nosort>Produto interno</th><th className="r" data-nosort>Un./SKU</th><th data-nosort></th></tr></thead>
            <tbody>
              {linked.map((i) => (
                <tr key={`${i.item_id}-${i.variation_id}`}>
                  <td className="font-medium" data-sort={sortValue(i.seller_sku)}><LinkAnuncio href={urlMl(i.permalink, i.item_id)}>{i.seller_sku ?? "—"}</LinkAnuncio></td>
                  <td className="max-w-[28ch] truncate" title={i.title ?? ""} data-sort={sortValue(i.title)}>{i.title ?? "—"}</td>
                  <td colSpan={3}>
                    <form action={linkMlItem} className="flex gap-2 items-center flex-wrap">
                      <input type="hidden" name="item_id" value={i.item_id} />
                      <input type="hidden" name="variation_id" value={i.variation_id} />
                      <select name="product_id" defaultValue={i.product_id ?? ""} className="rounded-md border border-line px-2 py-1 text-sm max-w-[24rem]">
                        <option value="">— remover vínculo —</option>
                        {products.map((p) => <option key={p.product_id} value={p.product_id}>{p.name ?? p.ean}</option>)}
                      </select>
                      <input name="units_per_sku" defaultValue={String(i.units_per_sku ?? 1)} inputMode="decimal" className="rounded-md border border-line px-2 py-1 w-16 text-sm" />
                      <SubmitButton pendingText="Salvando…" doneText="salvo" className="rounded-md border border-line px-3 py-1 text-sm">Salvar</SubmitButton>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </SortableTable>
        </div>
      </section>

      <section className="bg-surface border border-line rounded-lg p-4 space-y-3">
        <h2 className="font-medium">Faturamento por tipo de cobrança <span className="text-muted font-normal">(90 dias)</span></h2>
        <p className="text-sm text-muted">
          O que o ML de fato cobrou, direto das faturas. Valor negativo é custo; positivo é estorno.
          Serve para conferir se algum tipo novo apareceu e ainda não está classificado na margem.
        </p>
        <div className="overflow-x-auto">
          <SortableTable>
          <table className="data">
            <thead><tr><th>Tipo</th><th>Descrição</th><th className="r">Linhas</th><th className="r">Total</th></tr></thead>
            <tbody>
              {billing.length === 0 && <tr><td colSpan={4} className="text-muted">Nada sincronizado ainda.</td></tr>}
              {billing.map((b) => (
                <tr key={b.charge_type ?? "-"}>
                  <td className="font-medium" data-sort={sortValue(b.charge_type)}>{b.charge_type}</td>
                  <td className="text-muted max-w-[40ch] truncate" title={b.detail ?? ""} data-sort={sortValue(b.detail)}>{b.detail ?? "—"}</td>
                  <td className="r" data-sort={sortValue(b.lines)}>{n(b.lines)}</td>
                  <td className={`r ${b.total < 0 ? "" : "text-pos"}`} data-sort={sortValue(b.total)}>{money(b.total, true)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </SortableTable>
        </div>
      </section>
    </div>
  );
}
