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

  // Mercado Livre — canal apartado (docs/PLANO_MERCADO_LIVRE.md).
  // TODAS opcionais de propósito: o worker de produção (Railway) não tem essas variáveis e
  // precisa continuar subindo exatamente como hoje. Sem elas, mlConfigured() = false e nenhum
  // job/cron do ML é registrado. O refresh token NÃO fica aqui (é rotativo) — vive em ml_credentials.
  ML_CLIENT_ID: z.string().optional(),
  ML_CLIENT_SECRET: z.string().optional(),
  ML_USER_ID: z.string().optional(),                                   // preenchido após o 1º OAuth
  ML_SITE_ID: z.string().default("MLB"),
  ML_REDIRECT_URI: z.string().url().optional(),
  ML_ENDPOINT: z.string().url().default("https://api.mercadolibre.com"),

  TZ: z.string().default("America/Sao_Paulo"),
  BACKFILL_DAYS: z.coerce.number().int().positive().default(90),
  SYNC_SECRET: z.string().min(8),
  WORKER_PORT: z.coerce.number().int().default(Number(process.env.PORT) || 8080),   // Railway/Fly injetam PORT

  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_CHAT_ID: z.string().optional(),

  // Briefing analítico no Telegram (jobs `briefing` e `alerts`). Sem a chave, o briefing avisa e
  // não envia; os alertas determinísticos funcionam só com o Telegram configurado.
  ANTHROPIC_API_KEY: z.string().optional(),

  // Varredura do Product Finder (job `sourcing`). Opcional: sem ela nenhum cron de sourcing é
  // criado, e produção segue exatamente como hoje.
  KEEPA_API_KEY: z.string().optional(),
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

/** Bot do Telegram configurado? (usado pelo cron; o envio em si está em lib/telegram.ts) */
export function telegramConfiguredEnv(): boolean {
  const e = env();
  return !!(e.TELEGRAM_BOT_TOKEN && e.TELEGRAM_CHAT_ID);
}

/** Briefing com IA ligado? Precisa da chave da Anthropic e do Telegram. */
export function briefingConfigured(): boolean {
  const e = env();
  return !!(e.ANTHROPIC_API_KEY && e.TELEGRAM_BOT_TOKEN && e.TELEGRAM_CHAT_ID);
}

/** Varredura do Keepa ligada? Sem a chave, o cron de `sourcing` não é criado. */
export function keepaConfigured(): boolean {
  return !!env().KEEPA_API_KEY;
}

/** Canal Mercado Livre ligado? Sem isso, nenhum job/cron do ML existe (produção segue só com a Amazon). */
export function mlConfigured(): boolean {
  const e = env();
  return !!(e.ML_CLIENT_ID && e.ML_CLIENT_SECRET && e.ML_REDIRECT_URI);
}
