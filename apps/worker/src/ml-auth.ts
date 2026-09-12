/**
 * `npm run ml:auth` — autorização OAuth do Mercado Livre (uma vez só).
 *
 * O ML não aceita `localhost` como redirect (exige https + domínio de verdade), então usamos o
 * domínio da Vercel — mas SEM depender de servidor nenhum: a troca do `code` por token é um POST
 * feito aqui. O navegador vai parar numa página 404 e é da barra de endereços que se copia a URL.
 *
 * Fluxo:
 *   1. abre/imprime a URL de autorização;
 *   2. você faz login no ML e autoriza;
 *   3. o navegador vai para <ML_REDIRECT_URI>?code=TG-xxxx (404 — esperado);
 *   4. cole a URL inteira aqui; os tokens vão para `ml_credentials`.
 *
 * O `code` vale poucos minutos e é de uso único. Se expirar, é só rodar de novo.
 */
import "dotenv/config";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { env, mlConfigured } from "./lib/env.js";
import { authorizeUrl, exchangeCode, saveTokens } from "./meli/auth.js";
import { mlRequest } from "./meli/client.js";

async function main() {
  if (!mlConfigured()) {
    throw new Error(
      "Faltam ML_CLIENT_ID, ML_CLIENT_SECRET ou ML_REDIRECT_URI no apps/worker/.env " +
      "(ver docs/PLANO_MERCADO_LIVRE.md §9).",
    );
  }
  const e = env();
  const url = authorizeUrl();

  console.log("\n1) Abra esta URL no navegador (logado na conta de vendedor):\n");
  console.log(`   ${url}\n`);
  console.log(`2) Autorize. O navegador vai parar em ${e.ML_REDIRECT_URI} com um 404 — é esperado.`);
  console.log("3) Copie a URL INTEIRA da barra de endereços e cole abaixo.\n");

  const rl = createInterface({ input: stdin, output: stdout });
  const answer = (await rl.question("URL (ou só o code): ")).trim();
  rl.close();

  const code = extractCode(answer);
  if (!code) throw new Error("Não encontrei o parâmetro `code` no que você colou.");

  const token = await exchangeCode(code);
  await saveTokens(token);

  const me = await mlRequest<{ id: number; nickname: string; site_id: string }>({ path: "/users/me" });
  console.log("\n✓ Autorizado e gravado em ml_credentials.");
  console.log(`   vendedor: ${me.nickname} (id ${me.id}, site ${me.site_id})`);
  console.log(`   access token expira em ${Math.round(token.expires_in / 3600)} h; o worker renova sozinho.`);
  console.log(`\nColoque no apps/worker/.env:  ML_USER_ID=${me.id}\n`);
}

function extractCode(input: string): string | null {
  if (input.startsWith("http")) {
    try { return new URL(input).searchParams.get("code"); } catch { return null; }
  }
  return input.includes("code=") ? new URLSearchParams(input.split("?").pop()).get("code") : input || null;
}

main().catch((err) => {
  console.error("\n✗", err instanceof Error ? err.message : err, "\n");
  process.exit(1);
});
