import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/** Cliente com service_role — SOMENTE no worker / server-side. Nunca no browser. */
export function createServiceClient(url: string, serviceRoleKey: string): SupabaseClient {
  return createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
