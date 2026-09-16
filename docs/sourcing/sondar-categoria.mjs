/**
 * Sondagem de categoria — quantos produtos passam nos filtros, ANTES de comprometer a busca cheia.
 *
 * `/category` diz quantos produtos EXISTEM (barato: 1 token por 10 categorias). O que interessa é
 * quantos passam nos filtros, e isso só o `/query` responde — a 10 tokens de base + 1 por 100 ASINs
 * devolvidos. Pedindo `perPage: 50`, a conta fica em ~11 tokens e o `totalResults` já vem completo.
 *
 * A diferença entre os dois números é grande e não é intuitiva: Mobilidade tem 2.667 produtos na
 * categoria e 465 passando nos filtros — e, com o filtro de ofertas que existia até 15/09, eram 7.
 *
 * GRAVA a sondagem em `src_searches` SEM a lista de ASINs, de proposito: com `asins`, os 50 da
 * amostra entrariam em `v_src_asins_pendentes` e o bot iria detalhar produto que ninguem pediu.
 * O registro serve para nao re-sondar a mesma categoria com os mesmos filtros.
 *
 * Uso:  node docs/sourcing/sondar-categoria.mjs <id>:<nome> [<id>:<nome> ...]
 */
import crypto from 'crypto';
import { lerEnv, credenciaisSupabase } from './env.mjs';

const { env } = lerEnv();
const KEY = env.KEEPA_API_KEY;
if (!KEY) { console.error('sem KEEPA_API_KEY'); process.exit(1); }
let SB = null;
try { SB = credenciaisSupabase(); } catch { console.warn('aviso: sem Supabase, nao vou gravar a sondagem'); }

const FILTROS = {
  current_BUY_BOX_SHIPPING_gte: 5000,
  current_BUY_BOX_SHIPPING_lte: 150000,
  current_RATING_gte: 40,
  buyBoxStatsAmazon30_lte: 10,
  brand: ['✜generic', '✜generico', '✜genérico'],
  productType: ['0'],
};

const alvos = process.argv.slice(2).map(a => { const [id, ...n] = a.split(':'); return { id, nome: n.join(':') || id }; });
if (!alvos.length) { console.error('uso: node docs/sourcing/sondar-categoria.mjs <id>:<nome> ...'); process.exit(1); }

const dormir = ms => new Promise(r => setTimeout(r, ms));
const agora = () => new Date().toLocaleTimeString('pt-BR');

async function esperarSaldoPositivo() {
  for (;;) {
    const t = await (await fetch(`https://api.keepa.com/token?key=${KEY}`)).json();
    if (t.tokensLeft > 0) return t.tokensLeft;
    const faltam = Math.abs(t.tokensLeft) + 1;
    console.log(`[${agora()}] saldo ${t.tokensLeft} — dormindo ${faltam} min`);
    await dormir(Math.min(faltam, 12) * 60_000);
  }
}

console.log(`[${agora()}] sondando ${alvos.length} categorias (~11 tokens cada)\n`);
const resultado = [];
for (const cat of alvos) {
  await esperarSaldoPositivo();
  const selection = { ...FILTROS, categories_include: [Number(cat.id)], perPage: 50, page: 0 };
  const j = await (await fetch(`https://api.keepa.com/query?key=${KEY}&domain=12&selection=${encodeURIComponent(JSON.stringify(selection))}`)).json();
  if (j.error) { console.error(`[${agora()}] ${cat.nome}: ERRO ${JSON.stringify(j.error).slice(0, 120)}`); continue; }
  resultado.push({ ...cat, total: j.totalResults });
  console.log(`[${agora()}] ${String(j.totalResults).padStart(6)} passam nos filtros — ${cat.nome}  (-${j.tokensConsumed} tokens, restam ${j.tokensLeft})`);

  if (SB) {
    const r = await fetch(`${SB.url}/rest/v1/src_searches`, {
      method: 'POST', headers: { ...SB.headers, Prefer: 'return=minimal' },
      body: JSON.stringify([{
        tenant_id: SB.tenant, source: 'keepa', marketplace: 'amazon',
        category_id: String(cat.id), category_name: `SONDAGEM ${cat.nome}`,
        filtros: selection,
        filtros_hash: crypto.createHash('md5').update(JSON.stringify(selection)).digest('hex'),
        total_results: j.totalResults, returned: (j.asinList ?? []).length,
        asins: null,                       // de proposito: ver o cabecalho
        tokens_consumed: j.tokensConsumed, tokens_left: j.tokensLeft,
      }]),
    });
    if (!r.ok) console.warn(`  aviso: nao gravei a sondagem (${r.status})`);
  }
}

console.log(`\n[${agora()}] RESUMO`);
for (const r of resultado.sort((a, b) => b.total - a.total))
  console.log(`  ${String(r.total).padStart(6)}  ${r.nome}  (id ${r.id})`);
