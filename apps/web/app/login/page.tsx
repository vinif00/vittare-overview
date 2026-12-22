import { signIn } from "./actions";
import { SubmitButton } from "@/components/SubmitButton";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string; next?: string }> }) {
  const { error, next } = await searchParams;
  return (
    <main className="relative z-10 min-h-dvh flex items-center justify-center p-6">
      <form action={signIn} className="w-full max-w-sm bg-surface border border-line rounded-xl p-7 space-y-4">
        <div>
          <h1 className="text-2xl font-semibold">Vittare</h1>
          <p className="text-sm text-muted mt-1">Acesso restrito. Entre com sua conta.</p>
        </div>
        <input type="hidden" name="next" value={next ?? "/"} />
        <label className="block text-sm">
          <span className="text-muted">E-mail</span>
          <input name="email" type="email" required autoComplete="email" className="mt-1 w-full rounded-full border border-line px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-accent/40" />
        </label>
        <label className="block text-sm">
          <span className="text-muted">Senha</span>
          <input name="password" type="password" required autoComplete="current-password" className="mt-1 w-full rounded-full border border-line px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-accent/40" />
        </label>
        {error && <p className="text-sm text-neg">{error}</p>}
        <SubmitButton pendingText="Entrando…" doneText="ok" className="w-full justify-center rounded-full bg-ink text-bg py-2.5 font-medium focus:outline-none focus:ring-2 focus:ring-accent/40">Entrar</SubmitButton>
        <p className="text-xs text-faint">Cadastro fechado: usuários são criados manualmente no Supabase.</p>
      </form>
    </main>
  );
}
