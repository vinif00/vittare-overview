"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ThemeToggle } from "./ThemeToggle";

// Navegação própria do canal Mercado Livre. O painel da Amazon tem a sua (Nav.tsx) e as duas
// nunca compartilham tela — cada canal é um dashboard separado.
const items = [
  { href: "/ml", label: "Visão geral" },
  { href: "/ml/anuncios", label: "Anúncios" },
  { href: "/ml/vendas-diarias", label: "Vendas por dia" },
  { href: "/ml/estoque", label: "Estoque" },
  { href: "/ml/conversao", label: "Conversão" },
  { href: "/ml/publicidade", label: "Publicidade" },
  { href: "/ml/pedidos", label: "Pedidos" },
  { href: "/ml/configuracoes", label: "Configurações" },
];

export function MlNav() {
  const path = usePathname();
  return (
    <nav aria-label="Mercado Livre" className="md:w-52 md:shrink-0 md:border-r md:border-line md:min-h-dvh md:py-6 md:px-3
                                              fixed md:static bottom-0 inset-x-0 bg-surface border-t border-line z-10">
      <div className="hidden md:flex px-3 pb-6 font-semibold items-center justify-between gap-2">Painel Mercado Livre <ThemeToggle /></div>
      <ul className="flex md:flex-col overflow-x-auto md:overflow-visible">
        {items.map((it) => {
          const active = it.href === "/ml" ? path === "/ml" : path.startsWith(it.href);
          return (
            <li key={it.href} className="shrink-0">
              <Link href={it.href}
                className={`block px-3 py-3 md:py-2 md:rounded-md text-sm whitespace-nowrap ${active ? "text-ink font-medium md:bg-bg border-b-2 md:border-b-0 border-ink" : "text-muted hover:text-ink"}`}>
                {it.label}
              </Link>
            </li>
          );
        })}
        <li className="shrink-0 md:mt-6 md:border-t md:border-line md:pt-3">
          <Link href="/" className="block px-3 py-3 md:py-2 md:rounded-md text-sm whitespace-nowrap text-muted hover:text-ink">← Painel Amazon</Link>
        </li>
        <li className="md:hidden shrink-0 flex items-center px-3"><ThemeToggle /></li>
      </ul>
    </nav>
  );
}
