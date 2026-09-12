import { createServiceClient } from "@amz/db";
import { env } from "./env.js";

let client: ReturnType<typeof createServiceClient> | null = null;
export function db() {
  if (!client) client = createServiceClient(env().SUPABASE_URL, env().SUPABASE_SERVICE_ROLE_KEY);
  return client;
}
