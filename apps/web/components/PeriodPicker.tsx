import Link from "next/link";
import { GROUPINGS, PRESETS, href, type Grouping, type Periodo } from "@/lib/period";

/**
 * Atalhos de período, intervalo personalizado e agrupamento.
 *
 * Sem `"use client"`: atalhos e agrupamento são links, e o intervalo é um <form method="get">, que
 * o navegador transforma em query string sozinho. A página é Server Component e relê tudo do
 * searchParams — nenhum estado no cliente, nada para sincronizar.
 */
const ROTULO: Record<Grouping, string> = { dia: "Dia", semana: "Semana", mes: "Mês" };

function Aba({ ativo, href: h, children }: { ativo: boolean; href: string; children: React.ReactNode }) {
  return (
    <Link href={h} className={`px-3 py-1 rounded-full ${ativo ? "bg-ink text-bg" : "text-muted hover:text-ink"}`}>
      {children}
    </Link>
  );
}

export function PeriodPicker({ p }: { p: Periodo }) {
  return (
    <div className="flex items-center gap-2 flex-wrap">
      <div className="inline-flex rounded-full border border-line bg-surface p-0.5 text-sm">
        {PRESETS.map((d) => (
          <Aba key={d} ativo={p.preset === d} href={href(p, { days: d })}>
            {d >= 365 ? "1a" : d >= 180 ? "6m" : `${d}d`}
          </Aba>
        ))}
      </div>

      {/* Intervalo personalizado. `g` vai junto para o agrupamento não se perder ao aplicar. */}
      <form method="get" className="inline-flex items-center gap-1 text-sm">
        {p.g !== "dia" && <input type="hidden" name="g" value={p.g} />}
        <input type="date" name="from" defaultValue={p.from} max={p.to}
               aria-label="Data inicial"
               className="rounded-full border border-line bg-surface px-3 py-1.5" />
        <span className="text-muted">até</span>
        <input type="date" name="to" defaultValue={p.to} min={p.from}
               aria-label="Data final"
               className="rounded-full border border-line bg-surface px-3 py-1.5" />
        <button type="submit" className="rounded-full border border-line bg-surface px-3 py-1.5 hover:bg-hover">Aplicar</button>
      </form>

      <div className="inline-flex rounded-full border border-line bg-surface p-0.5 text-sm">
        {GROUPINGS.map((g) => (
          <Aba key={g} ativo={p.g === g} href={href(p, { g })}>{ROTULO[g]}</Aba>
        ))}
      </div>
    </div>
  );
}
