/**
 * Sugestão de vínculo SKU (Amazon) → produto interno (NF-e) por semelhança de título.
 * Heurística simples e determinística: tokens normalizados (sem acento, sem stopwords),
 * pontuação = Jaccard ponderado + bônus por números/medidas iguais (ex.: "3L", "20cm", "GG").
 * Só sugere; a confirmação é do usuário.
 */
const STOP = new Set([
  "de", "da", "do", "das", "dos", "e", "com", "para", "em", "a", "o", "os", "as", "um", "uma", "por", "ou", "sem",
  "kit", "un", "unidade", "unidades", "pct", "pcte", "fd", "cx", "und", "c", "p", "n", "the", "of", "-", "x",
]);

export function normalizeTokens(s: string | null | undefined): string[] {
  if (!s) return [];
  return s
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9,.\s]/g, " ")
    .replace(/(\d),(\d)/g, "$1.$2")
    .split(/\s+/)
    .map((t) => t.replace(/^[.,]+|[.,]+$/g, ""))
    .filter((t) => t.length > 1 && !STOP.has(t));
}

function score(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const A = new Set(a), B = new Set(b);
  let inter = 0, numHits = 0;
  for (const t of A) if (B.has(t)) { inter++; if (/\d/.test(t)) numHits++; }
  const jacc = inter / (A.size + B.size - inter);
  // tokens com número (medidas, tamanhos, modelos) pesam mais
  return jacc + 0.1 * numHits;
}

export interface Suggestion { product_id: string; name: string; score: number }

export function suggestProduct(
  skuTitle: string | null | undefined,
  products: { product_id: string; name: string | null }[],
  minScore = 0.2,
): Suggestion | null {
  const a = normalizeTokens(skuTitle);
  let best: Suggestion | null = null;
  for (const p of products) {
    const sc = score(a, normalizeTokens(p.name));
    if (sc >= minScore && (!best || sc > best.score)) best = { product_id: p.product_id, name: p.name ?? "", score: sc };
  }
  return best;
}
