import { createClient } from "@/lib/supabase/server";

export type CanalCache = "amazon" | "ml";

export async function getCacheAtualizado(canal: CanalCache): Promise<string | null> {
  const sb = await createClient();
  const col = canal === "ml" ? "ml_refreshed_at" : "amazon_refreshed_at";
  const { data } = await sb.from("dashboard_cache_state").select(col).maybeSingle();
  const row = data as Record<string, string | null> | null;
  return row?.[col] ?? null;
}
