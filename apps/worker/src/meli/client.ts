/**
 * Cliente da API do Mercado Livre.
 *
 * Bem mais simples que o da SP-API: sem relatórios assíncronos, sem SigV4 e com rate limit
 * generoso (~1500 req/min por vendedor). Aqui basta: Bearer token, limite de concorrência,
 * backoff em 429/5xx e uma renovação forçada no 401.
 *
 * Docs: https://developers.mercadolivre.com.br/
 */
import { env } from "../lib/env.js";
import { log } from "../lib/logger.js";
import { sleep } from "../lib/util.js";
import { getMlAccessToken, forceMlRefresh } from "./auth.js";

export interface MlRequest {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  path: string;                                                   // ex.: /orders/search
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  headers?: Record<string, string>;   // ex.: { "Api-Version": "2" } exigido pela API de Ads
  maxRetries?: number;
}

export class MlApiError extends Error {
  constructor(public status: number, public path: string, public body: string) {
    super(`ML ${path} ${status}: ${body.slice(0, 500)}`);
  }
}

// ---------- Limite de concorrência ----------
// O teto é por vendedor, não por endpoint; 8 chamadas simultâneas ficam bem longe dele
// e evitam estourar sockets no backfill de visitas (uma chamada por anúncio).
const MAX_CONCURRENT = 8;
let active = 0;
const queue: Array<() => void> = [];

async function acquire(): Promise<void> {
  if (active < MAX_CONCURRENT) { active++; return; }
  await new Promise<void>((resolve) => queue.push(resolve));
  active++;
}
function release(): void {
  active--;
  queue.shift()?.();
}

export async function mlRequest<T = unknown>(req: MlRequest): Promise<T> {
  const e = env();
  const url = new URL(req.path, e.ML_ENDPOINT);
  for (const [k, v] of Object.entries(req.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));

  const maxRetries = req.maxRetries ?? 6;
  await acquire();
  try {
    for (let attempt = 0; ; attempt++) {
      const token = await getMlAccessToken();
      const res = await fetch(url, {
        method: req.method ?? "GET",
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/json",
          ...(req.body ? { "content-type": "application/json" } : {}),
          "user-agent": "amz-dash/0.1 (canal ML)",
          ...req.headers,
        },
        body: req.body ? JSON.stringify(req.body) : undefined,
      });

      if (res.ok) return (res.status === 204 ? undefined : await res.json()) as T;

      const text = await res.text();

      // 401: token revogado ou expirado antes da hora → renova uma vez e repete.
      if (res.status === 401 && attempt === 0) {
        log.warn({ path: req.path }, "ml: 401, forçando renovação do token");
        await forceMlRefresh();
        continue;
      }

      const retriable = res.status === 429 || res.status >= 500;
      if (!retriable || attempt >= maxRetries) throw new MlApiError(res.status, req.path, text);

      const retryAfter = Number(res.headers.get("retry-after"));
      const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
        ? retryAfter * 1000
        : Math.min(30_000, 500 * 2 ** attempt) + Math.random() * 250;
      log.warn({ path: req.path, status: res.status, attempt, waitMs }, "ml: retry");
      await sleep(waitMs);
    }
  } finally {
    release();
  }
}

/** GET paginado por offset/limit. `pick` extrai o array da resposta. */
export async function* mlPaginate<T>(
  path: string,
  query: Record<string, string | number | boolean | undefined>,
  pick: (page: { results?: T[]; paging?: { total?: number } }) => T[],
  limit = 50,
): AsyncGenerator<T[]> {
  let offset = 0;
  for (;;) {
    const page = await mlRequest<{ results?: T[]; paging?: { total?: number; offset?: number } }>({
      path,
      query: { ...query, offset, limit },
    });
    const rows = pick(page);
    if (!rows.length) return;
    yield rows;
    offset += rows.length;
    const total = page.paging?.total;
    // O ML corta a paginação por offset em 10.000; acima disso é preciso estreitar a janela de datas.
    if ((total !== undefined && offset >= total) || offset >= 10_000) return;
  }
}
