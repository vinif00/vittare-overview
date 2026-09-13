import { Nav } from "@/components/Nav";
import { getLastSyncAt } from "@/lib/queries";
import { ago } from "@/lib/format";
import { signOut } from "@/app/login/actions";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const last = await getLastSyncAt();
  // lido em tempo de execução: mudar a variável na Vercel/Railway não exige rebuild
  const mlEnabled = process.env.NEXT_PUBLIC_ML_ENABLED === "true" || process.env.ML_ENABLED === "true";
  return (
    <div className="md:flex">
      <Nav mlEnabled={mlEnabled} />
      <div className="flex-1 min-w-0">
        <header className="flex items-center justify-between px-4 md:px-8 py-3 border-b border-line bg-surface">
          <span className="text-xs text-muted">Dados atualizados {ago(last)}</span>
          <form action={signOut}><button className="text-xs text-muted hover:text-ink">Sair</button></form>
        </header>
        <main className="px-4 md:px-8 py-6 pb-24 md:pb-8">{children}</main>
      </div>
    </div>
  );
}
