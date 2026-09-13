"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ThemeToggle } from "./ThemeToggle";

const items = [
  { href: "/", label: "Visão geral" },
  { href: "/produtos", label: "Produtos" },
  { href: "/vendas-diarias", label: "Vendas por dia" },
  { href: "/estoque", label: "Estoque" },
  { href: "/pedidos", label: "Pedidos" },
  { href: "/publicidade", label: "Publicidade" },
  { href: "/configuracoes", label: "Configurações" },
];

// Link para o painel do Mercado Livre. A flag é lida no SERVIDOR (layout) e chega por prop:
// `process.env.NEXT_PUBLIC_*` num client component é congelado no build, e mudar a variável na
// Vercel não teria efeito sem rebuild. Lida no servidor, vale na hora.
export function Nav({ mlEnabled = false }: { mlEnabled?: boolean }) {
  const path = usePathname();
  return (
    <nav aria-label="Principal" className="md:w-52 md:shrink-0 md:border-r md:border-line md:min-h-dvh md:py-6 md:px-3
                                          fixed md:static bottom-0 inset-x-0 bg-surface border-t border-line z-10">
      <div className="hidden md:flex px-3 pb-6 font-semibold items-center justify-between gap-2">Painel Amazon <ThemeToggle /></div>
      <ul className="flex md:flex-col overflow-x-auto md:overflow-visible">
        {items.map((it) => {
          const active = it.href === "/" ? path === "/" : path.startsWith(it.href);
          return (
            <li key={it.href} className="shrink-0">
              <Link href={it.href}
                className={`block px-3 py-3 md:py-2 md:rounded-md text-sm whitespace-nowrap ${active ? "text-ink font-medium md:bg-bg border-b-2 md:border-b-0 border-ink" : "text-muted hover:text-ink"}`}>
                {it.label}
              </Link>
            </li>
          );
        })}
        {mlEnabled && (
          <li className="shrink-0 md:mt-6 md:border-t md:border-line md:pt-3">
            <Link href="/ml" className="block px-3 py-3 md:py-2 md:rounded-md text-sm whitespace-nowrap text-muted hover:text-ink">
              Mercado Livre →
            </Link>
          </li>
        )}
        <li className="md:hidden shrink-0 flex items-center px-3"><ThemeToggle /></li>
      </ul>
    </nav>
  );
}
