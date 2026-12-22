"use client";
import { usePathname } from "next/navigation";
import { NavLink } from "./NavLink";
import { ThemeToggle } from "./ThemeToggle";
import { navIcons } from "./NavIcons";

// Navegação própria do canal Mercado Livre. O painel da Amazon tem a sua (Nav.tsx) e as duas
// nunca compartilham tela — cada canal é um dashboard separado.
const items = [
  { href: "/ml", label: "Visão geral", icon: navIcons.overview },
  { href: "/ml/anuncios", label: "Anúncios", icon: navIcons.listings },
  { href: "/ml/vendas-diarias", label: "Vendas por dia", icon: navIcons.sales },
  { href: "/ml/estoque", label: "Estoque", icon: navIcons.stock },
  { href: "/ml/conversao", label: "Conversão", icon: navIcons.conversion },
  { href: "/ml/publicidade", label: "Publicidade", icon: navIcons.ads },
  { href: "/ml/pedidos", label: "Pedidos", icon: navIcons.orders },
  { href: "/ml/configuracoes", label: "Configurações", icon: navIcons.settings },
];

export function MlNav() {
  const path = usePathname();
  return (
    <nav aria-label="Mercado Livre" className="glass-nav md:w-60 md:shrink-0 md:border-r md:border-line md:min-h-dvh md:py-6 md:px-3
                                              fixed md:static bottom-0 inset-x-0 border-t border-line z-10">
      <div className="hidden md:flex flex-col gap-3 px-3 pb-6">
        <div className="font-semibold font-display text-lg tracking-tight">Mercado Livre</div>
        <ThemeToggle />
      </div>
      <ul className="flex md:flex-col overflow-x-auto md:overflow-visible">
        {items.map((it) => {
          const active = it.href === "/ml" ? path === "/ml" : path.startsWith(it.href);
          return (
            <li key={it.href} className="shrink-0">
              <NavLink href={it.href} label={it.label} active={active} icon={it.icon} />
            </li>
          );
        })}
        <li className="shrink-0 md:mt-6 md:border-t md:border-line md:pt-3">
          <NavLink href="/" label="Painel Amazon" active={false} icon={navIcons.back} />
        </li>
        <li className="md:hidden shrink-0 flex items-center px-3"><ThemeToggle /></li>
      </ul>
    </nav>
  );
}
