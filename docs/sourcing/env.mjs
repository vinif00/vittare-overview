/**
 * Leitor de .env dos scripts de sourcing.
 *
 * Existe porque o parser caseiro que estava copiado em cada script cortava a linha no primeiro `=`
 * e ficava com TODO o resto — comentário inline incluído. Custou uma sessão inteira em 14/09: a
 * linha
 *
 *     SUPABASE_SERVICE_ROLE_KEY=eyJhbGci...   # só no worker, nunca no browser
 *
 * virava uma chave de 261 caracteres, com assinatura JWT de 85 em vez de 43, e o Supabase
 * respondia `401 Invalid API key` — que parece chave rotacionada, e não é. A `anon` funcionava,
 * porque a linha dela não tem comentário; e o worker também, porque o `dotenv` já trata isso.
 * Só os scripts daqui quebravam.
 *
 * Regra de corte igual à do dotenv: `#` só inicia comentário quando vem depois de espaço em valor
 * sem aspas. `senha#123` continua sendo `senha#123`.
 */
import fs from 'fs';

const ARQUIVOS_PADRAO = ['.env', 'apps/worker/.env'];

/**
 * MESCLA todos os arquivos que existirem, na ordem dada — o primeiro vence em caso de repetição.
 * Escolher só um quebrava de um jeito bobo: em 15/09 criei um `.env` na raiz com apenas a
 * `KEEPA_API_KEY`, e todos os scripts de Supabase pararam, porque a raiz tem precedência e o
 * `apps/worker/.env` deixou de ser lido. Mesclar é o que qualquer um espera.
 */
export function lerEnv(arquivos = ARQUIVOS_PADRAO) {
  const existentes = arquivos.filter(p => fs.existsSync(p));
  if (!existentes.length) throw new Error(`nao achei nenhum destes: ${arquivos.join(', ')}`);

  const env = {};
  const origem = {};
  for (const arquivo of existentes) for (const linha of fs.readFileSync(arquivo, 'utf8').split(/\r?\n/)) {
    const t = linha.trim();
    if (!t || t.startsWith('#') || !t.includes('=')) continue;
    const i = t.indexOf('=');
    const chave = t.slice(0, i).trim();
    let valor = t.slice(i + 1).trim();

    const aspa = valor[0];
    if (aspa === '"' || aspa === "'") {
      // Entre aspas, tudo vale — inclusive `#`. Fecha na aspa correspondente.
      const fim = valor.indexOf(aspa, 1);
      valor = fim > 0 ? valor.slice(1, fim) : valor.slice(1);
    } else {
      // Sem aspas: ` #` inicia comentário; `#` colado no valor não.
      const c = valor.search(/\s+#/);
      if (c >= 0) valor = valor.slice(0, c);
      valor = valor.trim();
    }
    if (!(chave in env)) { env[chave] = valor; origem[chave] = arquivo; }   // primeiro vence
  }
  return { env, arquivo: existentes[0], arquivos: existentes, origem };
}

/** Os três que todo script daqui precisa, com erro que diz o que fazer. */
export function credenciaisSupabase(arquivos = ARQUIVOS_PADRAO) {
  const { env, arquivos: lidos } = lerEnv(arquivos);
  const arquivo = lidos.join(' + ');
  const url = env.SUPABASE_URL ?? env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  const tenant = env.TENANT_ID;
  const faltando = [!url && 'SUPABASE_URL', !key && 'SUPABASE_SERVICE_ROLE_KEY', !tenant && 'TENANT_ID'].filter(Boolean);
  if (faltando.length) throw new Error(`${arquivo} sem ${faltando.join(', ')}`);

  // Um JWT partido aqui vira `401 Invalid API key` lá, que engana. Conferir antes.
  const seg = key.split('.');
  if (seg.length !== 3 || /\s/.test(key))
    throw new Error(`SUPABASE_SERVICE_ROLE_KEY de ${arquivo} nao e um JWT limpo `
      + `(${seg.length} segmentos, ${key.length} chars). Comentario na mesma linha? Quebra de linha na colagem?`);

  return { url, key, tenant, env, arquivo, headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' } };
}
