"use client";
import { Bar, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis, CartesianGrid } from "recharts";
import { money } from "@/lib/format";

export function AdsChart({ data }: { data: { date: string; gasto: number; vendas: number }[] }) {
  return (
    <div className="h-64 w-full">
      <ResponsiveContainer>
        <ComposedChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
          <XAxis dataKey="date" tick={{ fontSize: 11, fill: "var(--muted)" }} axisLine={false} tickLine={false} />
          <YAxis tick={{ fontSize: 11, fill: "var(--muted)" }} axisLine={false} tickLine={false} width={48} tickFormatter={(v) => (v >= 1000 ? `${Math.round(v / 1000)}k` : String(v))} />
          <Tooltip formatter={(v: number) => money(v, true)} contentStyle={{ borderRadius: 16, border: "1px solid var(--line)", background: "var(--bg-secondary)", color: "var(--ink)", fontSize: 12 }} />
          <Bar dataKey="vendas" name="Vendas atribuídas (7d)" fill="var(--chart-bar)" radius={[3, 3, 0, 0]} />
          <Line dataKey="gasto" name="Gasto" stroke="var(--warn)" strokeWidth={2} dot={false} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
