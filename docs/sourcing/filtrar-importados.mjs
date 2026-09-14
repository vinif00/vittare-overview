/**
 * Marca como descartado tudo que não tem EAN brasileiro (prefixo GS1 789/790).
 *
 * Por que o EAN e não o vendedor da buy box: o prefixo fala do PRODUTO — quem registrou o código —
 * enquanto o vendedor fala de quem está na buy box hoje, que muda toda semana. Um produto com EAN
 * 789 vendido no momento pela Amazon Global continua tendo fabricante nacional, que é o fornecedor
 * que a Fase 2 quer encontrar.
 *
 * Medido no primeiro lote (1.223 candidatos, 14/09/2026): 595 com EAN brasileiro, 462 EUA/Canadá,
 * 89 China, 42 sem EAN. Dos 260 vendidos por "Amazon Global", 227 eram EUA/Canadá e ~0 Brasil —
 * o cruzamento confirma que o prefixo separa importação de produto nacional.
 *
 * Não apaga: marca `status='descartado'` com motivo. Assim uma busca futura não traz o mesmo item
 * como novidade, e dá para auditar a decisão depois.
 *
 * Uso:  node docs/sourcing/filtrar-importados.mjs [--aplicar]
 *       sem --aplicar, só mostra o que faria.
 */
import fs from 'fs';

const aplicar = process.argv.includes('--aplicar');
const env = Object.fromEntries(fs.readFileSync('.env', 'utf8').split(/\r?\n/)
  .filter(l => l && !l.trim().startsWith('#') && l.includes('='))
  .map(l => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]));
const U = env.SUPABASE_URL, SK = env.SUPABASE_SERVICE_ROLE_KEY, T = env.TENANT_ID;
const H = { apikey: SK, Authorization: `Bearer ${SK}`, 'Content-Type': 'application/json' };

function origem(ean) {
  const s = String(ean ?? '').replace(/\D/g, '');
  if (s.length < 8) return 'sem_ean';
  const p3 = Number(s.slice(0, 3)), p2 = Number(s.slice(0, 2)), p1 = Number(s.slice(0, 1));
  if (p3 >= 789 && p3 <= 790) return 'brasil';
  if (p1 === 0 || p2 <= 13) return 'eua_canada';
  if (p3 >= 690 && p3 <= 699) return 'china';
  if (p3 >= 400 && p3 <= 440) return 'alemanha';
  if (p3 >= 978 && p3 <= 979) return 'livro_isbn';
  return 'outro_pais';
}

// lê tudo, paginando (o PostgREST corta em 1000)
let todos = [], from = 0;
for (;;) {
  const r = await fetch(`${U}/rest/v1/src_candidates?select=external_id,ean,status,title,brand_raw`,
    { headers: { ...H, Range: `${from}-${from + 999}` } });
  const j = await r.json();
  if (!Array.isArray(j)) { console.error(j); process.exit(1); }
  todos = todos.concat(j);
  if (j.length < 1000) break;
  from += 1000;
}

const grupos = {};
for (const c of todos) (grupos[origem(c.ean)] ??= []).push(c);
console.log(`${todos.length} candidatos\n`);
for (const [k, v] of Object.entries(grupos).sort((a, b) => b[1].length - a[1].length))
  console.log(`  ${String(v.length).padStart(5)}  ${k}${k === 'brasil' ? '   <- fica' : ''}`);

const descartar = todos.filter(c => origem(c.ean) !== 'brasil' && c.status !== 'descartado');
console.log(`\n${descartar.length} para descartar, ${(grupos.brasil ?? []).length} permanecem ativos`);

if (!aplicar) { console.log('\n(simulação — rode com --aplicar para gravar)'); process.exit(0); }

let feitos = 0;
for (let i = 0; i < descartar.length; i += 200) {
  const lote = descartar.slice(i, i + 200);
  const ids = lote.map(c => `"${c.external_id}"`).join(',');
  const r = await fetch(`${U}/rest/v1/src_candidates?tenant_id=eq.${T}&external_id=in.(${ids})`, {
    method: 'PATCH',
    headers: { ...H, Prefer: 'return=minimal' },
    body: JSON.stringify({ status: 'descartado', discarded_reason: 'EAN não brasileiro — produto importado, sem fornecedor nacional' }),
  });
  if (!r.ok) { console.error('ERRO:', (await r.text()).slice(0, 300)); break; }
  feitos += lote.length;
  console.log(`  ${feitos}/${descartar.length}`);
}
console.log(`\npronto. ${feitos} descartados. A view v_src_candidates já os esconde.`);
