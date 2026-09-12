"use client";
import { Bar, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis, CartesianGrid } from "recharts";
import { day, money } from "@/lib/format";

// Igual em forma ao gráfico da Amazon, mas tipado nas colunas do ML — os canais não compartilham dados.
export function MlRevenueChart({ data }: { data: { date: string; net_revenue: number; net_margin: number }[] }) {
  const rows = data.map((d) => ({ date: day(d.date), receita: Number(d.net_revenue), margem: Number(d.net_margin) }));
  return (
    <div className="h-64 w-full">
      <ResponsiveContainer>
        <ComposedChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
          <XAxis dataKey="date" tick={{ fontSize: 11, fill: "var(--muted)" }} axisLine={false} tickLine={false} />
          <YAxis tick={{ fontSize: 11, fill: "var(--muted)" }} axisLine={false} tickLine={false} width={48}
                 tickFormatter={(v) => (v >= 1000 ? `${Math.round(v / 1000)}k` : String(v))} />
          <Tooltip formatter={(v: number) => money(v, true)}
                   contentStyle={{ borderRadius: 8, border: "1px solid var(--line)", background: "var(--surface)", color: "var(--ink)", fontSize: 12 }} />
          <Bar dataKey="receita" fill="var(--chart-bar)" radius={[3, 3, 0, 0]} />
          <Line dataKey="margem" stroke="var(--pos)" strokeWidth={2} dot={false} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
