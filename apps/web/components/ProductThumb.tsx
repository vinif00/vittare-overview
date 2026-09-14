/**
 * Miniatura do produto, para usar em toda tela que menciona um item.
 *
 * Fonte da imagem: `sku_map.image_url` na Amazon (migration 0010 — o relatório de listagens do BR
 * não traz `image-url`, então a imagem MAIN vem da Catalog API no job `listings`) e
 * `ml_items.thumbnail` no Mercado Livre.
 *
 * Existe como componente porque a mesma marcação estava a ponto de ser copiada em dez telas —
 * incluindo o `object-contain` sobre fundo branco, que importa: foto de produto de marketplace vem
 * com proporção variada, e `object-cover` cortaria o produto.
 *
 * Sem imagem, renderiza um quadro vazio do mesmo tamanho em vez de nada — assim a coluna não
 * "pula" de largura entre as linhas que têm e as que não têm foto.
 */
export function ProductThumb({ src, alt = "", size = 36 }: {
  src?: string | null;
  alt?: string;
  /** lado em px; 36 nas tabelas densas, 48 onde há espaço */
  size?: number;
}) {
  const estilo = { height: size, width: size };
  if (!src) {
    return <div style={estilo} className="rounded bg-surface border border-line shrink-0" aria-hidden />;
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={alt}
      loading="lazy"
      style={estilo}
      className="rounded object-contain bg-white border border-line shrink-0"
    />
  );
}
