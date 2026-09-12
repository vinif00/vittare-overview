/**
 * Autorização OAuth da Amazon Ads API (uma vez só).
 * Uso: npm run ads:auth   (precisa de ADS_CLIENT_ID e ADS_CLIENT_SECRET no .env)
 *
 * 1. Sobe um servidor local em http://localhost:8080/ads/callback (cadastre esta URL em
 *    "Allowed Return URLs" do Security Profile no developer.amazon.com).
 * 2. Imprime a URL de autorização — abra no navegador, faça login com a conta da loja.
 * 3. Recebe o `code`, troca por refresh token e lista os perfis (GET /v2/profiles).
 * Docs: https://advertising.amazon.com/API/docs/en-us/guides/get-started/create-authorization-grant
 */
import "dotenv/config";
import http from "node:http";

const clientId = process.env.ADS_CLIENT_ID, clientSecret = process.env.ADS_CLIENT_SECRET;
if (!clientId || !clientSecret || clientId === "PLACEHOLDER") {
  console.error("Preencha ADS_CLIENT_ID e ADS_CLIENT_SECRET no .env antes (Security Profile do developer.amazon.com).");
  process.exit(1);
}
const PORT = 8080;
const redirectUri = `http://localhost:${PORT}/ads/callback`;
const scope = "advertising::campaign_management";
// Brasil é atendido pelo endpoint NA
const adsEndpoint = process.env.ADS_ENDPOINT ?? "https://advertising-api.amazon.com";

const authUrl = `https://www.amazon.com/ap/oa?client_id=${encodeURIComponent(clientId)}&scope=${encodeURIComponent(scope)}&response_type=code&redirect_uri=${encodeURIComponent(redirectUri)}`;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  if (url.pathname !== "/ads/callback") { res.writeHead(404); return void res.end(); }
  const code = url.searchParams.get("code");
  if (!code) { res.writeHead(400); return void res.end("sem code na URL"); }
  try {
    const tokenRes = await fetch("https://api.amazon.com/auth/o2/token", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: clientId, client_secret: clientSecret }),
    });
    const tok = (await tokenRes.json()) as { access_token?: string; refresh_token?: string; error?: string; error_description?: string };
    if (!tok.refresh_token) throw new Error(`token: ${JSON.stringify(tok)}`);

    const profRes = await fetch(`${adsEndpoint}/v2/profiles`, {
      headers: { Authorization: `Bearer ${tok.access_token}`, "Amazon-Advertising-API-ClientId": clientId, "content-type": "application/json" },
    });
    const profiles = (await profRes.json()) as { profileId: number; countryCode: string; accountInfo?: { type?: string; name?: string; marketplaceStringId?: string } }[];

    console.log("\n=== COLE NO .env ===");
    console.log(`ADS_REFRESH_TOKEN=${tok.refresh_token}`);
    console.log("\n=== Perfis (use o profileId com countryCode BR) ===");
    for (const p of Array.isArray(profiles) ? profiles : []) console.log(`ADS_PROFILE_ID=${p.profileId}   # ${p.countryCode} ${p.accountInfo?.type ?? ""} ${p.accountInfo?.name ?? ""}`);
    if (!Array.isArray(profiles)) console.log("resposta inesperada de /v2/profiles:", JSON.stringify(profiles));

    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end("<h2>Autorizado. Volte ao terminal e copie as variáveis para o .env.</h2>");
  } catch (e) {
    console.error("Falha:", e);
    res.writeHead(500); res.end(String(e));
  } finally { setTimeout(() => process.exit(0), 500); }
});

server.listen(PORT, () => {
  console.log(`Aguardando callback em ${redirectUri}\n`);
  console.log("Abra esta URL no navegador e faça login com a conta da loja:\n");
  console.log(authUrl + "\n");
});
