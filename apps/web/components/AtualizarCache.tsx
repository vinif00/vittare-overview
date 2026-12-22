"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { lerCacheAtualizado, pedirAtualizacaoCache } from "@/app/cache-actions";
import type { CanalCache } from "@/lib/cache";

const ESPERA_MS = 4 * 60_000;
const INTERVALO_MS = 2_000;

export function AtualizarCache({ canal }: { canal: CanalCache }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  async function atualizar() {
    setPending(true);
    setErro(null);
    const pedido = await pedirAtualizacaoCache(canal);
    if (!pedido.ok) {
      setErro(pedido.erro);
      setPending(false);
      return;
    }
    const limite = Date.now() + ESPERA_MS;
    let atualizou = false;
    while (Date.now() < limite) {
      await new Promise((r) => setTimeout(r, INTERVALO_MS));
      const agora = await lerCacheAtualizado(canal);
      if (agora && agora !== pedido.antes) { atualizou = true; break; }
    }
    router.refresh();
    if (!atualizou) setErro("Ainda atualizando. Os números desta tela continuam os da última foto.");
    setPending(false);
  }

  return (
    <span className="inline-flex items-center gap-2">
      {erro && <span className="text-xs text-warn">{erro}</span>}
      <button type="button" onClick={() => void atualizar()} disabled={pending} aria-busy={pending}
        className="inline-flex items-center gap-1.5 text-xs text-muted hover:text-ink rounded-full border border-line px-3 py-1 disabled:cursor-not-allowed disabled:opacity-50">
        {pending ? (
          <><span className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden />Atualizando…</>
        ) : "Atualizar"}
      </button>
    </span>
  );
}
