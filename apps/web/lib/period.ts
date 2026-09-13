/**
 * Período e agrupamento da Visão geral.
 *
 * Existe desde 13/09/2026, quando o backfill trouxe um ano de histórico (17/09/2025 em diante) e
 * o recorte fixo de 30 dias passou a esconder quase tudo.
 *
 * Sobre a convenção "regras de negócio em SQL": aqui não há recálculo de margem — a margem de cada
 * dia já vem pronta de `v_daily_pnl`, que é a fonte da verdade. Isto é agregação de EXIBIÇÃO,
 * somando dias já calculados, no mesmo espírito do `getAdsDaily`. A única coisa que não se soma é
 * razão: `net_margin_pct` e `tacos` são recalculados sobre os totais do balde, nunca pela média dos
 * dias — a média de percentuais daria peso igual a um dia de R$ 50 e a um de R$ 5.000.
 *
 * Fuso: `v_daily_pnl` já entrega `date` como data local (a view converte para `settings.timezone`).
 * Por isso toda a aritmética aqui é feita em UTC sobre a string `YYYY-MM-DD` — construir um `Date`
 * local a partir dela deslocaria o dia em fuso negativo, que é o nosso caso (America/Sao_Paulo).
 */
import type { DailyPnl } from "@amz/db";

export type Grouping = "dia" | "semana" | "mes";
export const GROUPINGS: Grouping[] = ["dia", "semana", "mes"];
export const PRESETS = [7, 14, 30, 90, 180, 365] as const;

const DIA = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const ms = (d: string) => Date.parse(`${d.slice(0, 10)}T00:00:00Z`);
const ehData = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

export interface Periodo {
  from: string;
  to: string;
  g: Grouping;
  /** Preset em dias quando o período veio de um atalho; null quando as datas foram digitadas. */
  preset: number | null;
}

/**
 * Lê o período da query string. Aceita três formas, nesta ordem:
 *   ?from=&to=   intervalo digitado (o "personalizado")
 *   ?days=       atalho — continua funcionando, era o formato antigo da tela
 *   nada         padrão de 30 dias
 * Datas inválidas ou invertidas caem no padrão em vez de quebrar a página.
 */
export function parsePeriodo(sp: { from?: string; to?: string; days?: string; g?: string }): Periodo {
  const g: Grouping = GROUPINGS.includes(sp.g as Grouping) ? (sp.g as Grouping) : "dia";
  const hoje = iso(Date.now());

  if (ehData(sp.from) && ehData(sp.to) && ms(sp.from) <= ms(sp.to)) {
    return { from: sp.from, to: sp.to, g, preset: null };
  }
  const dias = Number(sp.days);
  const preset = Number.isFinite(dias) && dias > 0 ? Math.floor(dias) : 30;
  return { from: iso(Date.now() - (preset - 1) * DIA), to: hoje, g, preset };
}

/** Primeiro dia do balde a que a data pertence. Semana começa na segunda (padrão ISO e brasileiro). */
export function inicioDoBalde(data: string, g: Grouping): string {
  if (g === "mes") return `${data.slice(0, 7)}-01`;
  if (g === "dia") return data.slice(0, 10);
  const t = ms(data);
  const dow = new Date(t).getUTCDay();        // 0 = domingo
  const recuo = (dow + 6) % 7;                // segunda = 0
  return iso(t - recuo * DIA);
}

/** Rótulo curto para eixo e tabela. */
export function rotuloDoBalde(inicio: string, g: Grouping): string {
  const [y, m, d] = inicio.split("-");
  if (g === "mes") return `${m}/${y.slice(2)}`;
  if (g === "semana") return `${d}/${m}`;
  return `${d}/${m}`;
}

export type Balde<T> = T & {
  /** Primeiro dia do balde (YYYY-MM-DD) — serve de chave e de ordenação. */
  date: string;
  rotulo: string;
  /** Quantos dias com movimento o balde reúne; vira o hint da tabela. */
  dias: number;
};

/**
 * Soma os dias em baldes, genérico para os dois canais (o P&L da Amazon e o do ML têm colunas
 * diferentes). A regra é a mesma para todo campo, decidida pelo tipo:
 *   número  → soma
 *   boolean → OU (se qualquer dia do balde tem ressalva, o balde carrega a ressalva; esconder
 *             isso seria pior que mostrar demais)
 *   resto   → ignorado (date e tenant_id não fazem sentido agregados)
 *
 * Razões — `net_margin_pct`, `tacos` — também caem na soma, e por isso ficam ERRADAS aqui: quem
 * corrige é o `finalizar`, que roda depois com o balde já somado. Somar percentuais daria o mesmo
 * peso a um dia de R$ 50 e a um de R$ 5.000.
 */
export function agruparPor<T extends { date: string }>(
  rows: T[],
  g: Grouping,
  finalizar?: (b: Balde<T>) => void,
): Balde<T>[] {
  const baldes = new Map<string, Balde<T>>();
  for (const r of rows) {
    const chave = inicioDoBalde(r.date, g);
    let b = baldes.get(chave);
    if (!b) {
      b = { ...r, date: chave, rotulo: rotuloDoBalde(chave, g), dias: 0 } as Balde<T>;
      // Zera os numéricos do molde: o primeiro dia entra na soma logo abaixo, como os outros.
      for (const [k, v] of Object.entries(r)) {
        if (typeof v === "number") (b as Record<string, unknown>)[k] = 0;
        else if (typeof v === "boolean") (b as Record<string, unknown>)[k] = false;
      }
      baldes.set(chave, b);
    }
    b.dias += 1;
    const alvo = b as unknown as Record<string, unknown>;
    for (const [k, v] of Object.entries(r)) {
      if (typeof v === "number") alvo[k] = (alvo[k] as number) + v;
      else if (typeof v === "boolean" && v) alvo[k] = true;
    }
  }
  const saida = [...baldes.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
  if (finalizar) for (const b of saida) finalizar(b);
  return saida;
}

export type BaldePnl = Balde<Omit<DailyPnl, "tenant_id">>;

/** Agrupamento do P&L da Amazon, com as razões recalculadas sobre o total do balde. */
export function agrupar(rows: DailyPnl[], g: Grouping): BaldePnl[] {
  return agruparPor(rows as unknown as Omit<DailyPnl, "tenant_id">[], g, (b) => {
    b.net_margin_pct = b.net_revenue ? b.net_margin / b.net_revenue : null;
    b.tacos = b.net_revenue ? b.ads_spend / b.net_revenue : null;
  });
}

/** Constrói a query string preservando o que já está selecionado. */
export function href(p: Periodo, patch: Partial<{ days: number; from: string; to: string; g: Grouping }>): string {
  const q = new URLSearchParams();
  const g = patch.g ?? p.g;
  if (g !== "dia") q.set("g", g);
  if ("days" in patch && patch.days != null) {
    q.set("days", String(patch.days));
  } else if (patch.from || patch.to || p.preset == null) {
    q.set("from", patch.from ?? p.from);
    q.set("to", patch.to ?? p.to);
  } else {
    q.set("days", String(p.preset));
  }
  const s = q.toString();
  return s ? `?${s}` : "?";
}
