import "dotenv/config";
import { z } from "zod";

const schema = z.object({
  SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  TENANT_ID: z.string().uuid(),

  LWA_CLIENT_ID: z.string().min(1),
  LWA_CLIENT_SECRET: z.string().min(1),
  SPAPI_REFRESH_TOKEN: z.string().min(1),
  SPAPI_SELLER_ID: z.string().min(1),
  SPAPI_MARKETPLACE_ID: z.string().default("A2Q3Y263D00KWC"),
  SPAPI_ENDPOINT: z.string().url().default("https://sellingpartnerapi-na.amazon.com"),

  ADS_CLIENT_ID: z.string().optional(),
  ADS_CLIENT_SECRET: z.string().optional(),
  ADS_REFRESH_TOKEN: z.string().optional(),
  ADS_PROFILE_ID: z.string().optional(),
  ADS_ENDPOINT: z.string().url().default("https://advertising-api.amazon.com"),

  TZ: z.string().default("America/Sao_Paulo"),
  BACKFILL_DAYS: z.coerce.number().int().positive().default(90),
  SYNC_SECRET: z.string().min(8),
  WORKER_PORT: z.coerce.number().int().default(Number(process.env.PORT) || 8080),   // Railway/Fly injetam PORT

  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_CHAT_ID: z.string().optional(),
});

export type Env = z.infer<typeof schema>;

let cached: Env | null = null;
export function env(): Env {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const missing = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n  ");
    throw new Error(`Variáveis de ambiente inválidas/faltando:\n  ${missing}\nVeja .env.example`);
  }
  // Placeholders do .env.example não contam como preenchidos
  const ph = Object.entries(parsed.data).filter(([, v]) => v === "PLACEHOLDER").map(([k]) => k);
  if (ph.length) throw new Error(`Preencha as variáveis ainda em PLACEHOLDER: ${ph.join(", ")}`);
  cached = parsed.data;
  return cached;
}

export function adsConfigured(): boolean {
  const e = env();
  return !!(e.ADS_CLIENT_ID && e.ADS_CLIENT_SECRET && e.ADS_REFRESH_TOKEN && e.ADS_PROFILE_ID);
}
