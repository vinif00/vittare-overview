/**
 * Varredura do Product Finder do Keepa — o estágio 1 do sourcing, agora no worker.
 *
 * Era um script local (`docs/sourcing/buscar-keepa.mjs`) que dormia 10 minutos por vez esperando o
 * bucket de tokens recarregar, por 1,7 dia. Isso amarrava a varredura ao PC do dono ficar ligado:
 * suspender a máquina matava a corrida.
 *
 * Aqui o desenho é outro: **gasta o saldo que tem e sai**. O cron chama a cada 15 minutos, e como
 * a recarga é de 1 token/min, cada execução encontra ~15 tokens. A vazão é idêntica à do script —
 * o gargalo sempre foi a recarga, nunca o agendamento — mas nada fica de pé sem fazer nada.
 *
 * AS DUAS REGRAS DO PLANO, ambas medidas em 15 e 16/09 (ver 0048):
 *
 * 1. SOBE ENQUANTO COUBER. Se o pai cabe em `src_corte_produtos` (25.000) produtos brutos, lê o pai
 *    e ignora os filhos. Ler o pai traz os mesmos ASINs (medido em Moda › Feminino: 7.053 contra
 *    7.073) pagando uma base de 10 tokens em vez de N.
 *
 * 2. EMPACOTA O QUE SOBROU. `categories_include` aceita até 50 ids e combina com OU — conferido:
 *    Cuidados com Bebês (43) + Mobilidade (465) numa chamada devolveram 490, a união. As pequenas
 *    que sobraram do passo 1 viajam juntas, respeitando o mesmo teto de 25.000 produtos SOMADOS.
 *    Efeito medido: 2.037 buscas / 33,9 dias → 433 buscas / 22,0 dias, com os mesmos ASINs.
 *
 * O pacote é montado dentro do mesmo nó 2 (`Casa › Móveis`, `Casa › Banho`), para dar para varrer
 * nicho a nicho. Misturar tudo sairia 0,6 dia mais barato e tiraria esse controle.
 *
 * RETOMADA: `src_searches.filtros_hash` cobre os filtros E a lista de categorias do pacote. Uma
 * busca já gravada com o mesmo hash é pulada. É o que torna seguro chamar isto de 15 em 15 minutos
 * — e o que permitiu migrar do PC para o Railway no meio de uma varredura sem repagar nada.
 */
import crypto from "node:crypto";
import { env } from "../lib/env.js";
import { db } from "../lib/supabase.js";
import { runJob } from "../lib/syncRun.js";
import { log } from "../lib/logger.js";

/** Filtros da busca. Decisão do dono em 15/09: sem teto de avaliações e SEM filtro de ofertas — o
 *  corte de "dá para revender?" é feito depois, na análise, com `offer_count` do CSV na mão. */
const FILTROS = {
  current_BUY_BOX_SHIPPING_gte: 5000,      // R$ 50,00 (centavos)
  current_BUY_BOX_SHIPPING_lte: 150000,    // R$ 1.500,00
  current_RATING_gte: 40,                  // 4,0 estrelas
  buyBoxStatsAmazon30_lte: 10,             // Amazon com <= 10% da buy box
  brand: ["✜generic", "✜generico", "✜genérico"],
  productType: ["0"],
} as const;

const TETO_QUERY = 10000;   // acima disto o /query trunca EM SILÊNCIO
const TAXA = 0.31;          // maior taxa de aprovação medida; serve só para estimar o custo

type Cat = {
  category_id: string;
  name: string;
  parent_id: string | null;
  depth: number;
  product_count: number | null;
  children_ids: string[] | null;
};

type Busca = { raiz: string; grupo: string; cats: Cat[]; produtos: number };

/** Compara sem acento e sem caixa: o nome vem de configuração escrita à mão. */
const chave = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

async function paginado<T>(recurso: string): Promise<T[]> {
  const out: T[] = [];
  for (let de = 0; ; de += 1000) {
    const { data, error } = await db().from(recurso).select("*").range(de, de + 999);
    if (error) throw new Error(`${recurso}: ${error.message}`);
    out.push(...((data ?? []) as T[]));
    if ((data?.length ?? 0) < 1000) break;
  }
  return out;
}

export async function syncSourcing() {
  return runJob("sourcing", async ({ addRows }) => {
    const key = env().KEEPA_API_KEY;
    if (!key) { log.warn("sourcing: sem KEEPA_API_KEY"); return; }
    const tenantId = env().TENANT_ID;

    // Nada a fazer com o bucket vazio. `/token` é de graça, então esta é a saída barata — e é o
    // caso mais comum, porque o cron roda muito mais vezes do que o token recarrega.
    const saldoInicial = (await (await fetch(`https://api.keepa.com/token?key=${key}`)).json()).tokensLeft as number;
    if (!(saldoInicial > 0)) { log.info({ saldo: saldoInicial }, "sourcing: sem saldo, saindo"); return; }

    const { data: cfg, error: errCfg } = await db().from("src_sweep")
      .select("raiz, ordem, excluir, incluir").eq("tenant_id", tenantId).eq("ativo", true).order("ordem");
    // Sem a 0049 a tabela não existe. Sem esta distinção, o job diria "nenhuma raiz ativa" e a
    // migration faltando passaria por configuração vazia — dois estados muito diferentes.
    if (errCfg) { log.warn({ err: errCfg.message }, "sourcing: src_sweep inacessivel (0049 aplicada?)"); return; }
    if (!cfg?.length) { log.info("sourcing: nenhuma raiz ativa em src_sweep"); return; }

    const { data: st } = await db().from("settings")
      .select("src_corte_produtos, src_max_ids_busca, src_max_candidatos").eq("tenant_id", tenantId).maybeSingle();
    const CORTE = st?.src_corte_produtos ?? 25000;
    const MAX_IDS = st?.src_max_ids_busca ?? 50;

    // ---- freio de espaço ----
    // O plano free do Supabase vai a SOMENTE-LEITURA em 500 MB, e aí o worker inteiro para: pedidos,
    // finanças, dashboard. Uma linha de `src_candidates` custa 794 B medidos, e a fila do bot é
    // candidato futuro — ela vira linha assim que o Product Viewer passar por ela. Por isso o freio
    // olha a SOMA: parar de varrer é barato, perder a operação não.
    const MAX_CAND = st?.src_max_candidatos ?? 330000;
    const conta = async (recurso: string) =>
      (await db().from(recurso).select("*", { count: "exact", head: true })).count ?? 0;
    const [candidatos, naFila] = await Promise.all([conta("src_candidates"), conta("v_src_asins_pendentes")]);
    if (candidatos + naFila >= MAX_CAND) {
      log.warn({ candidatos, naFila, limite: MAX_CAND },
        "sourcing: FREIO DE ESPACO — varredura parada para o banco nao ir a somente-leitura");
      return;
    }

    const todas = await paginado<Cat>("src_categories");
    const porId = new Map(todas.map((c) => [c.category_id, c]));

    // A árvore da Amazon BR tem um nó intermediário chamado literalmente "Categorias" entre a raiz
    // e as subcategorias. Ele não é categoria: os filhos dele sobem um nível e ele some.
    const filhos = (c: Cat): Cat[] =>
      (c.children_ids ?? []).map((i) => porId.get(i)).filter((x): x is Cat => !!x)
        .flatMap((f) => (f.name === "Categorias" ? filhos(f) : [f]));
    const cadeia = (c: Cat): Cat[] => {
      const p: Cat[] = [];
      let n: Cat | undefined = c;
      for (let g = 0; n && g < 12; g++) { if (n.name !== "Categorias") p.unshift(n); n = porId.get(n.parent_id ?? ""); }
      return p;
    };
    const caminho = (c: Cat) => cadeia(c).map((x) => x.name).join(" › ");
    const no2 = (c: Cat) => cadeia(c).slice(0, 2).map((x) => x.name).join(" › ");

    // ---- o plano, na ordem de prioridade do dono ----
    const buscas: Busca[] = [];
    for (const { raiz: nomeRaiz, excluir, incluir } of cfg) {
      // `incluir` com ids torna a raiz parcial: começa daqueles nós, não do topo. É como Moda,
      // Eletrônicos e Computadores entram — o dono marcou ramos, não a raiz inteira.
      const partida: Cat[] = (incluir ?? []).length
        ? (incluir as string[]).map((i) => porId.get(i)).filter((x): x is Cat => !!x)
        : todas.filter((c) => c.depth === 1 && chave(c.name) === chave(nomeRaiz));
      if (!partida.length) {
        log.warn({ raiz: nomeRaiz, incluir }, "sourcing: nada a varrer nesta linha de src_sweep");
        continue;
      }

      const fronteira: Cat[] = [];
      const desce = (c: Cat) => {
        // o corte é na descida: excluir um nó tira a subárvore dele junto
        if ((excluir ?? []).some((x: string) => chave(c.name) === chave(x))) return;
        const f = filhos(c);
        if (!f.length || (c.product_count ?? 0) <= CORTE) { fronteira.push(c); return; }
        f.forEach(desce);
      };
      partida.forEach(desce);

      for (const c of fronteira.filter((c) => (c.product_count ?? 0) > CORTE))
        buscas.push({ raiz: nomeRaiz, grupo: no2(c), cats: [c], produtos: c.product_count ?? 0 });

      // maiores primeiro: empacota melhor
      const pacotes: Busca[] = [];
      for (const c of fronteira.filter((c) => (c.product_count ?? 0) <= CORTE)
                               .sort((a, b) => (b.product_count ?? 0) - (a.product_count ?? 0))) {
        const k = no2(c);
        const cabe = pacotes.find((p) => p.grupo === k && p.cats.length < MAX_IDS
                                      && p.produtos + (c.product_count ?? 0) <= CORTE);
        if (cabe) { cabe.cats.push(c); cabe.produtos += c.product_count ?? 0; }
        else pacotes.push({ raiz: nomeRaiz, grupo: k, cats: [c], produtos: c.product_count ?? 0 });
      }
      buscas.push(...pacotes);
    }

    // ---- o que já foi feito ----
    const feitos = new Set<string>();
    for (let de = 0; ; de += 1000) {
      const { data } = await db().from("src_searches")
        .select("filtros_hash").eq("tenant_id", tenantId).not("asins", "is", null).range(de, de + 999);
      (data ?? []).forEach((s: { filtros_hash: string }) => feitos.add(s.filtros_hash));
      if ((data?.length ?? 0) < 1000) break;
    }

    // `perPage` cobra pelo que VOLTA, não pelo que se pede: pedir tudo de uma vez é mais barato que
    // paginar, porque cada página nova recobra os 10 tokens de base.
    const selecaoDe = (b: Busca) => ({
      ...FILTROS,
      categories_include: b.cats.map((c) => Number(c.category_id)),
      perPage: TETO_QUERY, page: 0,
    });
    const hashDe = (b: Busca) => crypto.createHash("md5").update(JSON.stringify(selecaoDe(b))).digest("hex");

    const pendentes = buscas.filter((b) => !feitos.has(hashDe(b)));
    if (!pendentes.length) { log.info({ total: buscas.length }, "sourcing: varredura completa, nada pendente"); return; }

    // ---- executa enquanto houver saldo ----
    // A API executa mesmo sem saldo suficiente e deixa o bucket negativo; a espera vem depois, não
    // antes. Então dispara com qualquer saldo POSITIVO e para quando zerar — quem espera é o cron.
    let saldo = saldoInicial;
    let gasto = 0, feitas = 0;

    for (const b of pendentes) {
      if (!(saldo > 0)) break;
      const rot = b.cats.length === 1 ? caminho(b.cats[0]) : `${b.grupo} (${b.cats.length} cats)`;
      const selection = selecaoDe(b);
      const j = await (await fetch(
        `https://api.keepa.com/query?key=${key}&domain=12&selection=${encodeURIComponent(JSON.stringify(selection))}`
      )).json() as { asinList?: string[]; totalResults?: number; tokensConsumed?: number; tokensLeft?: number; error?: unknown };

      if (typeof j.tokensLeft === "number") saldo = j.tokensLeft;
      gasto += j.tokensConsumed ?? 0;

      const linha = {
        tenant_id: tenantId, source: "keepa", marketplace: "amazon",
        // pacote não tem "a" categoria: `category_id` fica nula e quem responde é `category_ids`
        category_id: b.cats.length === 1 ? b.cats[0].category_id : null,
        category_name: b.cats.length === 1 ? caminho(b.cats[0]) : `${b.grupo} — pacote de ${b.cats.length}`,
        category_ids: b.cats.map((c) => c.category_id),
        filtros: selection,
        filtros_hash: hashDe(b),
        total_results: j.totalResults ?? null,
        returned: j.asinList?.length ?? null,
        asins: j.asinList ?? null,
        tokens_consumed: j.tokensConsumed ?? null,
        tokens_left: j.tokensLeft ?? null,
        erro: j.error ? JSON.stringify(j.error).slice(0, 400) : null,
      };
      const { error } = await db().from("src_searches").insert(linha);
      if (error) log.warn({ err: error.message }, "sourcing: nao gravei o historico");

      if (j.error) { log.warn({ busca: rot, err: linha.erro }, "sourcing: busca falhou"); continue; }

      feitas++;
      addRows(j.asinList?.length ?? 0);
      // `totalResults > returned` é o truncamento silencioso: achou mais do que devolveu.
      if ((j.totalResults ?? 0) > (j.asinList?.length ?? 0))
        log.warn({ busca: rot, achados: j.totalResults, devolvidos: j.asinList?.length }, "sourcing: TRUNCOU");
      log.info({ busca: rot, asins: j.asinList?.length, tokens: j.tokensConsumed, saldo }, "sourcing: busca ok");
    }

    log.info({ feitas, gasto, saldo, pendentes: pendentes.length - feitas, total: buscas.length },
      "sourcing: fim da rodada");
  });
}
