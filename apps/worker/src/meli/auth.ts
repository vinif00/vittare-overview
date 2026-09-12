/**
 * OAuth do Mercado Livre.
 *
 * Diferença crítica em relação à Amazon: o refresh token do ML é de **uso único**. Cada renovação
 * devolve um novo refresh token e invalida o anterior. Consequências:
 *   - o token não pode viver no .env (o worker precisa reescrevê-lo) → tabela `ml_credentials`;
 *   - duas renovações concorrentes matam a sessão → mutex em memória + lock otimista por `updated_at`;
 *   - se o token novo não for gravado, a autorização se perde e é preciso refazer o OAuth no navegador.
 *
 * Docs: https://developers.mercadolivre.com.br/pt_br/autenticacao-e-autorizacao
 */
import { db } from "../lib/supabase.js";
import { env } from "../lib/env.js";
import { log } from "../lib/logger.js";

export interface MlCredentials {
  tenant_id: string;
  ml_user_id: string | null;
  access_token: string | null;
  refresh_token: string | null;
  expires_at: string | null;
  scopes: string | null;
  updated_at: string;
}

interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;         // 21600 (6 h)
  user_id: number;
  scope?: string;
  token_type: string;
}

const OAUTH_PATH = "/oauth/token";
const RENEW_MARGIN_MS = 5 * 60_000;   // renova 5 min antes de expirar

/** Serializa renovações dentro do processo: o refresh token é de uso único. */
let inFlight: Promise<string> | null = null;

export async function loadCredentials(): Promise<MlCredentials | null> {
  const { data, error } = await db()
    .from("ml_credentials")
    .select("*")
    .eq("tenant_id", env().TENANT_ID)
    .maybeSingle();
  if (error) throw new Error(`ml_credentials: ${error.message}`);
  return (data as MlCredentials) ?? null;
}

/** Access token válido, renovando se necessário. Lança se o OAuth ainda não foi feito. */
export async function getMlAccessToken(): Promise<string> {
  const cred = await loadCredentials();
  if (!cred?.refresh_token) {
    throw new Error("Mercado Livre sem autorização: rode `npm run ml:auth` (ver docs/PLANO_MERCADO_LIVRE.md).");
  }
  const expiresAt = cred.expires_at ? Date.parse(cred.expires_at) : 0;
  if (cred.access_token && expiresAt - Date.now() > RENEW_MARGIN_MS) return cred.access_token;

  if (!inFlight) {
    inFlight = refresh(cred).finally(() => { inFlight = null; });
  }
  return inFlight;
}

/** Força a renovação (usado quando a API devolve 401 mesmo com token "válido" em cache). */
export async function forceMlRefresh(): Promise<string> {
  if (inFlight) return inFlight;
  const cred = await loadCredentials();
  if (!cred?.refresh_token) throw new Error("Mercado Livre sem autorização: rode `npm run ml:auth`.");
  inFlight = refresh(cred).finally(() => { inFlight = null; });
  return inFlight;
}

async function refresh(cred: MlCredentials): Promise<string> {
  const e = env();
  log.info({ ml_user_id: cred.ml_user_id }, "ml: renovando access token");
  const token = await postToken({
    grant_type: "refresh_token",
    client_id: e.ML_CLIENT_ID!,
    client_secret: e.ML_CLIENT_SECRET!,
    refresh_token: cred.refresh_token!,
  });
  await saveTokens(token, cred.updated_at);
  return token.access_token;
}

/** Troca o `code` do redirect por tokens (usado só pelo `npm run ml:auth`). */
export async function exchangeCode(code: string): Promise<TokenResponse> {
  const e = env();
  return postToken({
    grant_type: "authorization_code",
    client_id: e.ML_CLIENT_ID!,
    client_secret: e.ML_CLIENT_SECRET!,
    code,
    redirect_uri: e.ML_REDIRECT_URI!,
  });
}

async function postToken(params: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(new URL(OAUTH_PATH, env().ML_ENDPOINT), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(params),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`ML oauth ${params.grant_type} ${res.status}: ${text.slice(0, 500)}`);
  return JSON.parse(text) as TokenResponse;
}

/**
 * Grava os tokens. `expectedUpdatedAt` é o lock otimista: se outra renovação gravou antes,
 * o update não acha a linha e a nossa resposta é descartada — quem gravou primeiro venceu.
 */
export async function saveTokens(token: TokenResponse, expectedUpdatedAt?: string): Promise<void> {
  const tenantId = env().TENANT_ID;
  const row = {
    tenant_id: tenantId,
    ml_user_id: String(token.user_id),
    access_token: token.access_token,
    refresh_token: token.refresh_token,
    expires_at: new Date(Date.now() + token.expires_in * 1000).toISOString(),
    scopes: token.scope ?? null,
    updated_at: new Date().toISOString(),
  };

  if (expectedUpdatedAt) {
    const { data, error } = await db()
      .from("ml_credentials")
      .update(row)
      .eq("tenant_id", tenantId)
      .eq("updated_at", expectedUpdatedAt)
      .select("tenant_id");
    if (error) throw new Error(`ml_credentials update: ${error.message}`);
    if (!data?.length) log.warn("ml: renovação concorrente detectada; mantendo o token gravado pelo outro processo");
    return;
  }

  const { error } = await db().from("ml_credentials").upsert(row);
  if (error) throw new Error(`ml_credentials upsert: ${error.message}`);
}

/** URL de autorização para colar no navegador. */
export function authorizeUrl(state?: string): string {
  const e = env();
  const url = new URL("https://auth.mercadolivre.com.br/authorization");
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", e.ML_CLIENT_ID!);
  url.searchParams.set("redirect_uri", e.ML_REDIRECT_URI!);
  if (state) url.searchParams.set("state", state);
  return url.toString();
}
