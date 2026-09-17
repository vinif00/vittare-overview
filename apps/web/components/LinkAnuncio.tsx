/**
 * Transforma o SKU (ou qualquer rótulo) em link para o anúncio na Amazon.
 *
 * Existe como componente porque a mesma decisão — "dá para linkar?" — estava a ponto de ser
 * repetida em cinco telas, e a resposta não é óbvia: o ASIN vem de `sku_map.asin`, que é nulo em
 * SKU ainda não sincronizado, e nem toda view carrega a coluna (`v_stock_coverage` não traz, então
 * a tela do estoque cruza com o `sku_map` que já buscava para a foto).
 *
 * **Sem ASIN, renderiza o texto puro** — nunca um `<a href="">` morto. É o mesmo princípio do
 * `ProductThumb`: linha sem dado não pode parecer quebrada.
 *
 * Abre em aba nova com `rel="noreferrer"`: serve para conferir o anúncio sem perder a tabela em
 * que se estava, e a tabela costuma ter filtro e ordem que se perderiam na volta.
 *
 * O Mercado Livre usa `ml_items.permalink` (ou fallback pelo `item_id`),
 * resolvido via `urlMl(permalink, item_id)`.
 */

/** A URL canônica do produto na Amazon BR. Serve para qualquer ASIN, inclusive de variação. */
export function urlAmazon(asin?: string | null): string | null {
  const a = asin?.trim();
  return a ? `https://www.amazon.com.br/dp/${encodeURIComponent(a)}` : null;
}

/** A URL do anúncio no Mercado Livre (permalink real, ou fallback pelo item_id). */
export function urlMl(permalink?: string | null, itemId?: string | null): string | null {
  const p = permalink?.trim();
  if (p) return p;
  const id = itemId?.trim();
  return id ? `https://produto.mercadolivre.com.br/${encodeURIComponent(id)}` : null;
}

export function LinkAnuncio({ href, children, className, title }: {
  /** já resolvida por `urlAmazon` ou `urlMl`; `null` renderiza o texto sem link */
  href: string | null;
  children: React.ReactNode;
  className?: string;
  title?: string;
}) {
  if (!href) return <>{children}</>;
  const defaultTitle = href.includes("mercadolivre.com")
    ? "Abrir o anúncio no Mercado Livre em nova aba"
    : "Abrir o anúncio na Amazon em nova aba";
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      title={title ?? defaultTitle}
      className={`hover:underline decoration-dotted underline-offset-2 ${className ?? ""}`}
    >
      {children}
    </a>
  );
}
