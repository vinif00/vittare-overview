import { Nav } from "@/components/Nav";
import { NavigationShell } from "@/components/NavigationShell";
import { AtualizarCache } from "@/components/AtualizarCache";
import { getCacheAtualizado } from "@/lib/cache";
import { getLastSyncAt } from "@/lib/queries";
import { ago } from "@/lib/format";
import { signOut } from "@/app/login/actions";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const [cache, last] = await Promise.all([getCacheAtualizado("amazon"), getLastSyncAt()]);
  // lido em tempo de execução: mudar a variável na Vercel/Railway não exige rebuild
  const mlEnabled = process.env.NEXT_PUBLIC_ML_ENABLED === "true" || process.env.ML_ENABLED === "true";
  return (
    <div className="md:flex relative z-10">
      <Nav mlEnabled={mlEnabled} />
      <div className="flex-1 min-w-0">
        <header className="glass-nav sticky top-0 z-20 flex items-center justify-between gap-3 px-4 md:px-8 py-3 border-b border-line">
          <span className="text-xs text-muted">Dados atualizados {ago(cache ?? last)}</span>
          <div className="flex items-center gap-3">
            <AtualizarCache canal="amazon" />
            <form action={signOut}><button className="text-xs text-muted hover:text-ink rounded-full px-3 py-1 border border-line">Sair</button></form>
          </div>
        </header>
        <main className="px-4 md:px-8 py-6 pb-24 md:pb-8"><NavigationShell>{children}</NavigationShell></main>
      </div>
    </div>
  );
}
