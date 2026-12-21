"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

type Dir = "asc" | "desc";

function cellValue(td: HTMLTableCellElement | undefined): string | number | null {
  if (!td) return null;
  const raw = td.getAttribute("data-sort");
  if (raw != null) {
    const value = raw.trim();
    if (!value) return null;
    const n = Number(value);
    if (Number.isFinite(n) && /^-?\d/.test(value)) return n;
    return value.toLocaleLowerCase("pt-BR");
  }
  const text = (td.textContent ?? "").trim();
  if (!text || text === "—" || text === "·" || text === "-") return null;
  const date = text.match(/^(\d{2})\/(\d{2})(?:\/(\d{4}))?$/);
  if (date) return Number(`${date[3] ?? "0000"}${date[2]}${date[1]}`);
  const numeric = text
    .replace(/\s/g, "")
    .replace(/R\$/g, "")
    .replace(/\./g, "")
    .replace(",", ".")
    .replace("%", "");
  if (/^-?\d+(\.\d+)?$/.test(numeric)) return Number(numeric);
  const first = numeric.match(/-?\d+(\.\d+)?/);
  if (first && /[\d]/.test(text) && text.length < 28) return Number(first[0]);
  return text.toLocaleLowerCase("pt-BR");
}

function compare(a: string | number | null, b: string | number | null, dir: Dir): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  const mul = dir === "asc" ? 1 : -1;
  if (typeof a === "number" && typeof b === "number") return (a - b) * mul;
  return String(a).localeCompare(String(b), "pt-BR", { numeric: true }) * mul;
}

export function SortableTable({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [sort, setSort] = useState<{ col: number; dir: Dir } | null>(null);

  useEffect(() => {
    const table = ref.current?.querySelector("table");
    const head = table?.tHead?.rows[0];
    const body = table?.tBodies[0];
    if (!table || !head || !body) return;

    const headers = [...head.cells];
    const cleanups: Array<() => void> = [];

    headers.forEach((th, col) => {
      const label = th.textContent?.trim() ?? "";
      if (!label || th.hasAttribute("data-nosort")) {
        th.removeAttribute("aria-sort");
        th.classList.remove("sortable");
        return;
      }
      th.classList.add("sortable");
      th.tabIndex = 0;
      th.setAttribute("role", "button");
      th.title = th.title || "Ordenar";
      const active = sort?.col === col;
      th.setAttribute("aria-sort", active ? (sort.dir === "asc" ? "ascending" : "descending") : "none");

      const toggle = () => {
        setSort((cur) => {
          if (cur?.col === col) return { col, dir: cur.dir === "desc" ? "asc" : "desc" };
          return { col, dir: th.classList.contains("r") ? "desc" : "asc" };
        });
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); }
      };
      th.addEventListener("click", toggle);
      th.addEventListener("keydown", onKey);
      cleanups.push(() => {
        th.removeEventListener("click", toggle);
        th.removeEventListener("keydown", onKey);
      });
    });

    const rows = [...body.rows];
    const pinned = rows.filter((r) => r.hasAttribute("data-pin"));
    const movable = rows.filter((r) => !r.hasAttribute("data-pin") && r.cells.length > 1);
    const rest = rows.filter((r) => !r.hasAttribute("data-pin") && r.cells.length <= 1);
    if (sort) {
      movable.sort((ra, rb) => compare(cellValue(ra.cells[sort.col]), cellValue(rb.cells[sort.col]), sort.dir));
    }
    for (const row of [...movable, ...pinned, ...rest]) body.appendChild(row);

    return () => { for (const off of cleanups) off(); };
  }, [sort, children]);

  return <div ref={ref} className="contents">{children}</div>;
}
