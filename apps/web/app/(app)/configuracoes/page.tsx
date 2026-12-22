import { getSettings, getSyncRuns, getSkuMap } from "@/lib/queries";
import { createClient } from "@/lib/supabase/server";
import { saveSettings, syncNow, linkSku } from "./actions";
import { ago } from "@/lib/format";
import { suggestProduct } from "@/lib/match";
import { SubmitButton } from "@/components/SubmitButton";
import { ProductThumb } from "@/components/ProductThumb";
import { LinkAnuncio, urlAmazon } from "@/components/LinkAnuncio";
import { SortableTable } from "@/components/SortableTable";
import { sortValue } from "@/lib/sort";

const input = "mt-1 w-full rounded-full border border-line px-4 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-accent/40";

export default async function SettingsPage() {
  const [settings, runs, skus] = await Promise.all([getSettings(), getSyncRuns(30), getSkuMap()]);
  const sb = await createClient();
  const { data: products } = await sb.from("v_products").select("product_id, ean, name").order("name");
  const unlinked = skus.filter((s) => !s.product_id);
  const linked = skus.filter((s) => !!s.product_id);
  const workerConfigured = !!process.env.WORKER_URL && !process.env.WORKER_URL.includes("PLACEHOLDER");

  return (
    <div className="space-y-8">
      <h1 className="text-2xl font-semibold">Configurações</h1>

      <section className="bg-surface border border-line rounded-lg p-4 space-y-3">
        <h2 className="font-medium">Sincronização</h2>
        <p className="text-sm text-muted">O worker atualiza pedidos e taxas a cada 2 h, estoque a cada 6 h, tráfego e listagens uma vez por dia. Você pode forçar agora (limite: 1 vez a cada 15 min).</p>
        {!workerConfigured && <p className="text-xs text-warn bg-warn-soft rounded-md px-3 py-2">WORKER_URL / SYNC_SECRET não configurados no site — o botão abaixo não vai disparar nada.</p>}
        <form action={syncNow} className="flex gap-2 flex-wrap">
          <select name="job" className="rounded-full border border-line px-4 py-2 text-sm">
            <option value="all">Tudo</option><option value="orders">Pedidos</option><option value="finances">Finanças</option>
            <option value="inventory">Estoque</option><option value="traffic">Tráfego</option><option value="listings">Listagens</option><option value="fee_estimates">Taxas estimadas</option>
          </select>
          <SubmitButton pendingText="Disparando…" doneText="disparado" className="rounded-full bg-ink text-bg px-4 py-2 text-sm font-medium">Sincronizar agora</SubmitButton>
        </form>
        <div className="overflow-x-auto">
          <SortableTable>
          <table className="data">
            <thead><tr><th>Job</th><th>Início</th><th>Status</th><th className="r">Linhas</th><th>Erro</th></tr></thead>
            <tbody>
              {runs.length === 0 && <tr><td colSpan={5} className="text-muted">Nenhuma sincronização ainda.</td></tr>}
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
        <h2 className="font-medium mb-3">Regras de cálculo</h2>
        <form action={saveSettings} className="grid grid-cols-2 md:grid-cols-5 gap-3 items-end">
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
        <h2 className="font-medium">Mapa de SKUs sem produto vinculado <span className="text-muted font-normal">({unlinked.length})</span></h2>
        <p className="text-sm text-muted">
          O worker tenta vincular pelo EAN automaticamente. A maioria dos anúncios não tem EAN no catálogo da Amazon, então o produto
          mais parecido pelo título já vem pré-selecionado (<span className="text-pos">verde</span> = sugestão forte,{" "}
          <span className="text-warn">amarelo</span> = confira). Ajuste se precisar e clique em Vincular.
        </p>
        {unlinked.length === 0 ? <p className="text-sm text-pos">Todos os SKUs estão vinculados.</p> : (
          <div className="space-y-2">
            {unlinked.map((s) => {
              const sug = suggestProduct(s.title, products ?? []);
              const tone = !sug ? "" : sug.score >= 0.45 ? "border-pos" : "border-warn";
              return (
                <form key={s.seller_sku} action={linkSku} className="grid grid-cols-1 md:grid-cols-[11rem_1fr_9rem_minmax(0,1fr)_5rem_auto] gap-2 items-center text-sm">
                  <input type="hidden" name="seller_sku" value={s.seller_sku} />
                  <span className="font-medium truncate flex items-center gap-2" title={s.seller_sku}><ProductThumb src={s.image_url} alt={s.title ?? s.seller_sku} size={28} /><LinkAnuncio href={urlAmazon(s.asin)} className="truncate">{s.seller_sku}</LinkAnuncio></span>
                  <span className="text-muted truncate" title={s.title ?? ""}>{s.title ?? "—"}</span>
                  <input name="ean" placeholder="EAN" defaultValue={s.ean ?? ""} className="rounded-md border border-line px-2 py-1" />
                  <select name="product_id" defaultValue={sug?.product_id ?? ""} className={`rounded-md border px-2 py-1 min-w-0 ${tone || "border-line"}`}>
                    <option value="">— produto interno —</option>
                    {(products ?? []).map((p) => <option key={p.product_id} value={p.product_id}>{p.name ?? p.ean}</option>)}
                  </select>
                  <input name="units_per_sku" defaultValue={String(s.units_per_sku ?? 1)} title="Unidades do produto interno por unidade vendida (kit/fardo)" className="rounded-md border border-line px-2 py-1" inputMode="decimal" />
                  <SubmitButton pendingText="Vinculando…" doneText="vinculado" className="rounded-md border border-line px-3 py-1">Vincular</SubmitButton>
                </form>
              );
            })}
          </div>
        )}
      </section>

      <section className="bg-surface border border-line rounded-lg p-4 space-y-3">
        <h2 className="font-medium">SKUs vinculados <span className="text-muted font-normal">({linked.length})</span></h2>
        <p className="text-sm text-muted">
          <strong>Un./SKU</strong> é para kits e fardos: quantas unidades do produto interno compõem 1 unidade vendida.
          Ex.: fardo com 8 pacotes = 8. O custo do SKU vira custo unitário × esse número, e o estoque do kit conta multiplicado.
        </p>
        <div className="overflow-x-auto">
          <SortableTable>
          <table className="data">
            <thead><tr><th className="w-12" data-nosort></th><th>SKU</th><th>Título Amazon</th><th data-nosort>Produto interno</th><th className="r" data-nosort>Un./SKU</th><th data-nosort></th></tr></thead>
            <tbody>
              {linked.map((s) => (
                <tr key={s.seller_sku}>
                  <td className="w-12"><ProductThumb src={s.image_url} alt={s.title ?? s.seller_sku} /></td>
                  <td className="font-medium" data-sort={sortValue(s.seller_sku)}><LinkAnuncio href={urlAmazon(s.asin)}>{s.seller_sku}</LinkAnuncio></td>
                  <td className="max-w-[32ch] truncate" title={s.title ?? ""} data-sort={sortValue(s.title)}>{s.title ?? "—"}</td>
                  <td colSpan={3}>
                    <form action={linkSku} className="flex gap-2 items-center flex-wrap">
                      <input type="hidden" name="seller_sku" value={s.seller_sku} />
                      <input type="hidden" name="ean" value={s.ean ?? ""} />
                      <select name="product_id" defaultValue={s.product_id ?? ""} className="rounded-md border border-line px-2 py-1 max-w-[36ch] min-w-0">
                        <option value="">— desvincular —</option>
                        {(products ?? []).map((p) => <option key={p.product_id} value={p.product_id}>{p.name ?? p.ean}</option>)}
                      </select>
                      <input name="units_per_sku" defaultValue={String(s.units_per_sku ?? 1)} className={`rounded-md border px-2 py-1 w-20 text-right ${Number(s.units_per_sku) !== 1 ? "border-accent" : "border-line"}`} inputMode="decimal" />
                      <SubmitButton pendingText="Salvando…" doneText="salvo" className="rounded-md border border-line px-3 py-1">Salvar</SubmitButton>
                    </form>
                  </td>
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
