/**
 * Mapeia a árvore de categorias da Amazon BR para `src_categories` (migration 0044).
 *
 * `/category` custa **1 token por chamada, até 10 ids** — barato perto do `/query` (10 + 1 por 100
 * ASINs). E devolve muito mais que a contagem: `soldByAmazonPercent`, `avgOfferCountNew`,
 * `sellerCount`, `brandCount`, `topBrands`. É com isso que se escolhe onde varrer, antes de gastar
 * token de verdade.
 *
 * RETOMÁVEL, e isso não é luxo: o bucket é de 60 tokens a 1/min, então um mapeamento grande leva
 * horas e vai ser interrompido. `explorado` marca quem já teve os filhos buscados; rodar de novo
 * continua de onde parou e nunca repaga o que já veio.
 *
 * CONFERE O SALDO ANTES DE CADA CHAMADA, não antes do lote. Foi o erro de 15/09: a função checava
 * uma vez no início e fazia várias chamadas em sequência; a primeira consumiu o último token e a
 * segunda saiu com zero — devolvendo lista VAZIA, sem `error`. Chamada sem saldo não avisa que
 * falhou, só não traz nada.
 *
 * Uso:
 *   node docs/sourcing/mapear-categorias.mjs --profundidade 3        # raízes até o nível 3
 *   node docs/sourcing/mapear-categorias.mjs --profundidade 3 --max-tokens 40
 */
import { lerEnv, credenciaisSupabase } from './env.mjs';

const { env } = lerEnv();
const KEY = env.KEEPA_API_KEY;
if (!KEY) { console.error('sem KEEPA_API_KEY'); process.exit(1); }
const SB = credenciaisSupabase();

const arg = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };
const PROF = Number(arg('--profundidade', 3));
const MAX = Number(arg('--max-tokens', 500));

// `--exceto "Livros,Jardim e Piscina"` pula ramos inteiros pela RAIZ. Livros sozinho tem 467 nós de
// nível 4 — mais que Brinquedos + Ferramentas + Casa + Bebês somados, e não interessa.
const EXCETO = (arg('--exceto', '') || '').split(',').map(x => x.trim()).filter(Boolean);

// `--min-produtos 20000` só desce em categoria grande. Medido no nível 3 em 15/09: descer o nível 4
// inteiro custava 256 tokens; com corte em 20 mil, 111 — economia de 57%. E NENHUMA das 242
// categorias deixadas de fora precisaria fatiar por preço, ou seja, o detalhe delas não mudaria
// decisão alguma: cabem todas numa busca só. A partir de 50 mil o corte passa a doer (26 ficariam
// sem o detalhe de que precisariam). O filtro vale para o nível que estiver sendo expandido.
const MIN_PROD = Number(arg('--min-produtos', 0));

const dormir = ms => new Promise(r => setTimeout(r, ms));
const agora = () => new Date().toLocaleTimeString('pt-BR');
let gasto = 0;
let saldo = null;   // saldo corrente, vindo do `tokensLeft` de cada resposta

async function saldoPositivo() {
  // O `/token` tem ATRASO. Em 15/09, 6 chamadas em 3 segundos esgotaram o bucket enquanto ele
  // ainda reportava saldo positivo — a chamada seguinte saiu com zero e devolveu lista vazia.
  // Por isso o saldo corrente vem do `tokensLeft` que toda resposta traz, e o `/token` só é
  // consultado quando nao ha saldo conhecido ou depois de dormir.
  while (saldo === null || saldo <= 0) {
    if (saldo !== null && saldo <= 0) {
      const min = Math.min(Math.abs(saldo) + 1, 10);
      console.log(`[${agora()}] saldo ${saldo} — dormindo ${min} min`);
      await dormir(min * 60_000);
    }
    saldo = (await (await fetch(`https://api.keepa.com/token?key=${KEY}`)).json()).tokensLeft;
  }
  return saldo;
}

/** Uma chamada = até 10 ids = 1 token. */
async function buscar(ids) {
  await saldoPositivo();
  const j = await (await fetch(
    `https://api.keepa.com/category?key=${KEY}&domain=12&category=${ids.join(',')}&parents=0`)).json();
  if (j.error) throw new Error(JSON.stringify(j.error).slice(0, 200));
  gasto += j.tokensConsumed ?? 0;
  if (typeof j.tokensLeft === 'number') saldo = j.tokensLeft;   // autoritativo, sem atraso
  const cats = Object.values(j.categories ?? {});
  // Lista vazia com ids válidos é o sintoma de chamada sem saldo — não silenciar.
  if (!cats.length) throw new Error(`devolveu vazio para ${ids.length} ids (saldo ${j.tokensLeft})`);
  return cats;
}

const cent = v => (v == null || v < 0 ? null : v / 100);
const num = v => (v == null || v < 0 ? null : v);

function linha(c, depth) {
  return {
    tenant_id: SB.tenant, category_id: String(c.catId), domain_id: c.domainId,
    name: c.name, context_free_name: c.contextFreeName,
    parent_id: c.parent ? String(c.parent) : null, depth,
    children_ids: (c.children ?? []).map(String),
    product_count: num(c.productCount), brand_count: num(c.brandCount), seller_count: num(c.sellerCount),
    avg_buy_box: cent(c.avgBuyBox), avg_buy_box_90: cent(c.avgBuyBox90),
    avg_buy_box_365: cent(c.avgBuyBox365), avg_buy_box_deviation: cent(c.avgBuyBoxDeviation),
    avg_offer_count_new: num(c.avgOfferCountNew), avg_offer_count_used: num(c.avgOfferCountUsed),
    sold_by_amazon_pct: num(c.soldByAmazonPercent), is_fba_pct: num(c.isFBAPercent),
    has_coupon_pct: num(c.hasCouponPercent),
    avg_rating: num(c.avgRating), avg_review_count: num(c.avgReviewCount),
    avg_delta_pct_30_amazon: num(c.avgDeltaPercent30Amazon), avg_delta_pct_30_buybox: num(c.avgDeltaPercent30BuyBox),
    avg_delta_pct_90_amazon: num(c.avgDeltaPercent90Amazon), avg_delta_pct_90_buybox: num(c.avgDeltaPercent90BuyBox),
    highest_rank: num(c.highestRank), lowest_rank: num(c.lowestRank),
    top_brands: (c.topBrands ?? []).map(String), top_sellers: (c.topSellers ?? []).map(String),
    related_seller_names: (c.relatedSellerNames ?? []).map(String),
    is_browse_node: c.isBrowseNode ?? null, website_display_group: c.websiteDisplayGroup ?? null,
    explorado: false, synced_at: new Date().toISOString(),
  };
}

async function gravar(linhas) {
  if (!linhas.length) return;
  const chaves = [...new Set(linhas.flatMap(Object.keys))];
  const corpo = linhas.map(l => Object.fromEntries(chaves.map(k => [k, l[k] ?? null])));
  const r = await fetch(`${SB.url}/rest/v1/src_categories?on_conflict=tenant_id,category_id`, {
    method: 'POST', headers: { ...SB.headers, Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify(corpo),
  });
  if (!r.ok) throw new Error(`gravar: ${r.status} ${(await r.text()).slice(0, 300)}`);
}

async function marcarExplorado(ids) {
  if (!ids.length) return;
  const r = await fetch(`${SB.url}/rest/v1/src_categories?tenant_id=eq.${SB.tenant}&category_id=in.(${ids.map(i => `"${i}"`).join(',')})`,
    { method: 'PATCH', headers: { ...SB.headers, Prefer: 'return=minimal' }, body: JSON.stringify({ explorado: true }) });
  if (!r.ok) console.warn(`  aviso: nao marquei explorado (${r.status})`);
}

async function jaTemos() {
  const vistos = new Map();
  for (let de = 0; ; de += 1000) {
    const r = await fetch(`${SB.url}/rest/v1/src_categories?select=category_id,depth,children_ids,explorado`,
      { headers: { ...SB.headers, Range: `${de}-${de + 999}` } });
    const j = await r.json();
    if (!Array.isArray(j)) throw new Error(JSON.stringify(j).slice(0, 200));
    for (const c of j) vistos.set(c.category_id, c);
    if (j.length < 1000) break;
  }
  return vistos;
}

/** Um campo por categoria, paginado. Usado pelos filtros de `--exceto` e `--min-produtos`. */
async function mapaDe(recurso, campo) {
  const m = new Map();
  for (let de = 0; ; de += 1000) {
    const r = await fetch(`${SB.url}/rest/v1/${recurso}?select=category_id,${campo}`,
      { headers: { ...SB.headers, Range: `${de}-${de + 999}` } });
    const j = await r.json();
    if (!Array.isArray(j)) break;
    for (const c of j) m.set(c.category_id, c[campo]);
    if (j.length < 1000) break;
  }
  return m;
}

// ---------- o percurso, em largura ----------

console.log(`[${agora()}] mapeando ate a profundidade ${PROF}, teto de ${MAX} tokens`);
let vistos = await jaTemos();
console.log(`[${agora()}] ja temos ${vistos.size} categorias no banco`);

if (!vistos.size) {
  const raizes = await buscar(['0']);        // `category=0` devolve as raízes
  await gravar(raizes.map(c => linha(c, 1)));
  vistos = await jaTemos();
  console.log(`[${agora()}] ${raizes.length} raizes gravadas (-${gasto} tokens)`);
}

for (let depth = 1; depth < PROF; depth++) {
  for (;;) {
    let pais = [...vistos.values()].filter(c => c.depth === depth && !c.explorado && (c.children_ids ?? []).length);

    if (EXCETO.length) {
      // a view já sobe o nó intermediário "Categorias" e devolve a raiz de verdade
      const raiz = await mapaDe('v_src_categorias', 'raiz');
      const antes = pais.length;
      pais = pais.filter(c => !EXCETO.includes(raiz.get(c.category_id) ?? ''));
      if (antes !== pais.length) console.log(`[${agora()}] pulando ${antes - pais.length} pais de: ${EXCETO.join(', ')}`);
    }
    if (MIN_PROD > 0) {
      const tamanho = await mapaDe('src_categories', 'product_count');
      const antes = pais.length;
      pais = pais.filter(c => (tamanho.get(c.category_id) ?? 0) >= MIN_PROD);
      if (antes !== pais.length) console.log(`[${agora()}] pulando ${antes - pais.length} pais com menos de ${MIN_PROD} produtos`);
    }
    if (!pais.length) break;
    const filhos = [...new Set(pais.flatMap(p => p.children_ids).filter(id => !vistos.has(id)))];
    if (!filhos.length) { await marcarExplorado(pais.map(p => p.category_id)); vistos = await jaTemos(); break; }

    console.log(`[${agora()}] nivel ${depth} -> ${depth + 1}: ${filhos.length} filhos de ${pais.length} pais (~${Math.ceil(filhos.length / 10)} tokens)`);
    for (let i = 0; i < filhos.length; i += 10) {
      if (gasto >= MAX) { console.log(`\n[${agora()}] teto de ${MAX} tokens atingido — rode de novo para continuar`); process.exit(0); }
      const lote = filhos.slice(i, i + 10);
      try {
        const cats = await buscar(lote);
        await gravar(cats.map(c => linha(c, depth + 1)));
        process.stdout.write(`\r  ${Math.min(i + 10, filhos.length)}/${filhos.length}  (${gasto} tokens, saldo ${saldo})   `);
      } catch (e) { console.error(`\n  lote falhou, sera refeito na proxima passada: ${e.message}`); }
    }
    console.log('');
    vistos = await jaTemos();
    // SÓ marca explorado o pai cujos filhos TODOS chegaram. Marcar antes disso perderia de vez os
    // lotes que falharam: na passada seguinte o pai não entraria mais na lista de pendentes, e os
    // filhos dele nunca seriam buscados.
    const completos = pais.filter(p => (p.children_ids ?? []).every(id => vistos.has(id)));
    await marcarExplorado(completos.map(p => p.category_id));
    if (!completos.length) { console.log(`[${agora()}] nenhum pai completo nesta passada — parando para nao repetir em vao`); break; }
    vistos = await jaTemos();
  }
}

const total = vistos.size;
console.log(`\n[${agora()}] FIM — ${total} categorias em src_categories, ${gasto} tokens gastos nesta corrida.`);
console.log('Consulte com:  select * from v_src_categorias order by product_count desc;');
