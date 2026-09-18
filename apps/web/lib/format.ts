const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const brl2 = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: 2 });
const int = new Intl.NumberFormat("pt-BR");
export const money = (v: number | null | undefined, cents = false) => v == null ? "—" : (cents ? brl2 : brl).format(v);
export const n = (v: number | null | undefined, d = 0) => v == null ? "—" : int.format(Number(v.toFixed(d)));
export const pct = (v: number | null | undefined, d = 1) => v == null ? "—" : `${(v * 100).toFixed(d).replace(".", ",")}%`;
export const day = (iso: string) => { const [y, m, d] = iso.slice(0, 10).split("-"); return `${d}/${m}`; };
export const dayFull = (iso: string) => { const [y, m, d] = iso.slice(0, 10).split("-"); return `${d}/${m}/${y}`; };
export const ago = (iso: string | null | undefined) => {
  if (!iso) return "nunca";
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 1) return "agora"; if (min < 60) return `há ${min} min`;
  const h = Math.round(min / 60); if (h < 48) return `há ${h} h`;
  return `há ${Math.round(h / 24)} dias`;
};
export const dateISO = (d: Date) => d.toISOString().slice(0, 10);
export const daysAgoISO = (days: number) => dateISO(new Date(Date.now() - days * 86_400_000));

/** Normaliza texto removendo acentos, pontuação e colocando em minúsculas para busca flexível */
export const normalizeSearch = (s: string | null | undefined): string =>
  (s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();

