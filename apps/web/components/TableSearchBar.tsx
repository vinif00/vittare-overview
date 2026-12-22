"use client";

import { useTransition } from "react";
import { useRouter, usePathname, useSearchParams } from "next/navigation";

interface TableSearchBarProps {
  placeholder?: string;
  totalCount: number;
  filteredCount: number;
  idleLabel?: string;
}

export function TableSearchBar({
  placeholder = "Buscar por SKU, nome do item, ASIN ou MLB…",
  totalCount,
  filteredCount,
  idleLabel,
}: TableSearchBarProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();

  const currentSearch = searchParams.get("q") ?? "";

  const handleSearch = (term: string) => {
    const params = new URLSearchParams(searchParams.toString());
    if (term.trim()) {
      params.set("q", term);
    } else {
      params.delete("q");
    }
    startTransition(() => {
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    });
  };

  return (
    <div className="flex items-center justify-between gap-3 flex-wrap py-1">
      <div className="relative flex-1 min-w-[18rem] max-w-md">
        <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-muted">
          <svg
            className="w-4 h-4"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="2"
              d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
            />
          </svg>
        </div>
        <input
          type="search"
          defaultValue={currentSearch}
          onChange={(e) => handleSearch(e.target.value)}
          placeholder={placeholder}
          className="w-full pl-9 pr-8 py-2 text-sm bg-surface border border-line rounded-full text-ink placeholder:text-muted/60 focus:outline-none focus:ring-2 focus:ring-accent/40 focus:border-accent"
        />
        {currentSearch && (
          <button
            type="button"
            onClick={() => handleSearch("")}
            className="absolute inset-y-0 right-0 pr-2.5 flex items-center text-muted hover:text-ink"
            title="Limpar busca"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden>
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        )}
      </div>

      <div className="text-xs text-muted">
        {currentSearch ? (
          <span>
            Mostrando <strong className="text-ink">{filteredCount}</strong> de {totalCount} {totalCount === 1 ? "item" : "itens"}
            {isPending && <span className="ml-1.5 text-accent animate-pulse">filtrando…</span>}
          </span>
        ) : idleLabel ? (
          <span>{idleLabel}</span>
        ) : (
          <span>{totalCount} {totalCount === 1 ? "item cadastrado" : "itens cadastrados"}</span>
        )}
      </div>
    </div>
  );
}
