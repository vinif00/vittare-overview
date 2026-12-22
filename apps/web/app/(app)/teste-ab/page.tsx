import { getAbEligible, getAbSkuTags, getAbTests } from "@/lib/queries";
import { acaoTesteAb, aplicarVencedorAb, marcarAnuncioProprio } from "./actions";
import { AbTestForm } from "./AbTestForm";
import { SubmitButton } from "@/components/SubmitButton";
import { Empty } from "@/components/Empty";
import { Kpi } from "@/components/Kpi";
import { ProductThumb } from "@/components/ProductThumb";
import { LinkAnuncio, urlAmazon } from "@/components/LinkAnuncio";
import { SortableTable } from "@/components/SortableTable";
import { money, n, pct, ago, normalizeSearch } from "@/lib/format";
import { sortValue } from "@/lib/sort";

const statusLabel: Record<string, string> = {
  queued: "Na fila",
  running_a: "Rodando preço A",
  running_b: "Rodando preço B",
  paused: "Pausado",
  done: "Encerrado",
  cancelled: "Cancelado",
};

type Query = { q?: string };

function podeCriar(r: { status: string | null; my_price: number | null; teste_aberto: boolean; ciclo_preco: boolean; kelogel_ativo: boolean; stock_total: number | null }) {
  return r.status === "Active" && r.my_price != null && r.my_price > 0 && !r.teste_aberto && !r.ciclo_preco && !r.kelogel_ativo && (r.stock_total == null || r.stock_total > 0);
}

function motivoBloqueio(r: { status: string | null; my_price: number | null; teste_aberto: boolean; ciclo_preco: boolean; kelogel_ativo: boolean; stock_total: number | null }) {
  if (r.teste_aberto) return "teste aberto";
  if (r.ciclo_preco) return "ciclo de preço";
  if (r.kelogel_ativo) return "ciclo Kelogel";
  if (r.status !== "Active") return r.status ?? "inativo";
  if (r.my_price == null) return "sem preço";
  if (r.stock_total != null && r.stock_total <= 0) return "sem estoque";
  return null;
}

export default async function TesteAbPage({ searchParams }: { searchParams?: Promise<Query> }) {
  const query = (await searchParams)?.q?.trim() ?? "";
  const [eligible, tags, tests] = await Promise.all([getAbEligible(), getAbSkuTags(), getAbTests()]);
  const workerConfigured = !!process.env.WORKER_URL && !process.env.WORKER_URL.includes("PLACEHOLDER");
  const criaveis = eligible.filter(podeCriar);
  const abertos = tests.filter((t) => ["queued", "running_a", "running_b", "paused"].includes(t.status));
  const fechados = tests.filter((t) => t.status === "done" || t.status === "cancelled");

  const qNorm = normalizeSearch(query);
  const tagsFiltradas = qNorm
    ? tags.filter((r) =>
        normalizeSearch(r.seller_sku).includes(qNorm)
        || normalizeSearch(r.title).includes(qNorm)
        || normalizeSearch(r.asin).includes(qNorm)
        || normalizeSearch(r.brand).includes(qNorm))
    : [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Teste A/B de preço</h1>
        <p className="text-xs text-muted mt-0.5">
          Só entra SKU com anúncio próprio. O teste parte a duração ao meio: primeira metade no preço A, segunda no preço B.
          No fim o worker devolve o preço original. Pedidos usam o horário da venda; sessões usam o dia, porque o tráfego da Amazon é diário.
        </p>
      </div>

      {!workerConfigured && (
        <p className="text-xs text-warn bg-warn-soft rounded-md px-3 py-2">WORKER_URL / SYNC_SECRET não configurados — o teste fica na fila e o preço não muda.</p>
      )}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Kpi label="Anúncios próprios" value={String(eligible.length)} hint={`${criaveis.length} prontos para teste`} />
        <Kpi label="Testes abertos" value={String(abertos.length)} />
        <Kpi label="Encerrados" value={String(fechados.length)} />
        <Kpi label="Tags manuais" value={String(tags.filter((t) => t.own_listing_source === "manual").length)} hint="sobrescrevem a leitura da Amazon" />
      </div>

      <section className="bg-surface border border-line rounded-lg p-4 space-y-3">
        <h2 className="font-medium">Criar teste</h2>
        {criaveis.length === 0 ? (
          <Empty title="Nenhum produto elegível agora">
            Precisa de anúncio próprio, status ativo, preço, estoque e nenhum outro ciclo no mesmo SKU.
          </Empty>
        ) : (
          <AbTestForm
            workerConfigured={workerConfigured}
            skus={criaveis.map((s) => ({ seller_sku: s.seller_sku, title: s.title, my_price: s.my_price }))}
          />
        )}
      </section>

      <section className="space-y-3">
        <h2 className="font-medium">Em andamento</h2>
        {abertos.length === 0 ? (
          <Empty title="Nenhum teste aberto">Crie um teste acima. O worker aplica o preço A em até um minuto.</Empty>
        ) : (
          <div className="space-y-3">
            {abertos.map((t) => (
              <article key={t.id} className="bg-surface border border-line rounded-lg p-4 space-y-3">
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div className="flex items-center gap-3 min-w-0">
                    <ProductThumb src={t.image_url} alt={t.title ?? t.seller_sku} />
                    <div className="min-w-0">
                      <div className="font-medium truncate"><LinkAnuncio href={urlAmazon(t.asin)}>{t.seller_sku}</LinkAnuncio></div>
                      <div className="text-xs text-muted truncate">{t.title}</div>
                    </div>
                  </div>
                  <div className="text-sm">
                    <span className="font-medium">{statusLabel[t.status] ?? t.status}</span>
                    {t.requested_action && <span className="text-xs text-muted"> · pedido: {t.requested_action}</span>}
                  </div>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-5 gap-2 text-sm">
                  <div><div className="text-xs text-muted">Duração</div>{t.duration_days} dias</div>
                  <div><div className="text-xs text-muted">Preço A</div>{money(t.price_a, true)}</div>
                  <div><div className="text-xs text-muted">Preço B</div>{money(t.price_b, true)}</div>
                  <div><div className="text-xs text-muted">Original</div>{money(t.original_price, true)}</div>
                  <div><div className="text-xs text-muted">Começou</div>{t.phase_a_started_at ? ago(t.phase_a_started_at) : "ainda não"}</div>
                </div>
                {t.paused_reason && <p className="text-xs text-warn">{t.paused_reason}</p>}
                {t.note && <p className="text-xs text-muted">{t.note}</p>}
                <ResultadoLinha t={t} />
                <div className="flex gap-2 flex-wrap">
                  {t.status !== "paused" && (
                    <form action={acaoTesteAb}>
                      <input type="hidden" name="id" value={t.id} />
                      <input type="hidden" name="action" value="pause" />
                      <SubmitButton pendingText="Pausando…" className="rounded-md border border-line px-3 py-1.5 text-xs">Pausar</SubmitButton>
                    </form>
                  )}
                  {t.status === "paused" && (
                    <form action={acaoTesteAb}>
                      <input type="hidden" name="id" value={t.id} />
                      <input type="hidden" name="action" value="resume" />
                      <SubmitButton pendingText="Retomando…" className="rounded-md bg-ink text-bg px-3 py-1.5 text-xs">Retomar</SubmitButton>
                    </form>
                  )}
                  <form action={acaoTesteAb}>
                    <input type="hidden" name="id" value={t.id} />
                    <input type="hidden" name="action" value="cancel" />
                    <SubmitButton pendingText="Cancelando…" className="rounded-md border border-neg text-neg px-3 py-1.5 text-xs">Cancelar e voltar o preço</SubmitButton>
                  </form>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="font-medium">Resultados</h2>
        {fechados.length === 0 ? (
          <Empty title="Nenhum teste encerrado ainda">Quando a duração acabar, A e B aparecem lado a lado.</Empty>
        ) : (
          <div className="space-y-3">
            {fechados.map((t) => (
              <article key={t.id} className="bg-surface border border-line rounded-lg p-4 space-y-3">
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div>
                    <div className="font-medium"><LinkAnuncio href={urlAmazon(t.asin)}>{t.seller_sku}</LinkAnuncio></div>
                    <div className="text-xs text-muted">{t.title} · {statusLabel[t.status]} · {t.duration_days} dias</div>
                  </div>
                  {t.winner && <div className="text-xs text-muted">Aplicado: {t.winner === "original" ? "preço original" : `preço ${t.winner.toUpperCase()}`} {money(t.applied_price, true)}</div>}
                </div>
                <ResultadoLinha t={t} />
                <div className="flex gap-2 flex-wrap">
                  <form action={aplicarVencedorAb}>
                    <input type="hidden" name="id" value={t.id} />
                    <input type="hidden" name="winner" value="a" />
                    <SubmitButton disabled={!workerConfigured} className="rounded-md border border-line px-3 py-1.5 text-xs">Ficar com A · {money(t.price_a, true)}</SubmitButton>
                  </form>
                  <form action={aplicarVencedorAb}>
                    <input type="hidden" name="id" value={t.id} />
                    <input type="hidden" name="winner" value="b" />
                    <SubmitButton disabled={!workerConfigured} className="rounded-md border border-line px-3 py-1.5 text-xs">Ficar com B · {money(t.price_b, true)}</SubmitButton>
                  </form>
                  <form action={aplicarVencedorAb}>
                    <input type="hidden" name="id" value={t.id} />
                    <input type="hidden" name="winner" value="original" />
                    <SubmitButton disabled={!workerConfigured} className="rounded-md border border-line px-3 py-1.5 text-xs">Voltar original · {money(t.original_price, true)}</SubmitButton>
                  </form>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="bg-surface border border-line rounded-lg overflow-x-auto">
        <div className="px-4 py-3 border-b border-line">
          <h2 className="font-medium">Produtos com anúncio próprio</h2>
          <p className="text-xs text-muted">A tag vem da Amazon: o listing traz título e bullets. Catálogo de outro vendedor fica de fora.</p>
        </div>
        {eligible.length === 0 ? (
          <div className="p-4"><Empty title="Nenhum SKU marcado como anúncio próprio">Busque o SKU abaixo se a leitura automática errou.</Empty></div>
        ) : (
          <SortableTable>
            <table className="data">
              <thead>
                <tr>
                  <th className="w-12" data-nosort></th>
                  <th>SKU / Produto</th>
                  <th>Status</th>
                  <th className="r">Preço</th>
                  <th className="r">Vendas 30d</th>
                  <th className="r">Sessões 30d</th>
                  <th className="r">Estoque</th>
                  <th>Teste</th>
                </tr>
              </thead>
              <tbody>
                {eligible.map((r) => {
                  const bloqueio = motivoBloqueio(r);
                  return (
                    <tr key={r.seller_sku}>
                      <td data-nosort><ProductThumb src={r.image_url} alt={r.title ?? r.seller_sku} /></td>
                      <td data-sort={r.seller_sku}>
                        <div className="font-medium"><LinkAnuncio href={urlAmazon(r.asin)}>{r.seller_sku}</LinkAnuncio></div>
                        <div className="text-xs text-muted truncate max-w-xs">{r.title}</div>
                      </td>
                      <td data-sort={r.status ?? ""}>{r.status ?? "—"}</td>
                      <td className="r" data-sort={sortValue(r.my_price)}>{money(r.my_price, true)}</td>
                      <td className="r" data-sort={sortValue(r.units30)}>{n(r.units30)} un. · {money(r.revenue30)}</td>
                      <td className="r" data-sort={sortValue(r.sessions)}>{n(r.sessions)} · {pct(r.conversion)}</td>
                      <td className="r" data-sort={sortValue(r.stock_total)}>{n(r.stock_total)}</td>
                      <td data-sort={bloqueio ?? "elegível"}>{bloqueio ? <span className="text-xs text-muted">{bloqueio}</span> : <span className="text-xs text-pos">elegível</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </SortableTable>
        )}
      </section>

      <section className="space-y-3">
        <div className="flex items-end justify-between gap-3 flex-wrap">
          <div>
            <h2 className="font-medium">Corrigir tag</h2>
            <p className="text-xs text-muted">Busque um SKU se a leitura da Amazon errou. A lista só aparece na busca.</p>
          </div>
          <form action="/teste-ab" method="get" className="flex items-center gap-2 flex-wrap">
            <input
              type="search"
              name="q"
              defaultValue={query}
              placeholder="SKU, título, ASIN ou marca…"
              className="min-w-[18rem] rounded-full border border-line bg-surface px-4 py-1.5 text-sm text-ink placeholder:text-muted/60 focus:outline-none focus:ring-2 focus:ring-accent/40 focus:border-accent"
            />
            <button type="submit" className="rounded-full bg-ink text-bg px-4 py-1.5 text-sm cursor-pointer">
              Buscar
            </button>
            {query && (
              <a href="/teste-ab" className="text-xs text-muted hover:text-ink">Limpar</a>
            )}
          </form>
        </div>
        {qNorm && (
          <div className="bg-surface border border-line rounded-lg overflow-x-auto">
            {tagsFiltradas.length === 0 ? (
              <div className="p-4">
                <Empty title="Nenhum SKU encontrado">Tente outro SKU, título, ASIN ou marca.</Empty>
              </div>
            ) : (
              <SortableTable>
                <table className="data">
                  <thead>
                    <tr>
                      <th className="w-12" data-nosort></th>
                      <th>SKU / Produto</th>
                      <th>Marca</th>
                      <th>Status</th>
                      <th>Tag</th>
                      <th>Origem</th>
                      <th data-nosort>Ação</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tagsFiltradas.map((r) => (
                      <tr key={r.seller_sku}>
                        <td data-nosort><ProductThumb src={r.image_url} alt={r.title ?? r.seller_sku} /></td>
                        <td data-sort={r.seller_sku}>
                          <div className="font-medium"><LinkAnuncio href={urlAmazon(r.asin)}>{r.seller_sku}</LinkAnuncio></div>
                          <div className="text-xs text-muted truncate max-w-xs">{r.title}</div>
                        </td>
                        <td data-sort={r.brand ?? ""}>{r.brand ?? "—"}</td>
                        <td data-sort={r.status ?? ""}>{r.status ?? "—"}</td>
                        <td data-sort={r.own_listing ? "próprio" : "catálogo"}>
                          {r.own_listing ? <span className="text-xs text-pos">anúncio próprio</span> : <span className="text-xs text-muted">catálogo</span>}
                        </td>
                        <td data-sort={r.own_listing_source}>
                          {r.own_listing_source === "manual" ? "manual" : "automático"}
                          {r.own_listing_checked_at && <div className="text-xs text-faint">{ago(r.own_listing_checked_at)}</div>}
                        </td>
                        <td data-nosort>
                          <div className="flex gap-1 flex-wrap">
                            <form action={marcarAnuncioProprio}>
                              <input type="hidden" name="seller_sku" value={r.seller_sku} />
                              <input type="hidden" name="modo" value="proprio" />
                              <SubmitButton pendingText="…" className="rounded-md border border-line px-2 py-1 text-xs">Próprio</SubmitButton>
                            </form>
                            <form action={marcarAnuncioProprio}>
                              <input type="hidden" name="seller_sku" value={r.seller_sku} />
                              <input type="hidden" name="modo" value="catalogo" />
                              <SubmitButton pendingText="…" className="rounded-md border border-line px-2 py-1 text-xs">Catálogo</SubmitButton>
                            </form>
                            {r.own_listing_source === "manual" && (
                              <form action={marcarAnuncioProprio}>
                                <input type="hidden" name="seller_sku" value={r.seller_sku} />
                                <input type="hidden" name="modo" value="auto" />
                                <SubmitButton pendingText="…" className="rounded-md border border-line px-2 py-1 text-xs">Automático</SubmitButton>
                              </form>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </SortableTable>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

function ResultadoLinha({ t }: { t: Awaited<ReturnType<typeof getAbTests>>[number] }) {
  return (
    <div className="grid md:grid-cols-2 gap-3 text-sm">
      <div className="rounded-md border border-line p-3">
        <div className="text-xs text-muted mb-1">Preço A · {money(t.price_a, true)}</div>
        <div>{n(t.a_unidades)} un. · {money(t.a_receita)} · margem {money(t.a_margem)}</div>
        <div className="text-xs text-muted">{n(t.a_sessoes)} sessões · conv. {pct(t.a_conversao)}</div>
      </div>
      <div className="rounded-md border border-line p-3">
        <div className="text-xs text-muted mb-1">Preço B · {money(t.price_b, true)}</div>
        <div>{n(t.b_unidades)} un. · {money(t.b_receita)} · margem {money(t.b_margem)}</div>
        <div className="text-xs text-muted">{n(t.b_sessoes)} sessões · conv. {pct(t.b_conversao)}</div>
      </div>
    </div>
  );
}
