import { createHash } from "node:crypto";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

export function dateOnly(d: Date, tz = "America/Sao_Paulo"): string {
  // YYYY-MM-DD no fuso do seller
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export function num(v: unknown): number {
  if (v == null) return 0;
  const n = typeof v === "string" ? parseFloat(v) : Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** Id determinístico para eventos financeiros (a Amazon não fornece id único por linha). */
export function stableId(...parts: unknown[]): string {
  return createHash("sha1").update(parts.map((p) => JSON.stringify(p ?? null)).join("|")).digest("hex");
}

export function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}
