import { MlNav } from "@/components/MlNav";
import { getMlLastSyncAt } from "@/lib/ml/queries";
import { ago } from "@/lib/format";
import { signOut } from "@/app/login/actions";

export default async function MlLayout({ children }: { children: React.ReactNode }) {
  const last = await getMlLastSyncAt();
  return (
    <div className="md:flex">
      <MlNav />
      <div className="flex-1 min-w-0">
        <header className="flex items-center justify-between px-4 md:px-8 py-3 border-b border-line bg-surface">
          <span className="text-xs text-muted">Mercado Livre · dados atualizados {ago(last)}</span>
          <form action={signOut}><button className="text-xs text-muted hover:text-ink">Sair</button></form>
        </header>
        <main className="px-4 md:px-8 py-6 pb-24 md:pb-8">{children}</main>
      </div>
    </div>
  );
}
