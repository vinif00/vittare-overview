"use client";
import { Bar, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis, CartesianGrid } from "recharts";
import { money } from "@/lib/format";

/**
 * Recebe os baldes já agregados (dia, semana ou mês — ver lib/period.ts) com o rótulo pronto,
 * para o eixo não precisar saber qual é o agrupamento.
 */
type Ponto = { date: string; rotulo: string; net_revenue: number; net_margin: number };

export function RevenueMarginChart({ data }: { data: Ponto[] }) {
  const rows = data.map((d) => ({ date: d.rotulo, receita: Number(d.net_revenue), margem: Number(d.net_margin) }));
  // Com um ano por dia são ~365 barras: mostra um rótulo a cada N para o eixo não virar borrão.
  const passo = Math.max(0, Math.ceil(rows.length / 14) - 1);
  return (
    <div className="h-64 w-full">
      <ResponsiveContainer>
        <ComposedChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
          <XAxis dataKey="date" tick={{ fontSize: 11, fill: "var(--muted)" }} axisLine={false} tickLine={false} interval={passo} />
          <YAxis tick={{ fontSize: 11, fill: "var(--muted)" }} axisLine={false} tickLine={false} width={48} tickFormatter={(v) => (v >= 1000 ? `${Math.round(v / 1000)}k` : String(v))} />
          <Tooltip formatter={(v: number) => money(v, true)} contentStyle={{ borderRadius: 16, border: "1px solid var(--line)", background: "var(--bg-secondary)", color: "var(--ink)", fontSize: 12 }} />
          <Bar dataKey="receita" fill="var(--chart-bar)" radius={[3, 3, 0, 0]} />
          <Line dataKey="margem" stroke="var(--pos)" strokeWidth={2} dot={false} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
