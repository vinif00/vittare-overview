import { Nav } from "@/components/Nav";
import { getLastSyncAt } from "@/lib/queries";
import { ago } from "@/lib/format";
import { signOut } from "@/app/login/actions";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const last = await getLastSyncAt();
  return (
    <div className="md:flex">
      <Nav />
      <div className="flex-1 min-w-0">
        <header className="flex items-center justify-between px-4 md:px-8 py-3 border-b border-line bg-surface">
          <span className="text-xs text-muted">Dados atualizados {ago(last)}</span>
          <form action={signOut}><button className="text-xs text-muted hover:text-ink">Sair</button></form>
        </header>
        <main className="px-4 md:px-8 py-6 pb-24 md:pb-8 max-w-7xl">{children}</main>
      </div>
    </div>
  );
}
