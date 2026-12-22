export function Kpi({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "pos" | "neg" | "warn" }) {
  const color = tone === "pos" ? "text-pos" : tone === "neg" ? "text-neg" : tone === "warn" ? "text-warn" : "text-ink";
  return (
    <div className="glass-kpi bg-surface border border-line rounded-lg px-4 py-4">
      <div className="text-xs text-muted tracking-wide">{label}</div>
      <div className={`text-2xl font-semibold num mt-1 font-display ${color}`}>{value}</div>
      {hint && <div className="text-xs text-faint mt-1">{hint}</div>}
    </div>
  );
}
