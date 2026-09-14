/**
 * Importa o CSV exportado do Product Viewer do Keepa para `src_candidates` (migration 0032).
 *
 * Por que existe: a API do Keepa cobra 2 tokens por produto para devolver estes mesmos campos, e a
 * conta do dono repõe 1 token/min — 1.223 produtos custariam ~2.400 tokens, mais de um dia e meio.
 * A UI do Keepa usa a assinatura do site (cota separada da API) e exporta tudo de uma vez. Então o
 * fluxo é: a API devolve só os ASINs (barato), a UI devolve os dados, e este script junta os dois.
 *
 * Uso:  node docs/sourcing/importar-keepa-csv.mjs "docs/sourcing/KeepaExport-....csv"
 */
import fs from 'fs';
import path from 'path';

const arquivo = process.argv[2];
if (!arquivo) { console.error('uso: node importar-keepa-csv.mjs <arquivo.csv>'); process.exit(1); }

const env = Object.fromEntries(fs.readFileSync('.env', 'utf8').split(/\r?\n/)
  .filter(l => l && !l.trim().startsWith('#') && l.includes('='))
  .map(l => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]));
const U = env.SUPABASE_URL, SK = env.SUPABASE_SERVICE_ROLE_KEY, T = env.TENANT_ID;
const H = { apikey: SK, Authorization: `Bearer ${SK}`, 'Content-Type': 'application/json' };

/** CSV com aspas, vírgulas e quebras de linha dentro do campo — o Keepa usa as três. */
function parseCsv(txt) {
  const linhas = []; let campo = '', linha = [], dentro = false;
  for (let i = 0; i < txt.length; i++) {
    const c = txt[i];
    if (dentro) {
      if (c === '"') { if (txt[i + 1] === '"') { campo += '"'; i++; } else dentro = false; }
      else campo += c;
    } else if (c === '"') dentro = true;
    else if (c === ',') { linha.push(campo); campo = ''; }
    else if (c === '\n') { linha.push(campo); linhas.push(linha); linha = []; campo = ''; }
    else if (c !== '\r') campo += c;
  }
  if (campo || linha.length) { linha.push(campo); linhas.push(linha); }
  return linhas;
}

// O Keepa escreve "15 %", "631.73" e deixa vazio o que não tem. Vazio vira null, nunca zero:
// zero diria "não vende nada", e a verdade é "não sei".
const num = v => { const s = String(v ?? '').replace(/[%\s]/g, '').replace(/,/g, '.');
                   return s === '' || s === '-' ? null : (Number.isFinite(Number(s)) ? Number(s) : null); };
const txtOu = v => { const s = String(v ?? '').trim(); return s === '' || s === '-' ? null : s; };
const GENERICAS = /^(generic|gen[eé]rico|sem marca|no ?name|unbranded|oem|importado|marca gen[eé]rica)$/i;
const slug = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();

const linhas = parseCsv(fs.readFileSync(arquivo, 'utf8').replace(/^﻿/, ''));
const cab = linhas[0].map(h => h.replace(/\s+/g, ' ').trim());
const col = {}; cab.forEach((h, i) => { col[h] = i; });
const pega = (row, nome) => col[nome] === undefined ? null : row[col[nome]];

const faltando = ['ASIN', 'Brand', 'Buy Box: Current', 'Referral Fee %', 'FBA Pick&Pack Fee']
  .filter(c => col[c] === undefined);
if (faltando.length) { console.error('colunas ausentes no CSV:', faltando.join(', ')); process.exit(1); }

const candidatos = [], marcas = new Map();
let semAsin = 0, genericos = 0;
for (const row of linhas.slice(1)) {
  const asin = txtOu(pega(row, 'ASIN'));
  if (!asin) { semAsin++; continue; }
  const marca = txtOu(pega(row, 'Brand'));
  if (marca && GENERICAS.test(marca)) { genericos++; continue; }
  const bid = marca ? slug(marca) : null;
  if (bid) marcas.set(bid, { tenant_id: T, brand_id: bid, name_display: marca, names_seen: [marca] });

  const pctAmazon = num(pega(row, 'Buy Box: % Amazon 90 days'));

  // ---- avaliações por mês: o proxy de demanda ----
  // A UI exporta a CONTAGEM ATUAL e as MÉDIAS de 30/90/365 dias, não a série. Numa contagem que só
  // cresce, a média de um período equivale ao valor no ponto médio dele — então `atual − média90`
  // é o ganho em ~45 dias, e `atual − média365` o ganho em ~182 dias. Dividindo, chega-se a
  // avaliações/mês por duas janelas diferentes.
  //
  // Guardo as duas de propósito: quando divergem, elas contam a história. Um caso real deste lote
  // tinha 11.063 avaliações, média365 de 8.097 (≈ 494/mês no ano) e média90 de 11.054 (≈ 6/mês
  // agora) — produto que explodiu e parou. Uma janela só esconderia isso.
  const rc = num(pega(row, 'Reviews: Rating Count'));
  const rc30 = num(pega(row, 'Reviews: Rating Count - 30 days avg.'));
  const rc90 = num(pega(row, 'Reviews: Rating Count - 90 days avg.'));
  const rc365 = num(pega(row, 'Reviews: Rating Count - 365 days avg.'));
  // média de 30 dias ≈ valor de 15 dias atrás → ×2 para virar mês
  const porMesCurto = rc != null && rc30 != null ? Math.round(Math.max(rc - rc30, 0) * 2) : null;
  // média de 90 dias ≈ valor de 45 dias atrás → ÷1,5 para virar mês
  const porMesMedio = rc != null && rc90 != null ? Math.round(Math.max(rc - rc90, 0) / 1.5) : null;
  // média de 365 ≈ valor de 182 dias atrás → ÷6. Serve de reserva quando as janelas curtas estão chatas
  const porMesLongo = rc != null && rc365 != null ? Math.round(Math.max(rc - rc365, 0) / 6) : null;
  candidatos.push({
    tenant_id: T, source: 'keepa', marketplace: 'amazon', external_id: asin,
    title: (txtOu(pega(row, 'Title')) ?? '').slice(0, 300) || null,
    brand_raw: marca, brand_id: bid,
    category_name: txtOu(pega(row, 'Categories: Sub')),
    price: num(pega(row, 'Buy Box: Current')),
    referral_fee_pct: num(pega(row, 'Referral Fee %')),
    fba_fee: num(pega(row, 'FBA Pick&Pack Fee')),
    ean: txtOu(pega(row, 'Product Codes: EAN')),
    weight_g: num(pega(row, 'Package: Weight (g)')),
    // "Bought in past month" some quando a Amazon para de exibir o selo; "Last Known" guarda o
    // último valor visto. Prefiro o atual e caio no último conhecido — melhor um dado datado que nenhum.
    monthly_sold: num(pega(row, 'Monthly Sales Trends: Bought in past month'))
               ?? num(pega(row, 'Monthly Sales Trends: Monthly Sold (Last Known)')),
    reviews_count: rc,
    reviews_delta_30: porMesCurto,                  // avaliações/mês pela janela de 30d
    reviews_delta_90: porMesMedio ?? porMesLongo,    // idem pela de 90d, reserva na de 365d
    rank_drops_30: num(pega(row, 'Sales Rank: 90 days drop %')),
    rating: num(pega(row, 'Reviews: Rating')),
    offer_count: num(pega(row, 'Total Offer Count')),
    // "a Amazon domina a buy box" — o filtro da busca foi <= 10%, então acima disso é exceção
    amazon_sells: pctAmazon == null ? null : pctAmazon > 10,
    synced_at: new Date().toISOString(),
  });
}

console.log(`${linhas.length - 1} linhas no CSV`);
console.log(`  ${candidatos.length} candidatos, ${marcas.size} marcas`);
if (semAsin) console.log(`  ${semAsin} sem ASIN (ignoradas)`);
if (genericos) console.log(`  ${genericos} de marca genérica (ignoradas)`);

async function enviar(tabela, linhas, conflito) {
  for (let i = 0; i < linhas.length; i += 500) {
    const r = await fetch(`${U}/rest/v1/${tabela}?on_conflict=${conflito}`, {
      method: 'POST',
      headers: { ...H, Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(linhas.slice(i, i + 500)),
    });
    if (!r.ok) { console.error(`ERRO ${tabela}:`, (await r.text()).slice(0, 400)); return false; }
  }
  return true;
}
await enviar('src_brands', [...marcas.values()], 'tenant_id,brand_id');
await enviar('src_candidates', candidatos, 'tenant_id,source,external_id');
console.log('\ngravado. confira com:  select * from v_src_candidates;');
