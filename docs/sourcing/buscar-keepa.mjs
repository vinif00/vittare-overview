/**
 * Varredura do Product Finder do Keepa — o `/query` do estágio 1 do PLANO_SOURCING.
 *
 * Devolve SÓ `asinList`, que é o barato (10 tokens + 1 por 100 ASINs devolvidos). O detalhe continua
 * vindo do export da UI do Keepa, que usa a cota do site (ver §"A estratégia que barateia tudo").
 *
 * Espera os tokens recarregarem sozinho: a conta repõe 1/min, bucket de 60. `/token` é de graça,
 * então dá para sondar o saldo à vontade. Erro de parâmetro também não consome token.
 *
 * Uso:  node docs/sourcing/buscar-keepa.mjs [--so <categoria>[,<categoria>]]
 * Saída: `src_searches` no Supabase. Só isso — o consumidor da lista é o bot de navegador, que lê
 * de `v_src_asins_pendentes`. Arquivo local não serve a ninguém e só cria duas fontes da verdade.
 */
import crypto from 'crypto';
import { lerEnv, credenciaisSupabase } from './env.mjs';

const { env } = lerEnv();
const KEY = env.KEEPA_API_KEY;
if (!KEY) { console.error('sem KEEPA_API_KEY no .env'); process.exit(1); }

// Gravar o histórico é melhor esforço: se o Supabase estiver fora do ar ou a 0037 não tiver sido
// aplicada, a varredura continua e os ASINs ainda vão para o .txt. Perder o registro é ruim;
// perder a varredura inteira, que custou token e tempo de recarga, é pior.
let SB = null;
try { SB = credenciaisSupabase(); } catch { console.warn('aviso: sem Supabase, nao vou gravar o historico'); }

async function registrar(cat, selection, j, erro) {
  if (!SB) return;
  const linha = {
    tenant_id: SB.tenant, source: 'keepa', marketplace: 'amazon',
    category_id: String(cat.id), category_name: cat.nome,
    filtros: selection,
    filtros_hash: crypto.createHash('md5').update(JSON.stringify(selection)).digest('hex'),
    total_results: j?.totalResults ?? null,
    returned: j?.asinList?.length ?? null,
    asins: j?.asinList ?? null,
    tokens_consumed: j?.tokensConsumed ?? null,
    tokens_left: j?.tokensLeft ?? null,
    erro: erro ?? null,
  };
  const r = await fetch(`${SB.url}/rest/v1/src_searches`,
    { method: 'POST', headers: { ...SB.headers, Prefer: 'return=minimal' }, body: JSON.stringify([linha]) });
  if (!r.ok) console.warn(`  aviso: nao gravei o historico (${r.status}) — a 0037 ja foi aplicada?`);
}

// Filtros vigentes — decisão do dono em 15/09. Sem teto de avaliações e SEM filtro de ofertas:
// o corte de "dá para revender?" passou a ser feito na análise, com `offer_count` do CSV na mão.
const FILTROS = {
  current_BUY_BOX_SHIPPING_gte: 5000,      // R$ 50,00 (centavos)
  current_BUY_BOX_SHIPPING_lte: 150000,    // R$ 1.500,00
  current_RATING_gte: 40,                  // 4,0 estrelas
  buyBoxStatsAmazon30_lte: 10,             // Amazon com <=10% da buy box
  brand: ['✜generic', '✜generico', '✜genérico'],
  productType: ['0'],
};

// Menores primeiro: entrega resultado cedo e deixa a mais cara para quando o bucket encheu.
const CATEGORIAS = [
  { nome: 'cuidados-bebes',      id: 16769358011, esperado: 43 },
  { nome: 'mobilidade',          id: 18364162011, esperado: 465 },
  { nome: 'acessibilidade',      id: 18364160011, esperado: 1171 },
  { nome: 'medicos-domesticos',  id: 18364161011, esperado: 2062 },
  { nome: 'mascaras-medicos',    id: 16769354011, esperado: 4998 },
];

const dormir = ms => new Promise(r => setTimeout(r, ms));
const agora = () => new Date().toLocaleTimeString('pt-BR');

async function saldo() {
  const r = await fetch(`https://api.keepa.com/token?key=${KEY}`);
  return r.json();
}

/**
 * Espera apenas o saldo ficar POSITIVO — não o custo cheio.
 *
 * A API do Keepa executa mesmo sem saldo suficiente e deixa o bucket negativo; a espera vem depois,
 * não antes. Exigir o custo cheio antes de disparar só atrasa: em 15/09 a última categoria (60
 * tokens) ficou 27 min parada com 33 no bucket, sendo que disparar na hora teria dado o mesmo
 * resultado 27 min mais cedo — a recarga corre igual, a diferença é só quando o dado chega.
 *
 * `/token` não custa nada, então pode sondar à vontade.
 */
async function esperarSaldoPositivo() {
  for (;;) {
    const t = await saldo();
    if (t.tokensLeft > 0) return t.tokensLeft;
    const faltam = Math.abs(t.tokensLeft) + 1;
    console.log(`[${agora()}] saldo ${t.tokensLeft} (negativo) — dormindo ${faltam} min`);
    await dormir(Math.min(faltam, 10) * 60_000);
  }
}

async function buscar(cat) {
  // `perPage` cobra pelo que VOLTA, não pelo que se pede — pedir de uma vez é mais barato que paginar,
  // porque cada página nova recobra os 10 tokens de base.
  const selection = { ...FILTROS, categories_include: [cat.id], perPage: 10000, page: 0 };
  const url = `https://api.keepa.com/query?key=${KEY}&domain=12&selection=${encodeURIComponent(JSON.stringify(selection))}`;
  const j = await (await fetch(url)).json();
  if (j.error) {
    await registrar(cat, selection, j, JSON.stringify(j.error).slice(0, 400));
    throw new Error(`${cat.nome}: ${JSON.stringify(j.error).slice(0, 200)}`);
  }
  await registrar(cat, selection, j, null);
  return j;
}

// `--so <nome>[,<nome>]` roda só as categorias nomeadas — evita repetir (e repagar) o que já
// entrou quando a varredura precisa ser retomada no meio.
const soArg = process.argv.find(a => a.startsWith('--so='))?.slice(5)
           ?? (process.argv.includes('--so') ? process.argv[process.argv.indexOf('--so') + 1] : null);
const alvo = soArg
  ? CATEGORIAS.filter(c => soArg.split(',').includes(c.nome))
  : CATEGORIAS;
if (!alvo.length) { console.error(`nenhuma categoria bate com "${soArg}". Validas: ${CATEGORIAS.map(c => c.nome).join(', ')}`); process.exit(1); }
const todos = new Set();

console.log(`[${agora()}] inicio — ${alvo.length} categorias, ~${alvo.reduce((a, c) => a + 10 + Math.ceil(c.esperado / 100), 0)} tokens no total`);

for (const cat of alvo) {
  const saldoAtual = await esperarSaldoPositivo();
  console.log(`[${agora()}] ${cat.nome}: disparando com saldo ${saldoAtual} (custo ~${10 + Math.ceil(cat.esperado / 100)}, pode ficar negativo)`);
  try {
    const j = await buscar(cat);
    const asins = j.asinList ?? [];
    asins.forEach(a => todos.add(a));
    const aviso = j.totalResults > asins.length ? `  ⚠️ totalResults ${j.totalResults} > devolvidos ${asins.length}` : '';
    console.log(`[${agora()}] ${cat.nome}: ${asins.length} ASINs (esperado ${cat.esperado}) — -${j.tokensConsumed} tokens, restam ${j.tokensLeft}${aviso}`);
    // Saldo negativo: a API executou e ficou devendo. Esperar |tokensLeft| minutos, como manda o plano.
    // Dormir pelo saldo negativo só faz sentido se ainda houver categoria pela frente. Na última,
    // dormir seria segurar o processo sem entregar nada.
    const ultima = alvo.indexOf(cat) === alvo.length - 1;
    if (j.tokensLeft < 0 && !ultima) {
      console.log(`[${agora()}] saldo ${j.tokensLeft}, dormindo ${Math.abs(j.tokensLeft)} min ate a proxima`);
      await dormir(Math.abs(j.tokensLeft) * 60_000);
    }
  } catch (e) {
    console.error(`[${agora()}] ${cat.nome} FALHOU: ${e.message}`);
  }
}

console.log(`\n[${agora()}] FIM — ${todos.size} ASINs unicos gravados em src_searches.`);
console.log('O bot de navegador pega dali por v_src_asins_pendentes; nao ha arquivo a entregar.');
