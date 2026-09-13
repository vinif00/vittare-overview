// TEMPORÁRIO: espera o build novo aparecer na Vercel. Apagar depois.
import { sleep } from "./lib/util.js";
const URL_ = "https://vittare-overview-web.vercel.app/login";
async function marcador(): Promise<string> {
  const r = await fetch(URL_, { cache: "no-store" });
  const html = await r.text();
  const ids = [...html.matchAll(/\/_next\/static\/([^/"]+)\//g)].map((m) => m[1]);
  const chunks = [...html.matchAll(/chunks\/([a-zA-Z0-9._-]+)\.js/g)].map((m) => m[1]).sort().join(",");
  return `${[...new Set(ids)].filter((x) => x !== "chunks" && x !== "css" && x !== "media").join("|")} :: ${chunks}`;
}
async function main() {
  const inicial = await marcador();
  console.log("build servido agora:", inicial.slice(0, 120));
  for (let i = 0; i < 10; i++) {
    await sleep(20_000);
    const agora = await marcador();
    if (agora !== inicial) { console.log(`\n✔ build NOVO no ar após ${(i + 1) * 20}s:`, agora.slice(0, 120)); return; }
    process.stdout.write(`\r   ainda o mesmo build… ${(i + 1) * 20}s   `);
  }
  console.log("\n(sem mudança em 200s — pode ser que o build ainda esteja rodando, ou que o /login não tenha mudado)");
}
main().catch((e) => { console.error(e); process.exit(1); });
