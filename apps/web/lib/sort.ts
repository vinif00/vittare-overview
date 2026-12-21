/** Valor estável para `data-sort`. Vazio fica no fim da ordenação. */
export function sortValue(v: string | number | null | undefined): string {
  if (v == null) return "";
  if (typeof v === "number" && !Number.isFinite(v)) return "";
  return String(v);
}
