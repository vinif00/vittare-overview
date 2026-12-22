import Link from "next/link";
export function PeriodSelect({ current, options = [7, 14, 30, 90] }: { current: number; options?: number[] }) {
  return (
    <div className="inline-flex rounded-full border border-line bg-surface p-0.5 text-sm">
      {options.map((d) => (
        <Link key={d} href={`?days=${d}`} className={`px-3 py-1 rounded-full ${d === current ? "bg-ink text-bg" : "text-muted hover:text-ink"}`}>{d}d</Link>
      ))}
    </div>
  );
}
