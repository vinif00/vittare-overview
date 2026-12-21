"use server";
import { createClient } from "@/lib/supabase/server";
import { getCacheAtualizado, type CanalCache } from "@/lib/cache";

export async function pedirAtualizacaoCache(canal: CanalCache): Promise<
  { ok: true; antes: string | null } | { ok: false; erro: string }
> {
  const sb = await createClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return { ok: false, erro: "Sessão expirada." };

  const antes = await getCacheAtualizado(canal);
  const url = process.env.WORKER_URL, secret = process.env.SYNC_SECRET;
  if (!url || !secret || url.includes("PLACEHOLDER")) {
    return { ok: false, erro: "Worker não configurado." };
  }
  const canalQ = canal === "ml" ? "ml" : "amazon";
  try {
    const res = await fetch(`${url}/refresh?canal=${canalQ}&agora=1`, {
      method: "POST",
      headers: { "x-sync-secret": secret },
    });
    if (!res.ok) return { ok: false, erro: "O worker não aceitou o pedido." };
  } catch {
    return { ok: false, erro: "Não deu para falar com o worker." };
  }
  return { ok: true, antes };
}

export async function lerCacheAtualizado(canal: CanalCache): Promise<string | null> {
  const sb = await createClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return null;
  return getCacheAtualizado(canal);
}
