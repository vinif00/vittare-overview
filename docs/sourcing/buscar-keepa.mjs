/**
 * Varredura do Product Finder do Keepa — o `/query` do estágio 1 do PLANO_SOURCING.
 *
 * Devolve SÓ `asinList`, que é o barato (10 tokens + 1 por 100 ASINs devolvidos). O detalhe
 * continua vindo do export da UI do Keepa, lido pelo bot a partir de `v_src_asins_pendentes`.
 *
 * ---------------------------------------------------------------------------------------------
 * DUAS REGRAS DECIDEM O PLANO, e as duas vieram de medição, não de intuição:
 *
 * 1. SOBE ENQUANTO COUBER. Se o pai cabe em 25.000 produtos brutos, lê o pai e ignora os filhos.
 *    O `/query` trunca EM SILÊNCIO acima de 10.000 ASINs devolvidos, e 25.000 × 31% (a maior taxa
 *    de aprovação já medida) = 7.750, com folga. Ler o pai traz os mesmos ASINs que ler os filhos
 *    (medido em Moda › Feminino: 7.053 contra 7.073, 0,3% de diferença) pagando uma base de 10
 *    tokens em vez de N.
 *
 * 2. EMPACOTA O QUE SOBROU. `categories_include` aceita até 50 ids e combina com OU — conferido em
 *    16/09: Cuidados com Bebês (43) + Mobilidade (465) numa chamada devolveram 490, a união. Então
 *    as categorias pequenas que sobraram do passo 1 (porque o pai delas é grande demais) viajam
 *    juntas, respeitando o mesmo teto de 25.000 produtos SOMADOS.
 *
 * O pacote é montado dentro do mesmo nó 2 (`Casa › Móveis`, `Casa › Banho`). Misturar tudo sairia
 * 0,6 dia mais barato e impediria varrer nicho a nicho — decisão do dono em 16/09 pelo nicho.
 *
 * Efeito medido na seleção de 2.037 categorias: 2.037 buscas / 33,9 dias → 433 buscas / 22,0 dias,
 * com os mesmos ASINs.
 * ---------------------------------------------------------------------------------------------
 *
 * Uso:
 *   node docs/sourcing/buscar-keepa.mjs --ramos "Saúde e Bem-Estar,Bebês,Pet Shop" --plano
 *   node docs/sourcing/buscar-keepa.mjs --ramos "Saúde e Bem-Estar,Bebês,Pet Shop"
 *
 * `--plano` só imprime o que seria feito e não gasta um token. Rode sempre antes.
 */
import crypto from 'crypto';
import { lerEnv, credenciaisSupabase } from './env.mjs';

const { env } = lerEnv();
const KEY = env.KEEPA_API_KEY;
if (!KEY) { console.error('sem KEEPA_API_KEY no .env'); process.exit(1); }
const SB = credenciaisSupabase();

const arg = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };
const RAMOS = (arg('--ramos', '') || '').split(',').map(s => s.trim()).filter(Boolean);
const MAX_TOKENS = Number(arg('--max-tokens', 100000));

// `--excluir "Medicamentos e Remédios;Vitaminas"` tira ramos inteiros da varredura, casando pelo
// NOME de qualquer nó no caminho da categoria. Separador é `;` e não `,` porque nome de categoria
// tem vírgula ("Vitaminas, Minerais e Suplementos") — e o dono varrer um ramo que não pediu é pior
// do que o script recusar um argumento mal formado.
const EXCLUIR = (arg('--excluir', '') || '').split(';').map(s => s.trim()).filter(Boolean);
const SO_PLANO = process.argv.includes('--plano');
if (!RAMOS.length) { console.error('faltou --ramos "Saúde e Bem-Estar,Bebês"'); process.exit(1); }

const CORTE = 25000;   // produtos brutos: acima disto, desce para os filhos
const TETO_IDS = 50;   // limite do proprio categories_include
const TAXA = 0.31;     // taxa de aprovacao pessimista, para estimar

// Filtros vigentes — decisão do dono em 15/09. Sem teto de avaliações e SEM filtro de ofertas:
// o corte de "dá para revender?" é feito depois, na análise, com `offer_count` do CSV na mão.
const FILTROS = {
  current_BUY_BOX_SHIPPING_gte: 5000,      // R$ 50,00 (centavos)
  current_BUY_BOX_SHIPPING_lte: 150000,    // R$ 1.500,00
  current_RATING_gte: 40,                  // 4,0 estrelas
  buyBoxStatsAmazon30_lte: 10,             // Amazon com <=10% da buy box
  brand: ['✜generic', '✜generico', '✜genérico'],
  productType: ['0'],
};

const dormir = ms => new Promise(r => setTimeout(r, ms));
const agora = () => new Date().toLocaleTimeString('pt-BR');
const br = n => n.toLocaleString('pt-BR');

// ---------- a árvore ----------

async function arvore() {
  const todas = [];
  for (let off = 0; ; off += 1000) {
    const r = await fetch(`${SB.url}/rest/v1/src_categories?select=category_id,name,parent_id,depth,product_count,children_ids&order=category_id&limit=1000&offset=${off}`,
      { headers: SB.headers });
    const p = await r.json();
    if (!Array.isArray(p)) throw new Error(JSON.stringify(p).slice(0, 200));
    todas.push(...p);
    if (p.length < 1000) break;
  }
  return todas;
}

const todas = await arvore();
const porId = new Map(todas.map(c => [c.category_id, c]));

// A árvore da Amazon BR tem um nó intermediário chamado literalmente "Categorias" entre a raiz e
// as subcategorias. Ele não é categoria: os filhos dele sobem um nível e ele some da navegação.
const filhos = c => (c.children_ids ?? []).map(i => porId.get(i)).filter(Boolean)
  .flatMap(f => f.name === 'Categorias' ? filhos(f) : [f]);
const cadeia = c => { const p = []; let n = c, g = 0; while (n && g++ < 12) { if (n.name !== 'Categorias') p.unshift(n); n = porId.get(n.parent_id); } return p; };
const caminho = c => cadeia(c).map(x => x.name).join(' › ');
const no2 = c => cadeia(c).slice(0, 2).map(x => x.name).join(' › ');

// ---------- o plano ----------

// Compara sem acento e sem caixa. O nome da raiz vem da linha de comando, e passar "Saúde e
// Bem-Estar" por aí é pedir problema: o PowerShell manda o acento em latin1 e o script recebia
// "SaÃºde". Exigir o acento certo não protege de nada — só quebra.
const chave = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

function planoDe(nomeRaiz) {
  const raiz = todas.find(c => c.depth === 1 && chave(c.name) === chave(nomeRaiz));
  if (!raiz) {
    const validas = todas.filter(c => c.depth === 1).map(c => c.name).sort().join(', ');
    throw new Error(`raiz "${nomeRaiz}" nao existe.\nValidas: ${validas}`);
  }

  // 1. fronteira: desce só onde o nó passaria de CORTE produtos e tem filho mapeado
  const fronteira = [];
  const desce = c => {
    // o corte é na descida, não no fim: excluir um nó tira a subárvore dele junto
    if (EXCLUIR.some(x => chave(c.name) === chave(x))) return;
    const f = filhos(c);
    if (!f.length || (c.product_count ?? 0) <= CORTE) { fronteira.push(c); return; }
    f.forEach(desce);
  };
  desce(raiz);

  // 2. as que não cabem com ninguém vão sozinhas; o resto viaja em pacote, dentro do nó 2
  const sozinhas = fronteira.filter(c => (c.product_count ?? 0) > CORTE);
  const pequenas = fronteira.filter(c => (c.product_count ?? 0) <= CORTE)
    .sort((a, b) => (b.product_count ?? 0) - (a.product_count ?? 0));   // maiores primeiro: empacota melhor

  const pacotes = [];
  for (const c of pequenas) {
    const k = no2(c);
    const cabe = pacotes.find(p => p.grupo === k
      && p.cats.length < TETO_IDS
      && p.produtos + (c.product_count ?? 0) <= CORTE);
    if (cabe) { cabe.cats.push(c); cabe.produtos += c.product_count ?? 0; }
    else pacotes.push({ grupo: k, cats: [c], produtos: c.product_count ?? 0 });
  }

  return [
    ...sozinhas.map(c => ({ raiz: nomeRaiz, grupo: no2(c), cats: [c], produtos: c.product_count ?? 0, sozinha: true })),
    ...pacotes.map(p => ({ raiz: nomeRaiz, ...p, sozinha: false })),
  ];
}

const custo = b => 10 + Math.ceil(Math.min(Math.ceil(b.produtos * TAXA), 10000) / 100);
const buscas = RAMOS.flatMap(planoDe);

console.log(`[${agora()}] plano: ${buscas.length} buscas cobrindo ${buscas.reduce((s, b) => s + b.cats.length, 0)} categorias`);
for (const r of RAMOS) {
  const b = buscas.filter(x => x.raiz === r);
  const t = b.reduce((s, x) => s + custo(x), 0);
  const a = b.reduce((s, x) => s + Math.min(Math.ceil(x.produtos * TAXA), 10000), 0);
  console.log(`  ${r.padEnd(24)} ${String(b.length).padStart(3)} buscas  ${String(b.reduce((s, x) => s + x.cats.length, 0)).padStart(4)} categorias  ~${String(t).padStart(5)} tokens  ~${br(a).padStart(9)} ASINs`);
}
const TOTAL = buscas.reduce((s, b) => s + custo(b), 0);
console.log(`  ${''.padEnd(24)} TOTAL ~${TOTAL} tokens = ~${(TOTAL / 1440).toFixed(1)} dias de recarga\n`);

if (SO_PLANO) {
  for (const b of buscas) {
    const rot = b.cats.length === 1 ? caminho(b.cats[0]) : `${b.grupo} — pacote de ${b.cats.length}`;
    console.log(`  ${String(custo(b)).padStart(4)} tk  ${br(b.produtos).padStart(7)} prod  ${rot}`);
  }
  console.log('\n(--plano: nada foi gasto)');
  process.exit(0);
}

// ---------- execução ----------

/**
 * O `selection` exato mandado ao Keepa — uma função só, porque ele é usado em três lugares
 * (disparo, `filtros` do histórico e `filtros_hash` da retomada) e duas construções diferentes do
 * mesmo objeto gerariam hashes diferentes, quebrando a retomada em silêncio.
 *
 * `perPage` cobra pelo que VOLTA, não pelo que se pede — pedir tudo de uma vez é mais barato que
 * paginar, porque cada página nova recobra os 10 tokens de base.
 */
const selecaoDe = b => ({
  ...FILTROS,
  categories_include: b.cats.map(c => Number(c.category_id)),
  perPage: 10000, page: 0,
});

let saldo = null;

/**
 * Espera apenas o saldo ficar POSITIVO — não o custo cheio.
 *
 * A API executa mesmo sem saldo suficiente e deixa o bucket negativo; a espera vem depois, não
 * antes. Exigir o custo cheio só atrasa: a recarga corre igual, a diferença é quando o dado chega.
 * Mas com saldo ZERO a chamada sai e devolve lista VAZIA sem `error` — por isso "positivo", não
 * "não-negativo". Foi o erro de 15/09.
 */
async function esperarSaldo() {
  for (;;) {
    if (saldo !== null && saldo > 0) return saldo;
    const t = await (await fetch(`https://api.keepa.com/token?key=${KEY}`)).json();
    saldo = t.tokensLeft;
    if (saldo > 0) return saldo;
    const min = Math.min(Math.abs(saldo) + 1, 10);
    console.log(`[${agora()}] saldo ${saldo} — dormindo ${min} min`);
    await dormir(min * 60_000);
  }
}

// `category_ids` nasce na 0048. Se ela ainda não foi aplicada, grava sem a coluna em vez de perder
// a busca inteira — o token já foi gasto, o histórico é o que dá para salvar.
let temCategoryIds = true;
{
  const r = await fetch(`${SB.url}/rest/v1/src_searches?select=category_ids&limit=1`, { headers: SB.headers });
  if (!r.ok) { temCategoryIds = false; console.warn('aviso: src_searches sem `category_ids` — aplique a 0048 para o historico ficar completo'); }
}

/**
 * Retomada: pula o que já foi feito com ESTE mesmo filtro.
 *
 * Uma varredura de 2.757 tokens leva ~2 dias de recarga e vai ser interrompida — em 16/09 dois
 * processos em background morreram justamente durante as esperas longas. Sem isto, rodar de novo
 * repagaria tudo desde o começo.
 *
 * A chave é o `filtros_hash`, que cobre os filtros E a lista de categorias do pacote: mudar
 * qualquer um dos dois gera hash novo e a busca roda de novo, que é o certo — filtro diferente
 * traz produto diferente.
 */
const jaFeitas = new Set();
{
  for (let off = 0; ; off += 1000) {
    const r = await fetch(`${SB.url}/rest/v1/src_searches?select=filtros_hash&asins=not.is.null&limit=1000&offset=${off}`,
      { headers: SB.headers });
    const p = await r.json();
    if (!Array.isArray(p)) break;
    for (const s of p) jaFeitas.add(s.filtros_hash);
    if (p.length < 1000) break;
  }
}
const hashDe = b => crypto.createHash('md5').update(JSON.stringify(selecaoDe(b))).digest('hex');

async function registrar(b, selection, j, erro) {
  const linha = {
    tenant_id: SB.tenant, source: 'keepa', marketplace: 'amazon',
    // pacote não tem "a" categoria: `category_id` fica nula e quem responde é `category_ids`.
    // Uma categoria sozinha na chamada grava o id, mesmo que esteja sozinha só por ser pequena —
    // é o que faz `passam_nos_filtros` da view valer para ela.
    category_id: b.cats.length === 1 ? String(b.cats[0].category_id) : null,
    category_name: b.cats.length === 1 ? caminho(b.cats[0]) : `${b.grupo} — pacote de ${b.cats.length}`,
    filtros: selection,
    filtros_hash: crypto.createHash('md5').update(JSON.stringify(selection)).digest('hex'),
    total_results: j?.totalResults ?? null,
    returned: j?.asinList?.length ?? null,
    asins: j?.asinList ?? null,
    tokens_consumed: j?.tokensConsumed ?? null,
    tokens_left: j?.tokensLeft ?? null,
    erro: erro ?? null,
  };
  if (temCategoryIds) linha.category_ids = b.cats.map(c => String(c.category_id));
  const r = await fetch(`${SB.url}/rest/v1/src_searches`,
    { method: 'POST', headers: { ...SB.headers, Prefer: 'return=minimal' }, body: JSON.stringify([linha]) });
  if (!r.ok) console.warn(`  aviso: nao gravei o historico (${r.status}) ${(await r.text()).slice(0, 200)}`);
}

async function disparar(b) {
  const selection = selecaoDe(b);
  const url = `https://api.keepa.com/query?key=${KEY}&domain=12&selection=${encodeURIComponent(JSON.stringify(selection))}`;
  const j = await (await fetch(url)).json();
  if (typeof j.tokensLeft === 'number') saldo = j.tokensLeft;
  if (j.error) {
    await registrar(b, selection, j, JSON.stringify(j.error).slice(0, 400));
    throw new Error(JSON.stringify(j.error).slice(0, 200));
  }
  await registrar(b, selection, j, null);
  return j;
}

const achados = new Set();
let gasto = 0, feitas = 0, puladas = 0;

for (const b of buscas) {
  if (gasto >= MAX_TOKENS) { console.log(`\n[${agora()}] teto de ${MAX_TOKENS} tokens — rode de novo para continuar`); break; }
  const rot = b.cats.length === 1 ? caminho(b.cats[0]) : `${b.grupo} (${b.cats.length} cats)`;
  if (jaFeitas.has(hashDe(b))) {
    puladas++; feitas++;
    console.log(`[${agora()}] ${String(feitas).padStart(3)}/${buscas.length}  ja feita, pulando        ${rot}`);
    continue;
  }
  await esperarSaldo();
  try {
    const j = await disparar(b);
    const asins = j.asinList ?? [];
    asins.forEach(a => achados.add(a));
    gasto += j.tokensConsumed ?? 0;
    feitas++;
    // `totalResults > returned` é o truncamento silencioso: o Keepa achou mais do que devolveu.
    const aviso = j.totalResults > asins.length ? `  ⚠️ TRUNCOU: ${br(j.totalResults)} achados, ${br(asins.length)} devolvidos` : '';
    console.log(`[${agora()}] ${String(feitas).padStart(3)}/${buscas.length} ${br(asins.length).padStart(6)} ASINs  -${j.tokensConsumed} tk  saldo ${j.tokensLeft}  ${rot}${aviso}`);
  } catch (e) {
    console.error(`[${agora()}] FALHOU ${rot}: ${e.message}`);
  }
}

console.log(`\n[${agora()}] FIM — ${feitas}/${buscas.length} buscas (${puladas} ja estavam feitas), ${br(achados.size)} ASINs unicos, ${gasto} tokens.`);
console.log('O bot pega a fila em v_src_asins_pendentes; nao ha arquivo a entregar.');
