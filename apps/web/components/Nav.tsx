"use client";
import { usePathname } from "next/navigation";
import { NavLink } from "./NavLink";
import { ThemeToggle } from "./ThemeToggle";
import { navIcons } from "./NavIcons";

const items = [
  { href: "/", label: "Visão geral", icon: navIcons.overview },
  { href: "/produtos", label: "Produtos", icon: navIcons.products },
  { href: "/teste-ab", label: "Teste A/B", icon: navIcons.ab },
  { href: "/vendas-diarias", label: "Vendas por dia", icon: navIcons.sales },
  { href: "/estoque", label: "Estoque", icon: navIcons.stock },
  { href: "/pedidos", label: "Pedidos", icon: navIcons.orders },
  { href: "/publicidade", label: "Publicidade", icon: navIcons.ads },
  { href: "/configuracoes", label: "Configurações", icon: navIcons.settings },
];

// Link para o painel do Mercado Livre. A flag é lida no SERVIDOR (layout) e chega por prop:
// `process.env.NEXT_PUBLIC_*` num client component é congelado no build, e mudar a variável na
// Vercel não teria efeito sem rebuild. Lida no servidor, vale na hora.
export function Nav({ mlEnabled = false }: { mlEnabled?: boolean }) {
  const path = usePathname();
  return (
    <nav aria-label="Principal" className="glass-nav md:w-60 md:shrink-0 md:border-r md:border-line md:min-h-dvh md:py-6 md:px-3
                                          fixed md:static bottom-0 inset-x-0 border-t border-line z-10">
      <div className="hidden md:flex flex-col gap-3 px-3 pb-6">
        <div className="font-semibold font-display text-lg tracking-tight">Vittare</div>
        <ThemeToggle />
      </div>
      <ul className="flex md:flex-col overflow-x-auto md:overflow-visible">
        {items.map((it) => {
          const active = it.href === "/" ? path === "/" : path.startsWith(it.href);
          return (
            <li key={it.href} className="shrink-0">
              <NavLink href={it.href} label={it.label} active={active} icon={it.icon} />
            </li>
          );
        })}
        {mlEnabled && (
          <li className="shrink-0 md:mt-6 md:border-t md:border-line md:pt-3">
            <NavLink href="/ml" label="Mercado Livre" active={false} icon={navIcons.channel} />
          </li>
        )}
        <li className="md:hidden shrink-0 flex items-center px-3"><ThemeToggle /></li>
      </ul>
    </nav>
  );
}
