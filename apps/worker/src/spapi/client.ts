/**
 * Cliente mínimo da Selling Partner API.
 * - Auth: Login With Amazon (LWA) via refresh token. Desde 2023 não é necessário AWS SigV4.
 * - Rate limit: token bucket por operação, alimentado pelos limites documentados
 *   e ajustado pelo header `x-amzn-RateLimit-Limit` quando presente.
 * - Retry: backoff exponencial em 429/500/502/503/504.
 *
 * Docs: https://developer-docs.amazon.com/sp-api/
 */
import { env } from "../lib/env.js";
import { log } from "../lib/logger.js";
import { sleep } from "../lib/util.js";

// ---------- LWA ----------
let accessToken: { token: string; expiresAt: number } | null = null;

export async function getAccessToken(): Promise<string> {
  if (accessToken && accessToken.expiresAt - Date.now() > 60_000) return accessToken.token;
  const e = env();
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: e.SPAPI_REFRESH_TOKEN,
    client_id: e.LWA_CLIENT_ID,
    client_secret: e.LWA_CLIENT_SECRET,
  });
  const res = await fetch("https://api.amazon.com/auth/o2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) throw new Error(`LWA token error ${res.status}: ${await res.text()}`);
  const json = (await res.json()) as { access_token: string; expires_in: number };
  accessToken = { token: json.access_token, expiresAt: Date.now() + json.expires_in * 1000 };
  return accessToken.token;
}

// ---------- Rate limiter (token bucket) ----------
// Limites padrão (req/s, burst) — fonte: docs de cada operação. Ajuste se a Amazon devolver header diferente.
const DEFAULT_LIMITS: Record<string, { rate: number; burst: number }> = {
  getOrders: { rate: 0.0167, burst: 20 },
  getOrderItems: { rate: 0.5, burst: 30 },
  listFinancialEvents: { rate: 0.5, burst: 30 },
  listFinancialEventGroups: { rate: 0.5, burst: 10 },
  createReport: { rate: 0.0167, burst: 15 },
  getReport: { rate: 2, burst: 15 },
  getReportDocument: { rate: 0.0167, burst: 15 },
  getMyFeesEstimateForSKU: { rate: 1, burst: 2 },
  getMyFeesEstimates: { rate: 0.5, burst: 1 },
  getInventorySummaries: { rate: 2, burst: 2 },
  getItemOffersBatch: { rate: 0.1, burst: 1 },
  getCompetitiveSummary: { rate: 0.033, burst: 1 },
  getFeaturedOfferExpectedPriceBatch: { rate: 0.033, burst: 1 },
  getListingsItem: { rate: 5, burst: 10 },
  patchListingsItem: { rate: 5, burst: 5 },
  getCatalogItem: { rate: 2, burst: 2 },
  searchCatalogItems: { rate: 2, burst: 2 },
  default: { rate: 0.5, burst: 5 },
};

class Bucket {
  tokens: number;
  last = Date.now();
  constructor(public rate: number, public burst: number) { this.tokens = burst; }
  async take() {
    for (;;) {
      const now = Date.now();
      this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.rate);
      this.last = now;
      if (this.tokens >= 1) { this.tokens -= 1; return; }
      await sleep(Math.ceil(((1 - this.tokens) / this.rate) * 1000));
    }
  }
}
const buckets = new Map<string, Bucket>();
function bucket(op: string) {
  if (!buckets.has(op)) {
    const l = DEFAULT_LIMITS[op] ?? DEFAULT_LIMITS.default;
    buckets.set(op, new Bucket(l.rate, l.burst));
  }
  return buckets.get(op)!;
}

// ---------- Request ----------
export interface SpRequest {
  op: string;                 // nome da operação (para rate limit / logs)
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;               // ex.: /orders/v0/orders
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  maxRetries?: number;
}

export class SpApiError extends Error {
  constructor(public status: number, public op: string, public body: string) {
    super(`SP-API ${op} ${status}: ${body.slice(0, 500)}`);
  }
}

export async function spRequest<T = unknown>(req: SpRequest): Promise<T> {
  const e = env();
  const url = new URL(req.path, e.SPAPI_ENDPOINT);
  for (const [k, v] of Object.entries(req.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));

  const maxRetries = req.maxRetries ?? 10;
  for (let attempt = 0; ; attempt++) {
    await bucket(req.op).take();
    const token = await getAccessToken();
    const res = await fetch(url, {
      method: req.method ?? "GET",
      headers: {
        "x-amz-access-token": token,
        "content-type": "application/json",
        "user-agent": "amz-dash/0.1 (Language=TypeScript)",
      },
      body: req.body ? JSON.stringify(req.body) : undefined,
    });

    // Ajusta o bucket com o limite real informado pela Amazon
    const hdr = res.headers.get("x-amzn-ratelimit-limit");
    if (hdr) { const r = parseFloat(hdr); if (Number.isFinite(r) && r > 0) bucket(req.op).rate = r; }

    if (res.ok) return (await res.json()) as T;

    const text = await res.text();
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= maxRetries) throw new SpApiError(res.status, req.op, text);

    // 429 (QuotaExceeded): a cota recarrega a `rate` req/s — esperar ao menos um "token" inteiro,
    // senão ops lentas (getOrders/createReport ≈ 1/min) esgotam as tentativas em ~1 minuto.
    const minFor429 = res.status === 429 ? Math.ceil(1000 / bucket(req.op).rate) : 0;
    const wait = Math.max(minFor429, Math.min(120_000, 1000 * 2 ** attempt)) + Math.random() * 500;
    log.warn({ op: req.op, status: res.status, attempt, wait }, "retrying");
    await sleep(wait);
  }
}

export function marketplaceId() { return env().SPAPI_MARKETPLACE_ID; }
