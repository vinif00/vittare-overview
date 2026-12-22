# CONTEXT.md — Estado do projeto e handoff

> Leia este arquivo inteiro antes de qualquer alteração. Ele é a memória do projeto.
> Atualize a seção "Histórico" e "Próximos passos" ao final de cada sessão de trabalho.

## Estado atual (21/12/2026)

As telas leem foto, no mesmo desenho de Produtos. Medido em 21/12/2026, com o tenant filtrado: `v_stock_coverage` caiu de 6,2 s para ~7 ms (128 linhas); `v_daily_pnl` 30d ~5 ms; `v_ml_daily_pnl` 30d ~7 ms; `v_ml_product_summary_30d` ~1 ms; o último sync de cada página, de 0,4 s para ~3 ms. A regra continua nas views `*_live`. O worker refresca as fotos depois do sync, em background. O botão **Atualizar** no cabeçalho pede esse refresh e só troca os números quando a foto nova fica pronta. Migrations 0086 e 0087 já estão no banco. Site e worker publicados em 21/12/2026 no commit `05e445b`: botão **Atualizar**, passos novos do worker e navegação com esqueleto.

Navegação do painel: o clique no menu, no filtro de período ou em outro link interno troca a área da página pelo esqueleto na hora. O item clicado ganha um ponto, o cursor vira espera e uma faixa fina aparece no topo. Quando os dados chegam, a página real substitui o esqueleto. Vale para Amazon e Mercado Livre.

Tabelas do painel: o cabeçalho ordena a coluna no clique (primeiro clique em número é do maior para o menor; texto, A→Z). O segundo clique inverte. Linhas de total ficam no rodapé. Foto, simulador e ação não ordenam. Conferido em Estoque, Produtos, Pedidos, Vendas por dia, Visão geral, ML Anúncios e ML Vendas por dia. Publicado em 21/12/2026 no commit `e60e4a7` (Vercel). O worker não mudou.

Visual do painel: Glassmorphism (Ember & Slate no escuro e no claro). Painéis foscos sobre blobs só em laranja/âmbar, fontes Outfit + DM Sans, botões principais em pílula âmbar. Menu lateral com ícones SVG, títulos maiores, formulários em pílula. Sem escolha salva o tema abre escuro. Conferido em localhost: Visão geral, Produtos, Estoque, Teste A/B, Configurações, ML e login. Sobe neste deploy do site.

Reembolso Amazon (0089 + 0090): a venda reembolsada sai da receita do dia. O imposto de 9,5% incide só sobre o que ficou. A comissão volta e a Amazon retém 20% dela mais o FBA. A coluna Reemb. mostra essa taxa e o custo do produto reembolsado que não voltou vendável; esse custo sai da coluna Custo. Unidade que volta SELLABLE continua com custo zero. Conferido no dia 04/12/2026: receita R$ 3.192,20, Custo R$ 1.885,31, Reemb. −R$ 265,85, imposto R$ 303,26, margem líquida −R$ 16,57. Os R$ 223,63 a mais em Reemb. são SHIAFOOT R$ 80,00 e SILENCIOSOCASAL 2 un. R$ 143,63. Fotos atualizadas. Site publicado em 21/12/2026 no commit `c597b97` (Vercel). O worker não mudou.

Tela **Teste A/B** (`/teste-ab`): só SKU com anúncio próprio. A tag `sku_map.own_listing` vem da Listings Items API — listing com `item_name` e `bullet_point`. Oferta em catálogo alheio fica de fora. A correção manual da tag fica numa busca com botão **Buscar**: a lista só aparece depois do clique. O teste pede duração (2–60 dias), preço A e preço B; metade do prazo em cada preço; no fim o worker devolve o preço original. Migration 0088 aplicada. Conferido em localhost: 11 anúncios próprios, 5 elegíveis agora (BENG-DOBR-TAKE e as 4 cores MyBaby); SUPERMEDY e antirefluxo só aparecem na busca, marcados como catálogo. Site e worker desta tela sobem neste deploy. Sem o worker novo, o teste fica na fila e o preço não muda.

## ⚠️ Números anteriores a 15/09/2026 estão obsoletos

O dono subiu o **histórico completo de compras** em 15/09. Toda contagem, valor e percentual que
este arquivo registrava antes disso foi medido com histórico PARCIAL e **não vale mais**.

O caso que revelou isso: o `SHIAFOOT-VIT` constava como "1.344 compradas contra 165 vendidas, com
~10% de devolução", e foi tratado como problema por dois dias. Com o histórico completo são **1.030
vendidas**, 307 em estoque (fecha com as compras), R$ 172 mil de receita, 17,1% de margem e **0,5%
de devolução** — é o produto que mais gira na conta. As três afirmações estavam erradas.

Os blocos afetados foram limpos: sobrou a **causa** de cada achado (que continua válida e gerou
migrations reais), e saíram os **números**. Onde ler um valor antigo em algum canto, desconfie e
recalcule antes de usar.

## O que é

Dashboard privado para gerenciar uma conta de vendedor na **Amazon Brasil** (marketplace `A2Q3Y263D00KWC`).
Mostra vendas diárias, margem real (receita − taxas Amazon − custo de aquisição − imposto − ads),
unidades vendidas por item/dia, conversão e visitas por ASIN, estoque FBA com dias de cobertura e sugestão de compra.

Dono: um único vendedor (por enquanto). Arquitetura já é multi-tenant (`tenant_id` em todas as tabelas + RLS)
porque existe a intenção de vender o produto no futuro.

Plano completo e justificativas: `docs/PLANO_DASHBOARD_AMAZON.md`.

Planos de frentes novas: `docs/PLANO_MERCADO_LIVRE.md` (feito, em produção) e
**`docs/PLANO_SOURCING.md`** (18/09/2026, **estruturado**) — **só Amazon**. Três filas por
`marca_chave` (`sku_map` / `src_candidates` / `src_suppliers`): **1 reposição**, **2 gama** da
marca que já vende, **3 marca nova**. WhatsApp só via **Zernio**; 2º tempo = catálogo (gama /
marca nova) ou lista curta de SKU (reposição); teto diário. **IA não negocia**. ML fora. Fases
1–2 (Keepa, contato) já andaram; Fase 3 ainda não. Leia o plano antes de escrever essa frente.

## Decisões de arquitetura (não reabrir sem motivo forte)

| Decisão | Motivo |
|---|---|
| Site **nunca** chama a Amazon; um **worker** puxa em horário fixo e grava no Supabase | Rate limits baixos da SP-API, relatórios assíncronos, dados de tráfego atrasam 1–2 dias |
| Regras de negócio (margem, cobertura) em **views SQL** (`supabase/migrations/0002_views.sql`) | Uma fonte da verdade; site só faz SELECT; fácil auditar |
| Custo unitário = **média das últimas N unidades compradas, N = estoque atual na Amazon** (`v_product_unit_cost`, migration 0004) | Reflete o custo real do que está na prateleira; o último lote entra parcialmente. Fallback: último lote quando não há estoque. `settings.cost_method` = stock \| avg \| last |
| Taxas: **real** (Finances API) quando existe evento, senão **estimada** (Product Fees API) com flag `fees_estimated` | Eventos financeiros só aparecem após o envio |
| Ads alocado **por dia**, nunca por pedido; fonte = Ads API se houver, senão `CostOfAdvertising` da Finances | Ads API precisa de aprovação separada; Finances já tem o total |
| Cobertura = estoque ÷ (0,6 × média 7d + 0,4 × média 30d) | Reage a tendência sem oscilar |
| Auth = Supabase Auth, cadastro público **desligado**, MFA TOTP | Só o dono acessa; usuários criados manualmente |
| Worker em container (Railway/Fly) com `node-cron`; site na Vercel | Polling de relatórios dura minutos; serverless não serve bem |
| `raw_payloads` guarda JSON bruto de cada chamada | Reprocessar sem chamar a Amazon de novo |
| Upserts idempotentes por chave natural; eventos financeiros usam `stableId()` (sha1 determinístico) | A Amazon não fornece id por linha de evento |
| Lote de compra = (nota, produto), somando linhas de **compra + bonificação**; custo = total pago ÷ quantidade total (0015/0016) | Bonificação é desconto disfarçado: 150 @ 46,99 + 15 grátis = 42,72/un. Ignorá-la superestimava o custo em ~10% |
| Devolução FBA só devolve o custo quando volta **SELLABLE** (relatório de devoluções, 0013) | Item vendável volta ao estoque; defeituoso/danificado é perda real |
| Reembolso Amazon sai da receita no dia da venda (0089). Imposto só sobre o que ficou. Reemb. = taxa retida (20% da comissão + FBA) + custo do produto reembolsado que não voltou SELLABLE (0090). Esse custo sai da coluna Custo. Unidade SELLABLE continua com custo zero | Pedido do dono: ver no reembolso o custo do produto que não voltou; a margem do dia não muda |
| Mercado Livre é um **canal apartado**: tabelas `ml_*`, views `v_ml_*`, telas `/ml`, jobs `ml_*`. Só o custo das notas é compartilhado | Pedido do dono: "como se fossem dois sites diferentes". Evita view unificada e mistura de métricas incompatíveis (sessão vs. visita única) |
| Migrations do ML são **aditivas** e o código do ML fica atrás de `mlConfigured()` / `NEXT_PUBLIC_ML_ENABLED` | Testar em dev sem alterar nada do que já roda no Railway/Vercel |
| Refresh token do ML vive em `ml_credentials` (não no `.env`) com mutex + lock otimista | O ML invalida o refresh token a cada uso e devolve um novo |
| Publicidade do ML vem da **API do Mercado Ads** (0023), com o faturamento (PADS) como conferência mensal | A cobrança do faturamento entra um dia depois do gasto e não diz em qual anúncio foi. Mesmo padrão da Amazon |
| Taxa do ML: real do faturamento quando o período fechou, senão `sale_fee` + frete do vendedor | Mesmo padrão da Amazon (`fees_estimated`), invertido no tempo: aqui a estimativa é boa desde o dia 1 |
| Frete pago pelo comprador no ML **é receita**, mas **não entra na base do imposto** (0020) | O ML repassa esse valor ao vendedor e depois cobra o frete cheio (CXDE) — é dinheiro de passagem. Ignorá-lo na receita tornava negativo todo pedido para longe (01/09: mesmo SKU, RJ +29,33 e PI −43,66). Tributá-lo é decisão em aberto: o dono optou por não tributar até confirmar com o contador. Na Amazon `v_order_item_margin` tributa o frete, mas lá ele é sempre zerado por desconto (frete grátis FBA) |

## Estrutura

```
amz-dash/
├─ CLAUDE.md                 ← instruções para agentes de IA (convenções, comandos)
├─ CONTEXT.md                ← este arquivo
├─ README.md                 ← setup humano passo a passo
├─ .env.example              ← todas as variáveis (PLACEHOLDER = preencher)
├─ docs/PLANO_DASHBOARD_AMAZON.md
├─ supabase/migrations/
│   ├─ 0001_init.sql         ← tabelas (tenants, profiles, settings, sku_map, amazon_orders, amazon_order_items,
│   │                           financial_events, fee_estimates, traffic_daily, ads_daily, inventory_snapshots,
│   │                           sync_runs, sync_cursors, raw_payloads) + views-ponte v_products / v_purchase_items → itens_nfe
│   ├─ 0002_views.sql        ← v_product_unit_cost, v_sku_cost, v_order_item_fees_real, v_order_item_margin,
│   │                           v_daily_units, v_ads_spend_daily, v_daily_pnl, v_inventory_latest,
│   │                           v_stock_coverage, v_product_summary_30d
│   ├─ 0003_rls.sql          ← RLS por tenant (função current_tenant_id())
│   └─ 0004_cost_from_stock.sql ← v_product_stock, v_product_unit_cost (custo pelas últimas N compradas), v_purchase_lots
├─ packages/db/              ← @amz/db: tipos TS das tabelas/views + createServiceClient
├─ apps/worker/              ← @amz/worker (Node 22, TS, ESM)
│   ├─ src/index.ts          ← cron + HTTP (/health, POST /sync?job=… com x-sync-secret)
│   ├─ src/cli.ts            ← `npm run sync -- <job|all>`
│   ├─ src/ads-auth.ts       ← `npm run ads:auth`: OAuth da Ads API → refresh token + profile ids
│   ├─ src/spapi/client.ts   ← LWA token, token-bucket por operação, retry/backoff
│   ├─ src/spapi/reports.ts  ← createReport → poll → download → gunzip → parseTsv
│   ├─ src/jobs/{orders,finances,traffic,inventory,listings,fees,ads}.ts
│   ├─ src/lib/{env,logger,supabase,syncRun,util}.ts
│   └─ Dockerfile
└─ apps/web/                 ← @amz/web (Next.js 15 App Router, Tailwind v4, Supabase SSR, Recharts)
    ├─ middleware.ts         ← redireciona não-logado para /login
    ├─ app/login             ← e-mail + senha (server actions)
    ├─ app/(app)/            ← layout com nav; páginas: / (visão geral), produtos, vendas-diarias,
    │                           estoque, pedidos, publicidade, configuracoes
    ├─ lib/queries.ts        ← todas as leituras (views) — RLS filtra o tenant
    └─ lib/format.ts         ← BRL, %, datas
```

## Sourcing — Fase 1: o que a sessão 6 estabeleceu (14/09/2026)

⚠️ **Os dados desta sessão foram descartados e refeitos em 15/09** (filtros não uniformes, ver a
seção seguinte). O que permanece é o DESENHO, e ele continua valendo:

**Migration `0032_sourcing.sql`**: `src_candidates`, `src_brands` e `v_src_candidates`, que calcula
o **teto de custo** — quanto dá para pagar ao fornecedor e ainda ter 20% ou 30% de margem. **Sem
score e sem ordenação**, por decisão do dono: sem preço de custo não existe margem, e ordenar por
proxy dá falsa precisão.

**O fluxo que barateia tudo, por ideia do dono:** a **API devolve só os ASINs** (o `/query` custa 11
tokens por página e os filtros são de graça) e o **detalhe vem da UI do Keepa**, que usa a
assinatura do site, cota separada. Para 1.000 produtos são 20 tokens em vez de 2.020 — o `/product`
custa 2 por item, a 1 token/min. Hoje quem faz o passo da UI é o bot do dono.

A conta repõe **1 token/min**, bucket de 60. A API **executa mesmo sem saldo e fica negativa**;
espera-se `|tokensLeft|` minutos. Não fatiar lote: pedir tudo e dormir. `/token` é de graça, então
dá para sondar o saldo à vontade — e `perPage` cobra pelo que VOLTA, não pelo que se pede.

⚠️ **O proxy de avaliações quebra em silêncio** quando a série tem degrau (caso real: 1.732
avaliações/mês calculadas para uma cortina, porque a Amazon reagrupou variações). Desde a 0038 as
quatro janelas são gravadas cruas e `v_src_candidates.reviews_serie_ok` valida a monotonicidade —
série não monotônica não deve virar número. E **não converter avaliação em unidade vendida com
constante chutada**: já produziu uma cortina de R$ 144 vendendo 4.780 un/mês.

**`KEEPA_API_KEY` está no `.env` da raiz; falta copiar para o Railway** quando virar job.

## Sourcing — estado em 17/09/2026 (sessão 10)

### Números de hoje

| | 16/09 (sessão 9) | 17/09 (agora) |
|---|---|---|
| buscas no Keepa | 8 | **36** |
| categorias cobertas | 8 | **71** |
| **ASINs mapeados** | 12.935 | **53.888** |
| candidatos detalhados pelo bot | 8.739 | 23.007 |
| ASINs na fila do bot | 6.305 | 25.803 |
| fornecedores | 55 | **352** |
| fornecedores **com canal** | ~30 | **192** |
| marcas na fila de prospecção | 277 | **338** (só as de 1 produto) |

Tokens gastos na varredura inteira até aqui: **919**. Cinco buscas truncadas, todas as cinco
sondagens propositais de 50 de 15/09 — **nenhuma varredura real truncou**, o que confirma que o
corte de 25 mil produtos está calibrado.

Raízes fechadas: **Saúde e Bem-Estar** (19.089 ASINs) e **Bebês** (14.060 — a última busca voltou
com 1 produto, sinal de fim). Em andamento: **Pet Shop** (11.749). Depois vêm Brinquedos e Jogos,
Cozinha, Casa e o resto, na ordem que o dono definiu em `src_sweep`.

### O bot do dono roda UMA VEZ POR DIA

Fila alta de ASINs pendentes **não é gargalo nem bot travado** — ele roda uma vez ao dia até
esvaziar, e no dia seguinte pega o que sobrou. Comparar a fila com a do dia anterior, nunca com o
momento. Só é problema se ela **não cair** depois da passada diária. O cron do `sourcing` a cada
15 min pode continuar enchendo: `src_searches.asins` custa 23 B/ASIN, então 25 mil pendentes são
menos de 1 MB.

### A prospecção deixou de ser `???` — está feita, à mão, e o método está medido

Toda marca da fila com **2 ou mais produtos nacionais** foi trabalhada e gravada. O que sobrou são
as 338 de 1 produto só, que o dono decidiu deixar para depois.

**As três coisas que mais renderam, em ordem:**

1. **Prefixo GS1 do EAN.** Produtos da mesma fábrica compartilham os 7 primeiros dígitos. Isso
   resolveu marcas sem gastar uma única busca — `MD`, `Spirit` e `Macrosul` são a mesma fábrica;
   `Acte` e `Muvin` são o Grupo Nautika (mesmo CNPJ, mesmo WhatsApp, mesma página de revendedor);
   `Premium` é a Accumed, igual `G-Tech`. E é o diagnóstico mais barato de **marca de seller**:
   quando os produtos estão em prefixos diferentes, foram registrados por empresas diferentes e
   **não existe fábrica por trás do nome**. `Big Man` tinha 28 produtos (o maior catálogo da fila) e
   é revendedora — vende Spirit, Chantal e um item com EAN argentino.
2. **Sondar o domínio, em vez de buscar.** `docs/sourcing/_tmp_sonda.mjs` tenta
   `www.<marca>.com.br`, `<marca>.com.br` e `www.<marca>.com` e extrai WhatsApp, e-mail, CNPJ e
   links de revenda do HTML. Achou a maioria dos 192 canais. Busca web ficou para quando o domínio
   falha — e aí quase sempre o que ela entrega é **o homônimo**.
3. **Registro da ANVISA.** `consultas.anvisa.gov.br` devolve a razão social e o CNPJ do detentor a
   partir do número de registro impresso no produto. Foi o que resolveu a `PA MED`, a maior marca
   sem canal da fila (14 produtos, 5 grafias): detentora **CBEMED**, CNPJ 06.188.236/0001-80 — que
   já estava na base como fornecedora da BIC, com WhatsApp que o próprio dono confirmou.

**Homônimos são a armadilha número um desta fase.** Dez casos em um dia, todos evitados por abrir a
página em vez de confiar no nome: `asos.com` é a gigante de moda (a ASOS da fila é brasileira, de
Dermosex — só se acha pelas submarcas), `inotec.com.br` é telecom, `cristofoli.com.br` é sapato,
`astra.com` é foguete, `casita.com` é moradia estudantil, `nobre.com.br` é seguradora,
`selecta.com` é food tech, `aquasonus.com` é advocacia, `magnific.com` é IA, `indaia.com.br` é
água mineral (a Indaiá da fila é a **Indaiá Bengalas**, fabricante de muletas e andadores).
O pior teria sido a **Neve**: a Viveo tem uma "Neve Medical" no grupo, mas a Neve da fila é papel
higiênico de EAN 7891172, ou seja **Kimberly-Clark**. Conferir o EAN antes de gravar.

### O navegador resolve o que HTTP não resolve — e às vezes diz "não"

Site que renderiza por JavaScript ou está atrás de Cloudflare **não é marca sem contato**. Abrindo
no Chrome: `Lenços Presidente` (WhatsApp rotulado + catálogo de lojistas), `Mili` (WhatsApp +
formulário com assunto "Solicitação de Representante e Vendas"), `VOLLO` (formulário PJ que aceita
**ecommerce**, não só loja física), `JadePro`, `D'água Natural`, `Essência do Brasil`, `FGM`. A
Accumed subiu de 0,7 para 0,9 ao expor `comercial@accumed.com.br` e o telefone do **setor
comercial** (21) 2126-1600, muito melhor que o 0800.

**Duas descobertas que economizam tempo ao dizer não:**

- **I Wanna Sleep** tem portal de revenda próprio, mas o formulário exige aceitar que *"não são
  realizadas vendas em atacado para: Consumo Próprio/**Marketplace**"*. Seller de marketplace está
  explicitamente fora. Gravada `sem_contato` com `confidence 0.9` — a informação é certa, o canal é
  que não serve. Mesmo caso da **Invictus**, que exige **loja física ativa**.
- **Cremer**: `cremer.com.br` devolve erro Akamai **até em navegador real** — o domínio está
  quebrado para todo mundo, não é bloqueio a robô. O domínio vivo é **`cremer.net.br`** (informado
  pelo dono).

### Viveo Private Label: uma porta de tipo diferente

Atrás da Cremer está o grupo **Viveo** (Cremer, Mafra, Neve Medical, Prevena, Tecnocold, Health Log,
Humania, Insuma e uma divisão **Private Label**). O Private Label diz, com estas palavras, que
oferece produtos "para marcas nacionais e internacionais", com **parques fabris próprios**, em
higiene infantil e adulta, toalhas umedecidas, cuidados pessoais, proteção, beleza e bem-estar —
as mesmas categorias já varridas. Isso não é revenda: é **mandar fabricar com marca própria**, e
não disputa Buy Box com ninguém. Gravado como `viveo-private-label`, confidence 0,5 porque a
página `/fale-conosco/` não renderizou nem no navegador.

### Regra que o schema não garante, e por isso está aqui

`v_src_brands` esconde fornecedor com `status = 'descartado'`. Então **nunca use `descartado` para
marca genérica**: a linha some do agregado, a marca parece nunca procurada e volta para a fila para
sempre — o oposto do que a 0052 existe para evitar. Use `sem_contato` com o motivo no `notes`.

Também há índice único em `(tenant_id, lower(brand_name), coalesce(company_name,''))`: duas linhas
com o mesmo nome e a mesma empresa batem em `23505` e **o lote inteiro falha**, porque o PostgREST
escreve tudo numa transação. Alias de grafia só faz sentido quando `marca_chave()` difere —
`BONI` × `BONINATURAL` sim, `Protfral` × `ProtFral` não.

### Clusters que se formaram (útil para priorizar)

Alguns nichos já têm vários fornecedores com canal, então marca nova ali rende pouco:
**metais/banheiro** (Civitt, Samer Metais, Kromus, Alpha Hidrometais, Perflex),
**travesseiro/colchão** (Theva, BF Colchões, Luckspuma, TRP Imports, Marcbrayn, Decolab),
**balança** (Welmy, Ramuza, Sanny), **meia de compressão** (Sigvaris, Venosan, Kestal, Ergo
Premium), **odontológico** (PowerDent, Essence Dental, JadePro, Bluem),
**bem-estar sexual** (Intt, Monster D, Prazer&Cia, Arte Sedução, HotFlowers e o atacadista **Garji**,
que cobre a categoria inteira).

E dois fornecedores que **não vieram da fila** e valem mais que várias que vieram: **Garji**
(atacadista de todo o nicho de sex shop) e **Lenços Presidente** (maior fabricante de lenços de
algodão da América Latina — cobre sozinha La closure, KISS e MemoryHanky, que não têm fábrica).

## Sourcing — estado em 16/09/2026 (sessão 9)

### O pipeline que existe e funciona

```
worker `sourcing`  →  src_searches              cron 15 min: gasta o saldo de token e SAI
   bot do dono     →  src_candidates            o produto detalhado (29 colunas do Product Viewer)
   0050            →  v_src_brands              a marca, DERIVADA — a tabela src_brands morreu
   0039 / 0042     →  v_src_marcas_a_prospectar 277 marcas com fabricante NACIONAL, priorizadas
       ???         →  src_suppliers             A PROSPECÇÃO — vai ser refeita
```

**Números em 16/09:** 8 varreduras gravadas, **12.935 ASINs**, 8.739 candidatos detalhados,
**2.734 marcas**, **277 marcas** na fila qualificada, 55 fornecedores, **6.305 ASINs na fila** do
bot. Fila de varredura: 14 raízes, 426 buscas, 31.226 tokens, **21,7 dias** de recarga.

### A varredura saiu do PC e virou job do worker (0049)

Era `buscar-keepa.mjs` dormindo 10 min por vez esperando o bucket, por 1,7 dia — o que amarrava
tudo à máquina do dono ficar ligada. Agora é o job `sourcing`, cron `*/15`, que **gasta o saldo que
tem e sai**. A vazão é a mesma (o gargalo sempre foi a recarga de 1 token/min), mas nada fica de pé
sem fazer nada e quem não tem saldo sai consultando só o `/token`, que é de graça.

O plano deixou de ser argumento de linha de comando e virou a tabela **`src_sweep`**: uma linha por
raiz, com `ordem`, `excluir` (nomes de nó a pular, corte na descida) e `incluir` (ids por onde
começar, para raiz parcial). Mudar o que varrer é um `update` no SQL Editor, sem deploy.
`KEEPA_API_KEY` é opcional no `env.ts`, com `keepaConfigured()` gateando o cron.

**Empacotamento (0048).** `categories_include` aceita **até 50 ids e combina com OU** — conferido:
Cuidados com Bebês (43) + Mobilidade (465) numa chamada devolveram 490, a união. Como cada busca
paga 10 tokens de base, empacotar as pequenas dentro do mesmo nó 2 leva o plano de **2.037 buscas /
33,9 dias para 426 / 21,7**, com os mesmos ASINs. O teto do pacote não é o de 50 ids, é a soma dos
produtos: 25.000, o mesmo corte de uma categoria sozinha.

**Retomada por `filtros_hash`**, que cobre os filtros E a lista de categorias. É o que torna seguro
chamar de 15 em 15 minutos — e o que permitiu migrar do PC para o Railway no meio de uma varredura
sem repagar nada.

### O freio de espaço, e por que ele existe

A fila inteira são **2.033 MB** de `src_candidates` (794 B/linha, medido) num banco cujo plano free
corta em 500 e vai a **somente-leitura** — o que para o worker inteiro: pedidos, finanças,
dashboard. `settings.src_max_candidatos` (330.000, ~250 MB) freia antes, somando candidatos + fila
do bot, porque a fila é candidato futuro. Pela conta, a varredura para no meio de **Brinquedos e
Jogos**; Cozinha e Casa só entram com mais espaço.

**Parar de varrer é barato; perder a operação não.**

As saídas medidas, em aberto: segundo projeto free do Supabase só para o sourcing (500 MB
dedicados, e isola o raio de explosão — hoje encher `src_candidates` derruba as vendas junto);
podar por EAN brasileiro entre ramos (14,5% passam, mas o pico é o ramo inteiro ANTES da poda, e
`Casa` sozinha são 390 MB de pico); ou o Pro, 8 GB por US$ 25/mês.

**Onde há MB fácil, quando apertar: `src_searches.asins`.** Medido em 16/09, o array custa **23 B
por ASIN** (360 kB para 15.045 ASINs) — o plano inteiro projeta **~62 MB a 31%**, ~25 MB a 13%. São
3% do problema, então NÃO vale mexer agora; fica anotado porque é a fonte de espaço mais barata do
sistema quando o freio bater. Diferente de `category_tree` e `image_url`, ninguém consulta o array
no dia a dia.

A regra de poda seria: zerar `asins` das buscas em que TODOS os ASINs já estão em `src_candidates`,
mantendo `total_results`, `returned`, `tokens_consumed` e `category_ids` — que é o que responde
quanto a busca custou e o que ela cobriu. O array só é insubstituível enquanto houver ASIN dele
esperando o bot: é dele que sai a refilagem se o detalhamento falhar num dia específico.

### A taxa de aprovação real é metade do estimado

O plano usa 31%, o pior caso das nove sondagens. As primeiras buscas reais com o filtro atual deram
**7,9%** (Bem-Estar Sexual), **14,1%** (Dietas e Nutrição) e 15,2% (Máscaras). Se ficar em ~13%, o
plano inteiro cai para uns 13 dias e os 2.033 MB viram ~850 — o que muda a decisão sobre Cozinha e
Casa. **Recalibrar `settings.src_taxa_aprovacao_max` depois de ~10 buscas reais**, não antes.

### A marca virou chave calculada (0050)

`src_brands` era um dicionário mantido pelo bot e **100% derivável**: as 2.736 linhas eram
exatamente os 2.736 `brand_id` de `src_candidates`, zero órfãs, e `site`/`cnpj`/`is_manufacturer`
todas vazias. Pior, a normalização do bot mantinha espaço e pontuação, então **3 marcas estavam
partidas em duas chaves** e 37 tinham grafias soltas.

`marca_chave()` tira tudo que não é letra ou número. Conferido contra as 2.736: funde exatamente 3
pares corretos e nenhuma marca distinta. O estrago que isso corrigiu:

```
PAMED     73 produtos   PA MED | P.A. MED | PAMED | P.A.MED | Pamed
GTECH     56 produtos   G.Tech | G-TECH | G-Tech | G Tech | G TECH | Gtech
BIC       41 produtos   BIC. | BIC
```

Marca partida não é detalhe: ela divide a contagem na fila de prospecção e faz a mesma empresa
aparecer duas vezes para procurar fornecedor. A tabela e `src_candidates.brand_id` **foram
dropadas** — dava para fazer a limpeza inteira porque o bot estava parado. `brand_raw` passa a ir
**cru**, como o Keepa devolve; a `v_src_brands` escolhe o rótulo pela grafia mais frequente.

Duas views ficaram mais simples de quebra: `v_src_marcas_que_ja_vendo` perdeu o truque do
`names_seen` (a chave É a normalização, dos dois lados) e `v_src_marcas_variantes` parou de sugerir
pares que a chave já uniu.

### As decisões de filtro, e por que mudaram

A varredura de 14/09 foi **descartada e refeita**. Os filtros de então não tinham sido aplicados de
forma uniforme, e dois deles cortavam justamente o que interessa:

| filtro | era | virou | por quê |
|---|---|---|---|
| preço | R$ 50–800 | **R$ 50–1.500** | ticket alto de saúde ficava fora |
| avaliações | ≤ 300 | **sem limite** | 4 dos 5 campeões de venda tinham >300; o filtro cortava a prova de que o produto gira |
| nº de ofertas | ≥ 4 | **sem limite** | ver abaixo |

**O filtro de ofertas custava 60× o nicho do dono.** Ele tinha razão de ser — produto com oferta
única costuma ser marca própria com Brand Registry, em que não dá para anunciar. Mas medido contra
o catálogo completo da Copespuma (72 produtos, export de marca sem filtro), a base tinha achado
**6**, e o filtro respondia por **58 dos 66 perdidos**. Nas 5 categorias de Saúde: Acessibilidade
devolvia 2 de 1.171 reais, Mobilidade 7 de 465. Decisão do dono: tirar e separar depois, com
`offer_count` na mão — filtro do `/query` é de graça, mas o que ele corta não volta.

### O que virou SQL, e por quê

`origem_ean` (0039) é **coluna gerada**: classifica o prefixo GS1 e se corrige sozinha. Era script
que GRAVAVA `status='descartado'` — e com 3.780 dos 8.720 sem EAN, marcava todos como "produto
importado", afirmação falsa. Como coluna calculada, `sem_ean` é o que é: desconhecido.

`v_src_marcas_a_prospectar` (0042) conta **só produtos de EAN brasileiro**. A fila anterior ordenava
por contagem bruta e punha no topo AIRCUTE (156 produtos), JOBST (136) e CHARMKING (117) — nenhuma
com um único produto nacional. Removida na 0043 para não ser usada por engano.

`sku_map.brand` (0041) vem do **Catalog Items da Amazon** (`summaries.brand`, na mesma chamada que o
`listings` já fazia). Antes a marca dos SKUs do dono era deduzida do título, e casava "Minha" com
ca-MINHA-da, "MINI" com alu-MINI-o, "MOBIL" com i-MOBIL-izadora: de 32 marcas apontadas como "já
vendo dessa", 2 eram verdade — e a mais valiosa (PA MED, 69 produtos) não era achada. Lição:
**quando o casamento aproximado precisa de regra sobre regra, falta chave, não esperteza.**

⚠️ **O `brand` da Amazon diz o que o ANÚNCIO declara, não quem fabrica.** O SKU `201901-almpratica`
é uma almofada Perfetto e a Amazon registra a marca como "Jheppbay" — mesma marca de pilhas de
aparelho auditivo e de um nebulizador. É ruído aceito: o dono decidiu conviver com isso.

### A árvore de categorias, mapeada (0044/0045)

Até 15/09 a escolha de categoria era herdada: as 10 varridas vieram da sessão 6 **sem lista de
alternativas registrada**. `src_categories` agora tem a árvore de nível 1–3 da Amazon BR —
**28 raízes, 30 nós intermediários, 396 subcategorias**, por **~45 tokens**.

O `/category` custa **1 token por chamada, até 10 ids** (o `/query` custa 10 + 1 por 100 ASINs), e
devolve muito mais que a contagem: `sold_by_amazon_pct`, `avg_offer_count_new`, `seller_count`,
`brand_count`, `top_brands`, ticket médio. `mapear-categorias.mjs` é retomável e guarda tudo.

**`sold_by_amazon_pct` é o campo que mais decide**, e a variação é enorme:

| categoria | %Amazon | ofertas | ticket |
|---|---|---|---|
| Livros › Direito | **70,6%** | 5,3 | R$ 116 |
| Ferramentas › Ferramentas Manuais | **35,4%** | 1,8 | R$ 210 |
| *as 5 de Saúde já varridas* | *8–18%* | | |
| Casa › Móveis | **3,8%** | 1,2 | **R$ 738** |
| Moda › Produtos Divertidos e de Nicho | **1,0%** | 1,1 | R$ 185 |

**`Casa › Móveis` é o achado:** 349.570 produtos, Amazon em 3,8%, 1,2 ofertas de média e ticket de
R$ 738 — 40× o tamanho das cinco categorias de Saúde somadas, e nunca foi varrido. É onde estão os
colchões da Copespuma.

E **Ferramentas decepciona**: o dono pediu o nicho (chave de fenda, alicate), mas `Ferramentas
Manuais` tem 35,4% de buy box na mão da Amazon — a pior das seis subcategorias do ramo. Nenhuma
fica abaixo de 25%. A única que passa é `Materiais de Pintura` (6,2%, 53 mil produtos).

**Sondagens de 15/09** (`sondar-categoria.mjs`, ~11 tokens cada): quantos passam nos filtros atuais.
Ferramentas Elétricas e Manuais **46.400**, Artigos para Festa **23.000**, Ferragens **20.700**,
Proteção e Segurança **16.800**, Jogos e Acessórios **16.600**. Qualquer uma sozinha é maior que as
8.740 de Saúde — varredura dessas exige fatiar por faixa de preço, e o bot levaria dias no teto de
10 mil/dia da UI.

⚠️ **Dois números diferentes que é fácil confundir:** `product_count` (do `/category`) é quanto
EXISTE; `total_results` (do `/query`) é quanto PASSA nos filtros. Mobilidade tem 2.667 e 465 — e,
com o filtro de ofertas que existia até 15/09, eram 7.

⚠️ **O `/token` tem atraso.** Seis chamadas em 3 segundos esgotaram o bucket enquanto ele ainda
reportava saldo positivo, e a seguinte saiu com zero devolvendo lista **vazia, sem `error`**. O
saldo corrente tem de vir do `tokensLeft` que toda resposta traz, e **conferido antes de CADA
chamada, não antes do lote**.

### Contato de fornecedor que o dono já tem: entra à mão em `src_suppliers`

Acontece sempre — ele conhece a empresa ou pegou o número no WhatsApp dele; 4 dos 55 vieram assim.
**O modelo de `insert` pronto está na skill `prospectar-fornecedores`, §4b**, com os CHECKs
explicados. Os três que mais pegam: `whatsapp` em E.164 e nunca 0800; `whatsapp_evidencia`
obrigatório junto do número (use `informado_por_telefone` quando foi o dono que confirmou);
`source_urls` é NOT NULL por LGPD — sem URL, `array['informado pelo dono']`.

E `searched_at = now()`, senão a marca volta na fila como se nunca tivesse sido procurada.

### A prospecção de fornecedor VAI SER REFEITA

Os scripts foram apagados (`fornecedores.mjs`, `normalizar-marcas.mjs`, `filtrar-importados.mjs`,
`importar-keepa-csv.mjs`) — os três primeiros porque viraram view, o último porque o bot faz.
**`src_suppliers` continua com as 55 linhas**, incluindo 4 contatos que o dono achou à mão
(Camesa, Laço Bebê, Zagonel, BIC) e que não voltam sozinhos.

A skill `.claude/skills/prospectar-fornecedores/` foi **mantida**: ela não é o encanamento, é o que
se aprendeu — o padrão de busca que funciona ("seja um revendedor"/"televendas", nunca "contato"),
a regra do 0800, a da evidência de WhatsApp, e as armadilhas medidas (resumo de busca inventa
telefone; diretório erra o canal; canal de transmissão do WhatsApp não é contato; 8 dígitos não é
número truncado quando a fonte é o próprio WhatsApp).

**A hipótese para o desenho novo:** o bot de navegador do dono. Das marcas em que a prospecção
automática falhou em 15/09, **cinco falharam por bloqueio técnico** (Zagonel só JS, Camesa 403,
lojaelba 403, Deca 403, Docol) — e o dono resolveu três em segundos com o navegador aberto. O bot
tem navegador de verdade e já lê e escreve no Supabase.

## Estado atual (13/09/2026, sessão 5 — leia isto primeiro)

**O backfill do `orders` TERMINOU e deu certo.** 12.831 pedidos, histórico de **17/09/2025 até
hoje**, `items_synced=false` zerado, 12.868 itens. O `git push` que estava represado foi feito
(`8475096`), então Railway e Vercel estão na versão nova. Nada mais está travando deploy.

**O `refresh_dashboard()` falhou mesmo — era estrutural, como previsto.** Os logs do Railway
mostravam `canceling statement due to statement timeout` em todo job, inclusive no
`refresh_ml_dashboard`. Resultado: `mv_order_item_margin` estava parada em **2.725 linhas** contra
~11.276 itens elegíveis, e **o site mostrou números errados o dia inteiro** (12/09 aparecia com 10
unidades e R$ 175 de margem; o certo era 15 e R$ 306).
Corrigido pela **migration 0026** (aplicada): um `refresh` por função, com `statement_timeout` no
corpo da função, e o worker chamando passo a passo (`lib/syncRun.ts`) — um passo lento não derruba
mais os outros e o log diz qual estourou. Depois dela: **11.225 linhas**, margem começando em
17/09/2025, batendo com o primeiro pedido.

✅ **RESOLVIDO no mesmo dia: o banco saiu de ~513 MB para ~200 MB.** `financial_events` caiu de
**373 MB para 73 MB** depois do `prune_raw()` + `vacuum full` (121.591 linhas com o `raw` podado,
18.154 mantidas na janela de 45 dias, total 139.745 — conferido contra as contagens de antes,
nenhuma linha perdida). Como fazer de novo: ver o rodapé da 0027, **um comando por aba**.

⚠️ **E voltou em três dias: 94 MB em 16/09.** A poda diária funciona e mesmo assim a tabela cresce,
por um motivo estrutural que a 0027 não resolvia: `update ... set raw = null` **não libera espaço**
— escreve linha nova e deixa a antiga morta, do tamanho original. Só o `VACUUM FULL` devolve ao
disco, e ele precisa de espaço livre do tamanho da tabela justamente num banco sem espaço.

**Migration 0047 ataca a causa:** o `finances.ts` parou de gravar `financial_events.raw` (a coluna
some do insert; `saveRaw` → `raw_payloads` continua igual, é a cópia crua de 90 dias), o autovacuum
das duas tabelas que mais giram passou de 20% para 2%, e as 17.958 linhas que ainda tinham `raw`
foram zeradas — com backup em `backups/financial_events_raw_2026-09-16.ndjson` (25,9 MB, fora do
git) antes. A coluna fica no schema, nula: removê-la enquanto o worker antigo estiver no ar quebra
o insert. **Ordem: deploy primeiro, 0047 depois, VACUUM FULL manual por último.**

**O limite de 500 MB é o teto do sourcing, e a conta não fecha.** `src_candidates` custa **794
bytes por linha** (medido em 16/09 com 8.739 linhas). A varredura planejada traz ~2,7 milhões de
produtos = **2,16 GB**. Com o banco em 244 MB, cabem ~322 mil. Nem podando tudo que não tem EAN
brasileiro (14,5% passam → 394 mil linhas → 313 MB) a seleção inteira cabe. As saídas medidas:
cortar `image_url` e `category_tree` e truncar `title` em 80 leva a linha para ~557 B (219 MB para
os podados, cabe apertado); varrer ramo a ramo e podar entre eles, sabendo que o pico é o ramo
inteiro antes da poda (`Casa` sozinha traz ~700 mil = 390 MB de pico, não cabe); ou o Pro (8 GB,
US$ 25/mês). Decisão em aberto.

O histórico do problema, porque a causa continua valendo:

⚠️ **O banco estourou o free tier do Supabase: 0,513 GB contra o limite de 0,5 GB.** Passar do
limite coloca o projeto em **somente-leitura**, o que para o worker inteiro — é o item com prazo.
Não tem relação com o timeout (um é disco, outro é CPU), mas os dois vieram do backfill.
Onde está o espaço, medido linha a linha: `financial_events` ~167 MB (139 mil linhas), `raw_payloads`
~17 MB, `amazon_orders` ~16 MB, `amazon_order_items` ~11 MB. **77% de cada linha de
`financial_events` é a coluna `raw`** — que nenhuma view lê (conferido em todas as migrations; as
únicas colunas `raw` realmente consumidas são `amazon_order_items.raw` na 0011 e `ml_orders.raw` na
0022) e que ainda é duplicada: um item com 6 tipos de taxa grava 6 linhas com a mesma `ItemFeeList`.
A **migration 0027** cria a política de retenção (`raw_retention`), a função `prune_raw()` e o job
`prune` (cron 04:45). **Falta aplicar, e falta o `VACUUM FULL` manual** — é ele que devolve o disco;
`delete`/`update` só marcam as linhas como mortas. O passo está no rodapé da 0027.

**Vendas com custo zero — a causa, não os números.** ⚠️ As contagens e valores que este bloco
trazia foram medidos com histórico PARCIAL e não valem mais (ver o aviso no topo do arquivo).
O diagnóstico estrutural continua válido, e é o que importa. Três causas, e só a primeira era bug:
1. **SKUs que não existiam em `sku_map`**: `BUBA-TAPETEARCOIRIS`, `BUBA-BENTOBOX`,
   `BUBA-TAPETEBABYDINO`, `BUBA-TAPETEMAR-VT`, `OU-GUARDABAMBU-VT`, `HIPBANDFL64-VIT`. O `listings`
   só traz anúncio **ativo**; anúncio encerrado some do relatório e as vendas ficam. Como o custo
   nasce de `sku_map → product_id → lote`, essas vendas nunca teriam custo — e Configurações nem
   conseguia mostrá-las para vincular. Corrigido: `seedSkuMap()` em `jobs/orders.ts` semeia o
   `sku_map` pelas próprias vendas (`on conflict do nothing`, nunca toca em SKU já cadastrado), e a
   **migration 0028** faz o mesmo para o histórico + cria `v_sku_sem_vinculo`.
2. 6 SKUs em `sku_map` com `product_id` nulo (`ADIP-SUPER-FBA`, `DOHLER-BRANCA`, `DOHLER-ROSA-CLARO`,
   `DOHLER-ROSA-ESCURO`, …) — vinculáveis pela tela hoje; é decisão de cadastro, não código.
3. Vendas com vínculo certo e fila FIFO esgotada — resíduo esperado.

**Conferência do FIFO ainda não feita.** `v_cost_compare_monthly`/`_product` liam `v_sale_cost` ao
vivo (reconstrói a fila dos dois canais a cada SELECT) e estouravam o timeout. A **migration 0029**
troca para `v_sale_cost_cached`. Falta aplicar e então, enfim, revisar o FIFO.

**Efeito colateral da 0026 — já corrigido.** Vincular um SKU em Configurações passou a levar ~1 min
por clique. Não foi regressão: `linkSku` sempre chamou `refresh_dashboard()` pelo PostgREST, mas até
a 0026 a função **morria nos 8 s** — parecia instantâneo porque não fazia nada, e o cache nunca
atualizava. Agora executa de verdade. O worker ganhou **`POST /refresh?canal=amazon|ml`** (responde
202 e refresca em background, sem limite de HTTP) com **coalescência** em `agendarRefresh()`:
enquanto um refresh roda, os pedidos que chegam viram UM refresh extra no fim — vincular 12 SKUs
custa 2 refreshes, não 12. As server actions dos dois canais chamam o worker, com fallback para o
RPC direto quando não há `WORKER_URL`. O `update` sempre commitou antes do refresh, então nenhum
vínculo dependeu dessa espera.

**Custo real do refresh, medido em produção (13/09/2026)** — o refresh **nunca** é incremental:
`refresh materialized view` reconstrói a view inteira do zero, e `concurrently` não ajuda nisso
(monta a versão nova completa e depois aplica a diferença: mais CPU, em troca de não travar leitura).

| passo | tempo |
|---|---|
| `mv_product_unit_cost` | 1,5 s |
| `mv_sale_cost` (fila FIFO dos 2 canais) | 26,6 s |
| `mv_order_item_margin` | 47,4 s |
| `mv_ads_spend_daily` | 18,0 s |
| `mv_ml_order_item_margin` | 2,5 s |

≈ **94 s** por refresh completo da Amazon. Note que `mv_sale_cost` e `mv_order_item_margin` **nunca
couberam nos 8 s** — o FIFO já nasceu (0025) custando muito mais que isso, então o `mv_sale_cost`
provavelmente jamais foi refrescado pelo worker antes da 0026. O backfill não criou o problema, só
o tornou visível.

Como `refreshDashboard` rodava ao fim de **cada** job, eram ~32 refreshes/dia ≈ 50 min de CPU
recalculando o mesmo ano — e o ciclo `orders` → `finances` do cron disparava dois completos com
segundos de diferença, o primeiro jogado fora. Corrigido em `lib/syncRun.ts`:
- **agregação por tempo** (`agendarRefresh` + debounce de 60 s, `REFRESH_DEBOUNCE_MS`): jobs que
  terminam na janela entram no mesmo refresh; `orders` + `finances` viram um só. O job não espera
  mais o refresh — se o worker reiniciar na janela, perde-se aquele refresh e o próximo job refaz
  (matview velha é foto antiga, nunca dado corrompido).
- **passos sob demanda** (`passosPara`): só refresca o que aquele conjunto de jobs pode ter mexido.
  `mv_ads_spend_daily` entra em `ads` **e** em `finances` — a view lê `ads_daily` e também
  `financial_events` (`%Advertising%` / `ProductAdsPayment`), que é o fallback de quando não há Ads
  API; prendê-la só ao job `ads` congelaria esse fallback.
- `flushRefresh()` força e aguarda, para o CLI (`npm run sync`), cujo processo morreria antes do timer.

Se um dia isso voltar a doer, o passo seguinte é materialização **incremental** (atualizar só os
dias tocados, virando tabela com merge em vez de matview). É reescrita séria e o FIFO complica:
mexer num lote antigo muda o custo de tudo que vem depois dele.

### Migrations: nada pendente
**0026 a 0031 todas aplicadas e validadas em 13/09.** Saúde conferida no fim da sessão: banco em
~200 MB (limite 500), refreshes passando (`refresh_mv_sale_cost` ~29 s, `refresh_mv_product_unit_cost`
~1 s), matviews em dia, `v_product_alias_candidatos` vazia, e nenhum job com erro real — só dois
`interrompido (worker reiniciou)`, consequência normal de deploy.

## Revisão do FIFO com o histórico completo (13/09/2026) — feita

Com a 0029, `v_cost_compare_monthly`/`_product` voltaram a responder (1,2 s). Resultado sobre
12.482 unidades da Amazon + 836 do ML:

| | FIFO | Reposição | Diferença |
|---|---|---|---|
| Amazon | R$ 1.152.119 | R$ 1.153.756 | +R$ 1.636 |
| ML | R$ 69.063 | R$ 71.313 | +R$ 2.250 |
| **Total** | **R$ 1.221.183** | **R$ 1.225.069** | **+R$ 3.886** |

**A decisão de usar FIFO está validada, mas pelo motivo certo:** no agregado ele quase não muda nada
(0,32%) — a simulação de 12/09 previa +R$ 4.379 sobre 5.325 pedidos e deu +R$ 3.886 sobre 12.831,
ou seja, se sustentou. O valor do FIFO aparece **mês a mês**, onde a diferença oscila de −R$ 1.308
(dez/2025) a +R$ 2.891 (fev/2026). O total esconde; o mês mostra. Onde mais diverge por produto:
linha MY BABY (custo subiu de ~R$ 146 para R$ 160 → FIFO cobra menos, +R$ 14,9 mil de margem) e
SHIAFOOT no sentido inverso (FIFO R$ 89,48 contra reposição R$ 80,00 em 1.021 un → −R$ 9.679).

### Unidades sem lastro: a causa é produto duplicado no cadastro, não falta de nota

⚠️ As contagens deste bloco são de histórico PARCIAL e não valem mais. A **causa** vale, e foi o
que gerou a migration 0030:

- **ALMOFADA SHIATSU BASIC** — está partida em dois `product_id`:
  `7898944749627` (EAN, 1 lote de 105 un em jul/2026, é o que tem o SKU `ALMOFSHIATSU`) e
  `FORN:14243761000189:550B` (3 lotes, **285 un**, out/2025→jan/2026, **sem SKU nenhum**). É o mesmo
  produto: parte das notas veio sem GTIN e a `nfe_product_key()` (0007) caiu para `FORN:cnpj:codigo`.
  O valor que este arquivo listava como "Almofada Shiatsu comprada e nunca vinculada a anúncio"
  em capital parado era exatamente esse lote. **Não é capital parado: é contagem dupla.**
- **ANDADOR ARTICULADO - 3 BARRAS** — sem lastro com os comprados todos num `product_id` só. Ou
  existe outro cadastro duplicado com nome diferente, ou vende mais do que compra. Não investigado.
- **BANQUETA DE HIGIENIZACAO D1** (`BCO-D1-VIT`) — 20 vendidas, **zero lotes**, custo R$ 0,00.

**Resolvido pela migration 0030 (`product_aliases`)** — escrita em 13/09, **falta aplicar**.
Tabela de equivalência + `resolve_product_id()` aplicado na origem, em `v_purchase_items` e
`v_products`. Como produto é a chave derivada da nota (`nfe_product_key`, 0007) e essas duas views
são a base de tudo (`v_purchase_lots` → `v_product_stock` → `v_product_unit_cost` → `v_sale_cost`
/FIFO → margens → P&L), resolver ali propaga sozinho: nenhuma outra view precisou ser tocada.

- `add_product_alias(alias, canonical, motivo)` grava a equivalência **e** reaponta os SKUs que
  usavam o cadastro duplicado — os dois têm que andar juntos, senão o vínculo fica órfão quando o
  alias some de `v_products`.
- `v_product_alias_candidatos` acha os próximos casos. **Validada contra os 137 produtos reais**:
  apontou exatamente os dois pares verdadeiros e o filtro do EAN (um lado com, outro sem) barrou
  11 grupos de falso positivo — CORRETOR POSTURAL M/G/GG/XGG, TIPOIA VELPEAU P/M/G/GG, MY BABY
  azul/branca/rosa, CADEIRA D400 T44/T48… Sem esse filtro, a view proporia fundir tamanhos e cores.
- Já traz os dois casos existentes: Almofada Shiatsu (285 un) e **Fita de Silicone Kelogel**
  (`20X3` vs `20X3CM`, 15 un órfãs contra 520) — este segundo foi achado pela própria heurística.

## Publicidade: a cobrança não é o gasto diário (0031)

Investigando "dias muito negativos" em 13/09 descobriu-se que **os 8 dias mais negativos do ano
inteiro eram todos dia de cobrança do cartão**. Em 24/04/2026 os itens vendidos somam margem
POSITIVA de R$ 190 e o dia aparecia com −R$ 2.162.

`v_ads_spend_daily` (0002) fazia `coalesce(a.spend, f.spend)` entre a Ads API e as Finances, e o
fallback das Finances **não é gasto diário — é a cobrança**, que a Amazon faz quando a conta acumula
~R$ 2.500 (os valores travados em 2.500,86 / 2.501,67 / 2.502,81 denunciam o limite):

| origem | dias | total | média/dia | período |
|---|---|---|---|---|
| `ads_api` | 92 | R$ 18.315 | R$ 199 | 13/06/2026 → hoje |
| `finances` | **26** | R$ 42.996 | **R$ 1.654** | 21/09/2025 → 08/06/2026 |

Nove meses espremidos em 26 dias; os outros ~250 ficaram com ads = 0 (margem otimista demais).

**O histórico diário desse período não é recuperável**: a Ads API não devolve relatório além de ~95
dias — é por isso que `ads_daily` começa em 13/06 (`jobs/ads.ts` limita a `min(BACKFILL_DAYS, 90)` e
o primeiro backfill correu em 11/09/2026). **Daqui para frente não se perde mais nada**: `ads_daily`
é tabela, o job só faz `upsert` e reprocessa apenas D-14..D-1, então o histórico só acumula.

A **0031** — **aplicada e validada em 13/09** — faz duas coisas: rateia cada cobrança pelos dias desde
a cobrança anterior (o período que ela cobre) e corta o fallback explicitamente no primeiro dia com
dado da Ads API. A `source` marca esses dias como `finances_rateado`, para o dado nunca se passar por
medição. Resultado conferido no banco, idêntico à simulação feita antes de escrever a migration:

| origem | dias | total | por dia (min / média / máx) | período |
|---|---|---|---|---|
| `finances_rateado` | 271 | R$ 44.252,87 | 1,93 / 163,29 / 500,17 | 15/09/2025 → 12/06/2026 |
| `ads_api` | 92 | R$ 18.315,51 | 11,03 / 199,08 / 850,79 | 13/06/2026 → 12/09/2026 |

Os 8 dias que eram os piores do ano **viraram todos positivos** (24/04: −R$ 2.162 → +R$ 1,85;
17/04: −R$ 1.392 → +R$ 796). Dias com margem negativa no ano inteiro: **14**, e agora são dias
genuinamente ruins. Sem picos residuais (o maior dia rateado é R$ 500) e sem data duplicada entre as
duas origens, que quebraria o índice único de `mv_ads_spend_daily`.

O corte explícito não é luxo: a Amazon **continua** cobrando ~R$ 2.500 a cada ~10 dias (8 cobranças
entre 17/06 e 02/09). Hoje elas não entram por acaso, porque há veiculação em todos esses dias — se
as campanhas forem pausadas e uma cobrança cair num dia sem veiculação, entram R$ 2.500 fantasma.

Conferência que dá confiança: no período com as duas fontes, as cobranças somam R$ 17.580
(17/06→02/09) contra R$ 18.315 da Ads API (13/06→12/09). Batem.

## Auditoria: o que da sessão 5 valia para o Mercado Livre (13/09)

| item | ML |
|---|---|
| 0026 refresh em passos | já cobria (`refresh_mv_ml_order_item_margin`) |
| 0027 retenção/prune | global |
| 0028 SKU que vendeu sem anúncio ativo | **não é necessário** — `mlItems.ts` já busca `active`, `paused` **e** `closed`, então anúncio encerrado nunca some |
| 0029 cost_compare do cache | compartilhado (`v_sale_cost` é dos dois canais) |
| 0030 product_aliases | herda de graça — a resolução é em `v_purchase_items`, e a fila FIFO é única |
| `POST /refresh` + coalescência | já cobria (`canal=ml`) |
| período personalizado + agrupamento | **faltava; feito agora** em `/ml` |
| 0031 rateio de ads | **não é necessário** — a cobrança de publicidade do ML é diária (entra um dia depois do gasto), medido R$ 2,68/dia de média, sem blocos. O `coalesce(-a.ads_cost, o.ads_spend, 0)` da 0023 está adequado |

**Achados novos no ML, ainda abertos:**
- `ml_ads_daily` só vai até **14/06/2026** para trás (mesmo limite de API da Amazon). O gasto de ads
  aparece zerado de set/2025 a mar/2026 — ou não havia campanha, ou o faturamento não capturava.
  Total do ano: só R$ 1.528, então distorce pouco. A tela avisa quando o período tem dado sem API.
- **4 anúncios do ML sem `product_id`** (6 linhas em `ml_items`, porque um tem 3 variações).
  ⚠️ O impacto medido era de histórico parcial; recalcular antes de usar. Os candidatos procurados
  nas notas continuam valendo:
  - `MLB4204337405` *Elevador Assento Vaso Sit 5* → **`FORN:17809349000171:SITV`** "ELEVADOR DE
    ASSENTO SANITARIO SIT V CARCI" (2 un, R$ 189). "Sit 5" e "SIT V" são o mesmo (V romano);
    candidato forte, confirmar e vincular.
  - `MLB5770909492` *Estetoscópio Eternity Malbec Grafite* → existe `7898523734433` "ESTETO BIC
    ETERNITY III DUP ALL BLACK" (R$ 156,88), mas a cor não bate. Não vincular sem confirmar.
  - `MLB5689473686` *Lençol Capa Plástico Solteiro* (vende a R$ 35,15) → nenhum protetor das notas
    bate; o mais próximo custa R$ 58,15, mais caro que o preço de venda.
  - `MLB4199932969` *Faixa Abdominal 3 Gomos* → **nenhuma nota**, em nenhum fornecedor. Repare que
    na Amazon o `FAIXA-3ELAST-GG` também ficou sem produto: **é o mesmo item nos dois canais e não
    existe nota dele**. Ou nunca foi comprado por NF-e, ou é fornecedor fora do `itens_nfe`.
- **Margem do ML caiu para 2,3% em ago/2026** (R$ 6.123 de receita, R$ 140 de margem), contra 18,6%
  em out/2025. O canal inteiro rendeu R$ 12.445 no ano sobre R$ 132.827 de receita.

⚠️ **Armadilha de sinal entre canais**: `ads_spend` é **positivo** na Amazon (`v_daily_pnl`) e
**negativo** no ML (`v_ml_daily_pnl`, `coalesce(-a.ads_cost, …)`). As duas views estão internamente
corretas — `net_margin` soma no ML e subtrai na Amazon — mas qualquer código que atravesse os dois
canais precisa saber disso. Foi por isso que o `tacos` do ML é `-ads_spend / net_revenue`.

### Dois casos que NÃO são duplicidade de cadastro

**ANDADOR ARTICULADO - 3 BARRAS (`ANDHIDROL-VITT`, Hidrolight): faltam notas de compra.**
Investigado em 13/09 e descartadas as outras hipóteses. 352 vendas, **todas da Amazon** (zero no ML,
então a fila compartilhada não explica). Não é cadastro duplicado: os únicos outros produtos com
"andador" são o `Andador 02 barras` da Supermedy (202 un, SKU próprio `AND2B-SPMEDY`, 213 vendas) e
o `ANDADOR 3X1` da Mobil (10 un, sem SKU) — ambos distintos. Não é estoque anterior ao histórico:
o saldo começa **positivo** (+61 em out/2025, +78 em nov) e só vira negativo em dez/2025.
A curva acusa o buraco: lotes em set/2025 (12 un), out (96), nov (48), **depois cinco meses sem
nenhuma compra** até abr/2026 (40), enquanto saíram 200+ unidades — 106 só em dez/2025.
→ **Procurar as notas de compra de dez/2025 a mar/2026.** Até aparecerem, as 156 unidades são
valoradas pelo custo de reposição (R$ 86,99), que é razoável mas usa o preço de hoje para vendas de
um ano atrás — exatamente o que o FIFO existe para evitar.

**BANQUETA DE HIGIENIZACAO D1 (`BCO-D1-VIT`): 20 vendidas, zero lotes.** Único caso em que o custo
é realmente **zero** — `v_sale_cost` só cai para zero quando não há NENHUMA nota do produto
(`total_cost = covered_cost + descobertas × coalesce(avg_unit_cost, 0)`, 0024 L135). Nota nunca
lançada, ou produto cadastrado com outro nome nas notas.

### Armadilha do SQL Editor do Supabase (custou tempo em 13/09)
O editor envolve **múltiplos statements numa transação**, e `VACUUM` não roda em transação. Colar um
bloco com `select prune_raw(); vacuum full …;` devolve `ERROR: 25001` **e reverte o `prune_raw()`
junto** — a poda parece ter rodado (retorna as linhas) e não foi gravada. Com **um único comando na
aba**, o editor manda em autocommit e o `VACUUM` passa. Também não perca tempo com o truque de
forçar reescrita por `alter table … alter column raw type jsonb using raw::jsonb`: o Postgres
reconhece a conversão como trivial, pula a reescrita e o tamanho não muda (testado). E rode
`analyze` depois: a reescrita zera as estatísticas e sem elas o planejador passa a estourar timeouts.

## Estado da sessão 4 (13/09/2026, madrugada — histórico)

**`orders` rodando no Railway, sem supervisão.** Começou 13/09 01:17 UTC com `BACKFILL_DAYS=365`. A fase de pedidos
terminou: **12.827 pedidos** (de 5.325), histórico de **17/09/2025 até hoje** — o backfill de 1 ano funcionou.
Está na **fase de itens** (`getOrderItems`, 1 requisição por pedido a 0,5/s): 04:34 UTC faltavam 10.228 de 12.824,
**previsão de término ~10:20 UTC (07:20 BRT)**.

⚠️ **Não dar push / redeploy no Railway antes disso.** O upsert de pedidos grava `items_synced: false` para todo
pedido retornado pela paginação (`orders.ts`) e o cursor de `orders` ainda não existe. Um restart do worker portanto:
(a) mata o run, (b) refaz os 365 dias do zero — ~2h só de paginação, `getOrders` é 1 req/min — e (c) volta a `false`
os pedidos cujos itens já foram buscados. Custa o backfill inteiro.

Enquanto a fase de itens não acaba, **o custo FIFO continua inflado**: a margem nasce em `amazon_order_items`
(`v_order_item_margin` faz `from amazon_order_items`), então pedido sem item é casca — não gera margem, não conta
unidade, não liga em produto. A fila de lotes acha que os lotes velhos e caros seguem cheios. Não decidir preço até lá.

**`finances` estava quebrado desde o início do backfill — corrigido nesta sessão.** A Finances API recusa
(`400 InvalidInput`) qualquer intervalo maior que **180 dias**, e o job pedia os 365 de uma vez. Como o erro estourava
antes do `setCursor`, nenhum cursor era gravado e toda execução repetia os mesmos 365 dias e o mesmo erro — travado
desde 01:20 UTC, sem nunca sair de 38.134 eventos (13/06/2026 em diante). Não se resolveria sozinho.
Correção em `jobs/finances.ts` (commits desta sessão): período fatiado em **janelas de 175 dias** com o cursor
avançando por janela concluída (padrão do `traffic.ts`), e **upsert adaptativo** — `financial_events` tem 5 índices e
um `raw` jsonb gordo, e lote de 500 estourava o statement timeout de 8 s do Supabase com o `orders` escrevendo junto;
agora em timeout o lote é partido ao meio e reenviado. Rodado **da máquina local** para não redeployar o Railway.

**Backfill do `finances` CONCLUÍDO** (13/09 04:38 UTC, 12 min, `job ok`, 141.160 linhas gravadas): as 3 janelas
fecharam (até 07/03, até 29/08, até 13/09) e a distribuição mensal foi conferida — **contínua, sem buraco**, de
375 eventos em set/2025 (parcial, 1º evento em 21/09) a ~20,9 mil no pico de abr/2026. Total ~139.657 eventos contra
38.134 antes. Cursor em `2026-09-13T04:23:49Z`. Efeito colateral bom: **o `finances` do Railway se destravou sozinho**
mesmo sem o push — com cursor, a janela do incremental é de ~1 dia e cabe nos 180 até com o código antigo.

⚠️ O `refresh_dashboard()` no fim do job **falhou por statement timeout** (banco sob carga do `orders`), então as
matviews de margem/custo/ads seguem desatualizadas e o site mostra números velhos. O `orders` chama o refresh ao
terminar (`lib/syncRun.ts`) e deve resolver. **Se falhar lá também, aí é problema de verdade** — o refresh das três
matviews não cabe mais em 8 s e precisa virar refresh incremental ou rodar fora do job.

**No ar e funcionando:**
- Amazon: worker no Railway com cron completo; site na Vercel.
- **Mercado Livre**: canal inteiro em produção (migrations 0017–0023 aplicadas), telas em `/ml`, jobs no cron.
- **FIFO** (0024/0025 aplicadas): margem dos dois canais usa o custo do lote consumido; a coluna "Custo" das telas
  continua no custo de reposição. Impacto medido: +R$ 4.331 de margem histórica.
- **Bot do Telegram** (`@vittare_bot`): `alerts` (SQL puro) e `briefing` (Claude `claude-opus-5`). Chat privado
  `1037252258` e grupo Vittare `-5392658612`. **Falta colar `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` e
  `ANTHROPIC_API_KEY` no Railway** — confirmado em 13/09 que as duas primeiras estão vazias e a terceira não existe
  lá, então o cron do bot não roda em produção. Custo medido: US$ 0,22 por briefing (~US$ 7,50/mês com o semanal).

**Ajuste pendente no briefing:** o primeiro real saiu com 2.405 caracteres e invadindo o território dos alertas. Foi
escrito à mão um exemplo melhor (1.482 caracteres, 4 blocos, ordenado por impacto em R$) e o dono aprovou a direção —
falta refletir isso no prompt `SISTEMA` em `jobs/briefing.ts`.

**Por que faltavam vendas:** o backfill original foi de 90 dias, então o histórico de pedidos da Amazon começava em
**junho/2026** (os poucos pedidos de nov/25 a mai/26 são pedidos antigos que foram *atualizados* depois e entraram pelo
incremental). O ML tem o ano inteiro desde 13/09/2025.

## Ambiente de desenvolvimento no Windows (sessão 4)

A máquina do dono não tinha nada: repo clonado do zero, Git instalado por winget, chave SSH `ed25519` gerada e
adicionada ao GitHub. Três armadilhas que vão se repetir e custaram tempo:

- **O Controle de Aplicativo (WDAC) do Windows bloqueia executáveis novos.** Barrou o `ssh.exe`/`ssh-keyscan.exe` que
  vêm no Git for Windows e o `esbuild.exe`. Contornos aplicados: `git config --global core.sshCommand` apontando para
  `C:/Windows/System32/OpenSSH/ssh.exe`, e `npm install --ignore-scripts` (o postinstall do esbuild falha).
- **Sem esbuild não há `tsx`**, então `npm run sync -- <job>` e `npm run dev:worker` não rodam nesta máquina.
  O caminho que funciona é compilar e usar o JS puro: `npm run build -w packages/db && npm run build -w apps/worker`
  e depois `node apps/worker/dist/cli.js <job>`. `tsc` é JavaScript, não é bloqueado.
- **O MSI do Node falha com 1603** (elevação). Resolvido com o Node portátil em zip de nodejs.org, extraído em
  `%LOCALAPPDATA%\node-portable` — sem admin. Versão usada: v22.23.2.
- **`npm run build -w apps/web` NÃO roda nesta máquina** (descoberto na sessão 5). O WDAC bloqueia
  `@next/swc-win32-x64-msvc` e o `--ignore-scripts` deixa `@tailwindcss/oxide` sem binário nativo →
  `Cannot find native binding` ao compilar `globals.css`. **Não é erro de código**: é o mesmo
  bloqueio dos outros executáveis. O CLAUDE.md pede esse build ao fim da sessão; aqui o que dá para
  garantir é `npm run typecheck` (tsc é JavaScript puro, passa), e o build real acontece na Vercel.
  Se precisar validar o web localmente, faça pela Vercel (preview de branch).
- ⚠️ **Nunca edite `.ts`/`.tsx` com `Set-Content -Encoding utf8` no PowerShell 5.1**: ele grava BOM,
  e o BOM entra ANTES de `"use client"` / `"use server"`, que precisam ser a primeira coisa do
  arquivo. Aconteceu na sessão 5 em `MlRevenueChart.tsx` e `ml/configuracoes/actions.ts` — as server
  actions do ML poderiam ter parado de funcionar em produção sem erro de typecheck. Use as
  ferramentas de edição de arquivo, ou
  `[System.IO.File]::WriteAllText($p, $t, (New-Object System.Text.UTF8Encoding($false)))`.
  Para varrer: comparar os 3 primeiros bytes com `EF BB BF`.
- **`node` não está no PATH** de um shell novo. Prefixe:
  `$env:Path="C:\Users\thiag\AppData\Local\node-portable\node-v22.23.2-win-x64;"+$env:Path`.
- **Sem `psql` nem acesso direto ao banco.** As migrations são coladas no SQL Editor do Supabase à
  mão. Para inspecionar dados daqui, use a API REST com a `SUPABASE_SERVICE_ROLE_KEY` do `.env` —
  lembrando que ela herda o `statement_timeout` de 8 s (foi assim que a sessão 5 mediu tudo).

O `.env` local foi montado a partir das variáveis do Railway, **com as `ML_*` comentadas de propósito** — o refresh
token do ML é de uso único e um worker local com elas brigaria com produção.

## Estado atual (11/09/2026)

**Feito e compilando** (`npm run typecheck` e `next build` passam):
- Schema completo + views + RLS + custo pelas últimas N unidades compradas (0004).
- Worker completo para: listings (SKU↔ASIN↔EAN), orders (backfill + incremental), finances, fee_estimates, inventory, traffic. Ads = esqueleto documentado.
- Site com login, 7 telas, botão "Sincronizar agora", edição de regras (imposto, lead time, cobertura, alerta), vinculação manual de SKU → produto.

**Primeira execução real feita em 11/09/2026 (sessão 2).** Credenciais preenchidas em `apps/worker/.env` e `apps/web/.env.local`
(`WORKER_URL=http://localhost:8080` por enquanto). Supabase com migrations aplicadas, 1 tenant, 1 usuário/profile (owner).
Resultados dos jobs:
- `listings` OK: 79 SKUs; após correção do pageSize, 70 com EAN e 55 vinculados. Cabeçalho do relatório BR funcionou sem ajuste.
- `inventory` OK: 100 linhas.
- `orders`: ~2500+ pedidos em 90 dias. `getOrders` é limitado a ~1 req/min pela Amazon → backfill leva ~30 min só nas páginas,
  mais `getOrderItems` (0,5/s) por pedido. Roda em background.
- `traffic`: 3 janelas de 14 dias OK, depois `429 QuotaExceeded` em `createReport` (cota real é menor que o burst configurado).
- `fee_estimates`: 0 linhas na primeira vez porque depende de `amazon_order_items` (rodar depois de orders).
- `finances` OK: 38.044 eventos (90 dias).
- `ads` OK: 2.333 linhas (90 dias).

Ajustes feitos na sessão 2 por causa disso:
- `spapi/client.ts`: retry em 429 espera ao menos `1/rate` segundos e até 10 tentativas (antes desistia em ~1 min).
- `lib/syncRun.ts`: cursor é persistido mesmo quando o job falha (o cursor só é setado após dados gravados).
- `jobs/traffic.ts`: upsert + cursor por janela de 14 dias (progresso não se perde no 429).
- `jobs/orders.ts`: cursor avança logo após paginar; itens pendentes (`items_synced=false`) são retomados na execução seguinte.
- Para rodar o worker localmente é obrigatório `npm run build -w packages/db` antes (o worker importa `@amz/db/dist`).
- `jobs/listings.ts`: **bug corrigido** — `searchCatalogItems` devolve 10 itens por página por padrão; o lote era de 20 ASINs,
  então metade ficava sem EAN. Agora `pageSize: 20`, guarda todos os identificadores (EAN/GTIN/UPC) do ASIN e escolhe o que
  bate com a NF-e; normaliza GTIN-14 com zero à esquerda. Resultado: 70/79 com EAN, 55/79 vinculados (antes 35/26).
- **Ads API implementada** (`jobs/ads.ts`, reporting v3 `spAdvertisedProduct`, janelas de 31 dias, refaz D-14..D-1 a cada
  execução). Primeira execução: 2.333 linhas em `ads_daily` (90 dias). Tela Publicidade (`apps/web/app/(app)/publicidade`)
  com KPIs (gasto, vendas 7d, ACOS, ROAS, CTR), gráfico diário, tabela por campanha e por ASIN. Agregação de exibição em TS
  (`getAdsDaily`), a regra de negócio (gasto por dia no P&L) continua na view `v_ads_spend_daily`.
- **BLOQUEADOR ATUAL — migration 0005 pendente.** Com dados reais, `v_daily_pnl` demora > 8 s (agrega 38k eventos financeiros
  + recalcula custo por item) e o Supabase cancela por `statement timeout` → Visão geral, Produtos, Vendas diárias e Estoque
  vazios no site (o `queries.ts` engole o erro e devolve `[]`). `supabase/migrations/0005_performance.sql` cria índices,
  `mv_order_item_margin` (materialização), a view-porteira `v_order_item_margin_cached` (filtra por tenant, pois matview não
  tem RLS) e `refresh_dashboard()`; `v_daily_units`/`v_daily_pnl` passam a ler do cache. O worker chama `refresh_dashboard()`
  ao fim de orders/finances/fee_estimates/listings/inventory (`lib/syncRun.ts`). **Precisa ser colada no SQL Editor do
  Supabase** (não há acesso direto ao banco a partir deste ambiente). Depois: `npm run sync -- inventory` para popular o cache.
- **Migration 0006 (`0006_cost_cache.sql`)**: `v_sku_cost` levava > 8 s para o usuário logado (RLS degrada o plano de
  `v_product_unit_cost`) → tela Produtos vazia. Materializa o custo (`mv_product_unit_cost` + `v_product_unit_cost_cached`),
  `v_sku_cost` lê do cache, `refresh_dashboard()` atualiza custo e depois margem; `authenticated` pode chamá-la e o site
  chama ao salvar regras / vincular SKU. Porteiras usam `current_user not in (anon, authenticated)` para o refresh como postgres.
- **Migration 0007 (`0007_nfe_sem_gtin.sql`)**: `itens_nfe.ean = 'SEM GTIN'` era tratado como EAN → 6 produtos viravam um só
  e sumiam da lista de vínculo (ex.: Shiafoot). `nfe_product_key()` só aceita 8–14 dígitos como EAN; senão usa `produto_id`
  (`FORN:cnpj:codigo`) / `codigo_produto`. Esses produtos não têm EAN, então o vínculo é manual em Configurações (sugestão por título).
- **Migration 0008 (`0008_kits.sql`)**: `sku_map.units_per_sku` (default 1) para kits/fardos. `v_sku_cost` multiplica o custo
  pelo fator; `v_product_stock` conta o estoque do kit × fator (entra no N do custo). Já vincula `HIGIFRAL-FARDO 8` → Higifral C/05 × 8.
  Configurações → seção "SKUs vinculados" edita produto e fator; `linkSku` grava `units_per_sku`.
- **Migration 0009 (`0009_pending_orders.sql`)**: itens de pedidos Pending/Unshipped com `item_price = 0` ficam fora da
  margem (antes entravam com receita 0 e custo cheio). Vínculos feitos direto no banco na sessão 2: BIC0948-VIT → 7898523737281
  (CJ AP BIC, CBEMED), B20-VIT-NOVA → 7908598901118 (mesmo produto do B20-BANHO-SUPERMEDY).
- **Migration 0010 (`0010_sku_image.sql`)**: `sku_map.image_url`. O relatório de listagens vem sem `image-url` no BR; a imagem MAIN vem da Catalog API (`includedData=identifiers,images`) no job listings. Tela Produtos mostra miniatura.
- **Dark mode**: tokens em `:root` / `[data-theme=dark]` / `prefers-color-scheme` no `globals.css` (Tailwind v4 `@theme inline`),
  toggle claro/sistema/escuro na nav (`components/ThemeToggle.tsx`, localStorage `theme`, script anti-flash no `layout.tsx`).
  Gráficos usam `var(--chart-*)`. Regra: nunca cor fixa nos componentes; `text-bg` no lugar de `text-white` sobre `bg-ink`.
- **Migration 0011 (`0011_shipping_discount.sql`)**: frete grátis FBA = ShippingPrice + ShippingDiscount (Orders) e
  ShippingCharge + Promotion (Finances). Nova coluna `amazon_order_items.shipping_discount` (worker preenche; backfill do raw).
  Receita líquida abate `shipping_discount`; `total_fees` exclui eventos Promotion (senão conta 2×). Margem igual, receita/taxas/imposto corretos.
- **Preços / Buy Box (migration 0012)**: job `pricing` (Product Pricing `getItemOffersBatch`, 20 ASINs/req, cron a cada hora)
  grava `sku_pricing`; `v_sku_fee_profile` (comissão % + taxas fixas por SKU, eventos reais 90d, fallback fee_estimates);
  `v_sku_pricing` calcula margem no meu preço, no total da oferta em destaque (preço + frete dela), no "preço competitivo"
  (`getCompetitiveSummary` → referencePrices.CompetitivePrice) e no preço estimado para destaque (`getFeaturedOfferExpectedPriceBatch`,
  FOEP); `match_price` = FOEP válido, senão total da oferta em destaque. Ponto de equilíbrio = (custo + fixas) ÷ (1 − comissão − imposto).
  Botão "Igualar" na aba Produtos → server action → `POST /price` no worker → `lib/pricing.ts` (Listings Items
  `patchListingsItem`, `purchasable_offer`), auditoria em `price_changes`. Requer worker rodando (`npm run dev:worker`).
  `sku_map.price` = preço do relatório de listagens (fallback quando minha oferta não aparece nas ofertas).
- **Devoluções FBA (migration 0013)**: job `returns` (relatório `GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA`, 60 dias, cron 06:30)
  grava `fba_returns` (disposition SELLABLE/DEFECTIVE/…); `v_order_sku_returns` soma por pedido+SKU; `v_order_item_margin`
  cobra custo só de `quantity − sellable_qty` (item que volta vendável devolve o custo). Reembolso (Finances) segue descontado.
  `reports.ts`: fallback Latin-1 quando o TSV não é UTF-8 válido.
- UI: `components/SubmitButton.tsx` (useFormStatus: spinner → "✓ feito") em todos os forms com server action; `globals.css` força
  cursor pointer/hover em botões (reset do Tailwind v4 tira). Tabela de preços mostra a última linha de `price_changes` por SKU.
- **Deploy feito em 2026-09-12**: worker no Railway (`amzworker-production.up.railway.app`, Dockerfile, root `/`), site na Vercel
  (`vittare-overview-web.vercel.app`, root `apps/web`, env importada de `apps/web/.env.vercel` — gitignored). Repo GitHub
  `vinif00/vittare-overview` (remote HTTPS). Push → deploy automático nos dois.
- **Migration 0014**: `mv_ads_spend_daily` + `v_ads_spend_daily_cached`; `v_daily_pnl` lê do cache; `refresh_dashboard()` atualiza
  os 3 caches; worker também refresca após `ads`. Worker marca `sync_runs` "running" órfãos como erro ao subir.
- **Migration 0015**: `v_purchase_items` agrupa por (chave_nfe, produto) e aceita `tipo_movimento` bonificacao (custo 0) →
  custo unitário do lote = total ÷ (compradas + bonificadas). Ex.: joelheira 150@46,99 + 15 grátis = 42,72.
- **Migration 0016**: lote só de bonificação (custo 0) é anexado ao lote pago mais próximo (mesmo produto+fornecedor, ±30 dias);
  sem lote pago próximo continua grátis. **AP-PULSO-PAMED (custo 0) está CORRETO** — confirmado pelo dono: as 45 unidades
  foram 100% bonificação, não houve compra paga. Não "consertar" esse caso em sessões futuras.
- `jobs/traffic.ts`: a seção `salesAndTrafficByAsin` vem agregada na janela inteira (sem `date`), mesmo com
  `dateGranularity=DAY` → um relatório por dia; backfill limitado a 35 dias (createReport ≈ 1/min).
- `fee_estimates` OK após orders: 51 SKUs.
- Configurações → Mapa de SKUs: sugestão automática de produto por semelhança de título (`apps/web/lib/match.ts`),
  pré-selecionada no select (borda verde = forte, amarela = conferir). O usuário confirma com "Vincular".

## O que falta do usuário (bloqueadores)

1. ~~Tabela de compras~~ **Resolvido**: é `public.itens_nfe` (uma linha por item de NF-e de entrada). Views-ponte
   `v_purchase_items` / `v_products` em `0001_init.sql` já apontam para ela. Produto = EAN (não há tabela de produtos).
   Custo unitário = `preco_unitario_final` (já rateado com frete/impostos). Filtros: `nota_cancelada=false`,
   `considerar_estoque=true`, `tipo_movimento='compra'`, `status_nfe=100`. `itens_nfe` não tem `tenant_id`:
   as views usam `default_tenant_id()` (primeiro tenant) — trocar quando virar multi-tenant.
2. **Credenciais SP-API**: LWA client id/secret, refresh token, seller id → `.env` do worker.
3. **Supabase**: URL, anon key, service role key. Rodar as 3 migrations. Criar o usuário em Authentication e inserir em `profiles`.
4. ~~Ads API~~ **Resolvido (sessão 2)**: OAuth feito, `ADS_REFRESH_TOKEN`/`ADS_PROFILE_ID` no `.env`, job `ads` rodando. (Histórico: criar Security Profile LWA no developer.amazon.com,
   adicionar `http://localhost:8080/ads/callback` em Allowed Return URLs, atribuir o escopo `advertising::campaign_management`
   no Advanced Tools Center → My Apps, e rodar `npm run ads:auth` (gera ADS_REFRESH_TOKEN e lista ADS_PROFILE_ID).
5. **Alíquota de imposto** efetiva (`settings.tax_pct`) — pode preencher pela UI.

## Armadilhas de deploy (custaram tempo em 12/09/2026)

- **Vercel Hobby bloqueia commit cujo autor não tem conta GitHub.** Esta pasta estava com
  `user.email = vinicius.macedo@ifood.com.br`; o certo é `viniciusjmacedofreitas@gmail.com`
  (já corrigido no `git config` local). A linha `Co-Authored-By:` também pode ser lida como
  colaborador — evitar nos commits deste repo.
- **`process.env.NEXT_PUBLIC_*` em componente de cliente é congelado no build.** Mudar a variável
  na Vercel não tem efeito sem rebuild. Flags devem ser lidas no servidor (layout) e passadas por
  prop — foi o que se fez com `mlEnabled` no `Nav`. No Railway não há esse problema: o worker lê
  `process.env` em tempo de execução.

## Riscos conhecidos / onde a primeira execução pode quebrar

- `finances.ts`: os nomes de `FeeType`/`ChargeType` variam (ex.: `Commission`, `FBAPerUnitFulfillmentFee`, `Principal`, `ShippingCharge`). A view `v_order_item_fees_real` filtra por `ilike`; conferir com dados reais em `raw_payloads` e ajustar os filtros da view.
- `traffic.ts`: o relatório às vezes retorna `CANCELLED` quando não há dados no intervalo; tratado como erro do job — aceitável, mas pode virar "pular janela".
- `listings.ts`: colunas do `GET_MERCHANT_LISTINGS_ALL_DATA` no marketplace BR podem vir em português (`sku`, `asin1`, `item-name`…). Conferir cabeçalho real e ajustar `parseTsv` keys.
- `inventory.ts`: `getInventorySummaries` só cobre FBA. Estoque FBM (em casa) não é sincronizado; se necessário, calcular por compras − vendas (ver plano §4.1).
- `fees.ts`: usa `@ts-expect-error` num join do supabase-js; se gerar tipos com `supabase gen types`, remover.
- `orders.ts`: pedidos `Pending` chegam sem preço; o incremental refaz quando `LastUpdateDate` muda. Backfill via relatório (`ordersBackfillReport`) não implementado — para > 6 meses de histórico vale implementar.
- Fuso: `v_order_item_margin` converte `purchase_date` para `settings.timezone`; `v_ads_spend_daily` usa `America/Sao_Paulo` fixo.
- Vercel: o site usa cookies (dinâmico), fine. O `WORKER_URL` precisa ser público (Railway dá domínio).

## Próximos passos (21/12/2026)

0. **Cache das telas e navegação** publicados em 21/12/2026 (`05e445b`) na Vercel e no Railway. Conferir em produção o botão Atualizar e o tempo da tela Estoque depois do login.
1. **Ordenação das tabelas** publicada em 21/12/2026 (`e60e4a7`) na Vercel. Conferir em produção o clique no cabeçalho depois do login.
2. **Teste A/B** e **visual glass** sobem neste deploy (site + worker). Conferir em produção `/teste-ab` e o visual depois do login. Sem o worker novo, o teste fica na fila e o preço não muda.
3. **Reembolso (0089 + 0090)** publicado em 21/12/2026 (`c597b97`) na Vercel. Conferir em produção o texto da coluna Reemb. depois do login.

## Próximos passos (13/09/2026, sessão 5)

0. ~~Esperar o `orders`~~ / ~~`git push`~~ / ~~conferir o `refresh_dashboard`~~ **feitos na sessão 5.**
   Ver "Estado atual": o backfill fechou, o push saiu (`8475096`) e o refresh era estrutural mesmo → 0026.
1. ~~0027 + VACUUM~~, ~~0028 + vínculos~~, ~~0029 + revisão do FIFO~~ — **feitos em 13/09.**
2. **Bot em produção — virou o item mais importante.** Colar `TELEGRAM_BOT_TOKEN`,
   `TELEGRAM_CHAT_ID` e `ANTHROPIC_API_KEY` no Railway. O alerta nº 6 (`alerts.ts`, "vende mais do
   que comprou", `sem_lastro > 10`) é a **única rede de segurança automática** para o problema que
   custou mais caro nesta sessão: quando um produto se parte em dois cadastros ou uma nota deixa de
   entrar, esse alerta enxerga o sintoma em até um dia. Sem ele, tudo isso só aparece meses depois,
   numa revisão manual — foi exatamente o que aconteceu com a Almofada Shiatsu e o Andador.
3. **Procurar as notas do Andador Hidrolight (dez/2025 → mar/2026)** — conferir se ainda falta
   lastro depois do histórico completo; a contagem antiga não vale mais.
4. **Vincular o que sobrou**, com o impacto já medido: no ML, `MLB4204337405` → `FORN:…:SITV`
   (candidato forte); na Amazon, `ADIP-SUPER-FBA` → `7908598900661` (confirmar). O kit `DOHLER-*`
   depende da decisão sobre kit de 2 produtos e ficou de fora por escolha do dono.

### Sourcing — onde retomar (21/09)

0. **WhatsApp/Zernio NÃO sobe em produção.** Código está no disco (worker + migrations 0061–0067
   no projeto overview), testes só na máquina local (worker :8080 + túnel Cloudflare +
   allowlist). **Railway: sem `ZERNIO_*`, sem webhook Zernio, kill switch
   `zernio_outreach_enabled` continua off, allowlist nunca `*`.** O job `src_outreach` no
   worker de prod, se o código um dia for, ainda some sem as env. Não ligar o bot de zap
   até o dono pedir. Telegram de **alerta/briefing** em prod também continua sem bot
   (`TELEGRAM_*` só no worker local).

1. **Fase 3 no código local (18–21/09):** filas SQL + `src_threads`/`src_messages`/`src_buys`/
   `src_catalog_items`. Job `src_outreach` (templates; conhecido = thread ou conversa Zernio).
   Webhook `POST /zernio/webhook`. 3d: cotação em texto/PDF → custo (número da resposta = preço
   se a pergunta foi cotação, não MOQ) → `src_oportunidade_fornecedor` → Telegram com fonte
   (SKU próprio vs Keepa), parcelas da margem, avaliações/monthSold Keepa, vendas 30d se já
   vendemos. App WPP Business → `humano_no_comando`; desliga com mensagem **`ia volta`**.
   Sem tela no amz-dash. Allowlist de teste: os dois celulares combinados. Catch-up de inbox
   **não** roda no boot (spamava zap). `v_src_opportunity` via PostgREST estoura timeout —
   usar a função `src_oportunidade_fornecedor`.

2. **Ainda falta (quando for ligar, não agora):** `ZERNIO_*` só no Railway se o dono pedir;
   URL pública estável do webhook (não túnel trycloudflare); limpar allowlist de teste;
   restaurar WhatsApp real da Buba/Copespuma; worker de prod **sem** `npm run dev:worker`
   local em paralelo (alerta 18:30 saiu daqui).

### Sourcing — varredura Keepa (17/09, ainda vale)
1. **Nada pendente de migration** — 0034 a 0055 aplicadas. `KEEPA_API_KEY` está no Railway e o cron
   do `sourcing` roda a cada 15 min, sem erro nas últimas 24 rodadas.
2. **A varredura anda sozinha.** Nada a rodar à mão. Para acompanhar: `sync_runs where job =
   'sourcing'` e `src_searches` (a coluna `truncado` é a que importa). Saúde e Bem-Estar e Bebês
   estão fechadas; Pet Shop em andamento; depois Brinquedos e Jogos, Cozinha, Casa e o resto.
3. **O que decidir quando o freio de espaço bater** (~Brinquedos e Jogos): segundo projeto free,
   poda por EAN, ou Pro. Hoje está longe — 23.007 candidatos + 25.803 na fila contra teto de 330
   mil. Antes disso, **recalibrar `src_taxa_aprovacao_max`**: o valor em uso é 31% e o medido ficou
   entre 7,9% e 15,2%.
4. **A prospecção está em dia.** Toda marca com 2+ produtos nacionais foi trabalhada: 352
   fornecedores, **192 com canal que uma IA consegue usar**. Sobraram as **338 marcas de 1 produto**,
   que o dono mandou deixar para depois — é trabalho mecânico (prefixo GS1, título quebrado, EAN
   misto) e o perfil certo para o bot, não para busca manual.
5. **O que ficou para o bot de navegador**, com URL já mapeada em `notes`: Protfral, Tecnoark,
   Texmed, Famivita, Akmos e Importway (a extensão do Chrome bloqueou por permissão de domínio).
   Mais a `Viveo /fale-conosco/`, que não renderizou nem no navegador.
6. **Marcas que precisam de outro caminho, não de navegador:** Balmak e Pessini (empresas reais, o
   domínio óbvio não resolve — vale busca web), e as sem rastro nenhum (Broonell, Lar Conforto,
   Panda Plus, Zatla...), cujo único fio é o prefixo GS1 na base da GS1 Brasil.
7. **Fornecedores reais ainda não foram abordados em produção.** Código do zap existe só
   local. Os 192 canais estão gravados com
   `contato_preferencial` e, quando é formulário, com os campos lidos em `formulario_campos` — foi
   escrito para o bot preencher sem redescobrir a página. Antes de disparar, reler os `notes`: há
   marcas que **recusam marketplace por escrito** (I Wanna Sleep) ou exigem **loja física**
   (Invictus), e abordá-las queima tempo e reputação de sender.
8. **Oportunidade de tipo diferente:** `viveo-private-label` — fabricar com marca própria em vez de
   revender. Não concorre com nada do funil atual.
9. **O bot continua a detalhar** — fila em `v_src_asins_pendentes`, uma passada por dia.
10. **A árvore está mapeada até o nível 6** — 3.501 nós em `v_src_categorias`. Nada a mapear no
   corte de 30 mil produtos, exceto 10 nós de Moda que ninguém pediu.
11. **Calibrar avaliação→venda** com os produtos que têm `monthly_sold` real — sem constante chutada.
12. **Decidir sobre os produtos sem EAN** (~43% do lote): ficam sem classificação de origem, e o
   filtro nacional não os alcança.
13. **Dívida técnica ainda aberta:**
   - `orders.ts` grava `items_synced: false` para todo pedido paginado, inclusive os que já tinham
     itens → qualquer reinício de backfill refaz tudo. Ideia: só marcar `false` quando `last_updated`
     mudou de fato.
   - `ordersBackfillReport()` (relatório em massa) segue não implementado.
   - `saveRaw` grava o payload de **cada página** do `finances`. A 0027 poda, mas a escrita continua.
   - `docs/sourcing/_tmp_sonda.mjs` e `_tmp_sonda_massa.mjs` são scripts de sessão, não commitados.
     Se a sondagem de domínio virar rotina, vale promovê-los a ferramenta de verdade.

### Referência — o que a sessão 4 deixou pendente e já foi resolvido
3. ~~**Conferir se o `refresh_dashboard()` voltou a passar**~~ — resolvido pela 0026. Diagnóstico original:
   Ele falhou por statement timeout no fim do backfill do `finances`, então as matviews estão com a foto antiga e o
   site mostra números velhos. O `orders` chama o refresh ao terminar: no log do Railway, procurar `dashboard
   atualizado` (sucesso, traz o `ms`) ou `refresh_dashboard falhou` (`lib/syncRun.ts`). Dá para forçar com
   `select refresh_dashboard();` no SQL Editor, que não tem o mesmo limite de tempo do PostgREST.
   **Por que ficou apertado:** a função faz três `refresh materialized view concurrently` em sequência, numa chamada
   só (0014), e cada um recalcula a view inteira do zero — não é incremental, e `concurrently` ainda compara com a
   versão anterior para aplicar a diferença. A base cresceu de 38 mil para ~139 mil `financial_events` e de 5.325
   para 12.827 pedidos, então o que cabia em 8 s pode não caber mais nem com o banco ocioso.
   **Se falhar de novo com o banco parado, é estrutural** — não adianta reesperar. Opções, da mais barata à mais cara:
   separar os três refreshes em chamadas independentes (cada um com seu limite de tempo); subir o `statement_timeout`
   do papel que o worker usa; ou tornar a materialização incremental, atualizando só os dias tocados pelo sync em vez
   de recalcular o histórico inteiro a cada execução.
4. **Revisar o FIFO** com o histórico completo: `v_cost_compare_monthly` e `v_cost_compare_product` mudam bastante
   agora que existem 12.827 pedidos e um ano de eventos financeiros (antes eram 5.325 e 3 meses).
   Depende do item 3: sem o refresh, esses números ainda são a foto antiga.
5. **Bot em produção**: colar as três variáveis no Railway e ajustar o prompt do briefing (mais curto, ordenado por
   impacto, sem repetir o que os alertas já dizem).
6. **Dívida técnica achada nesta sessão, vale corrigir:**
   - `orders.ts` grava `items_synced: false` para todo pedido que a paginação devolve, inclusive os que já tinham
     itens. Num backfill isso significa refazer `getOrderItems` de tudo a cada reinício — foi o que tornou o restart
     tão caro. Ideia: só marcar `false` quando `last_updated` mudou de fato.
   - O backfill não tem retomada barata: sem cursor, um restart refaz ~2h de paginação. `ordersBackfillReport()`
     (relatório em massa) segue não implementado e resolveria isso.
   - `saveRaw` grava o payload bruto de **cada página** do `finances` em `raw_payloads`. Em backfill de 1 ano é muita
     escrita e inchaço; considerar pular ou amostrar quando o período for longo.
3. **Decisões de negócio pendentes** (do dono, não de código):
   - `DOHLER-BRANCA` é um kit de 2 produtos diferentes das notas (toalha banho + rosto) — o modelo só aceita um
     produto por SKU; decidir como tratar.
   - **Produtos comprados e nunca vinculados a anúncio** — a lista e os valores eram de histórico
     parcial e não valem mais. O que ficou provado é que parte do que parecia capital parado era
     **contagem dupla** (mesmo produto em dois `product_id`, por falta de GTIN em parte das notas),
     e parte era SKU sem anúncio ativo. Refazer a lista antes de tratar qualquer item como parado.
   - **Produtos vendendo no prejuízo** — `coccix-supermedy`, `MBA024-VIT`, `MARTELOBUCK-ML` e a
     Tipóia Velpeau M no ML. Os valores anotados eram de histórico parcial; a lista de nomes
     provavelmente continua, os números não. `MBA024-VIT` acumula os dois problemas: prejuízo e
     metade das devoluções não voltando vendável.
   - ~~`SHIAFOOT-VIT`: 1.344 compradas contra 165 vendidas, devolução ~10%~~ — **ERA ARTEFATO DE HISTÓRICO
     PARCIAL. Conferido em 15/09 com o histórico completo: 1.344 compradas, 1.030 VENDIDAS, 307 em estoque
     (1.030+307 = 1.337, fecha com as 7 perdidas). Receita líquida R$ 172.263, margem R$ 29.380 (17,1%).
     É o produto que MAIS GIRA na conta, não capital parado — e o custo caiu de R$ 97 para R$ 80 ao longo
     dos 8 lotes.** A devolução é **0,5%** (5 em 1.030), não 10%. Continua verdade que, quando devolve,
     4 de 5 não voltam vendáveis — mas nessa proporção custa ~4 unidades por ano, não justifica investigação.
     **O que sobra de aberto:** reembolsos somam R$ 8.909 (5,2% da receita), mais do que 5 devoluções físicas
     explicam — há reembolso sem retorno de mercadoria. Isso sim vale olhar.
4. **Devoluções**: hoje só a Amazon tem regra (0013). Medido em 15/09 sobre 88 devoluções de 29 SKUs
   (jul–set): **56 voltam `SELLABLE` (64%)**. Os piores são `BIC0948-VIT` (55% não-vendáveis),
   `MBA024-VIT` (50%) e `B20-BANHO-SUPERMEDY` (42%). O ~10% que se temia NÃO é padrão da conta.
5. Fase E do ML (webhooks) e backfill de `returns`/`traffic` além das janelas atuais: não iniciados.

## Próximos passos antigos (sessões 1 e 2)

1. **Aplicar `0016_bonificacao_vinculada.sql` no SQL Editor** (nota só de bonificação junta-se à compra do mesmo produto/fornecedor em ±30 dias). 0005–0015 aplicadas.
2. ~~Preencher `.env` → rodar migrations 0001–0004~~ feito.
3. `npm run sync -- listings` → verificar `sku_map` e quantos `product_id` foram vinculados.
4. `npm run sync -- orders` (backfill 90 dias) → checar tela Visão geral.
4. `npm run sync -- finances` → inspecionar `select distinct fee_type, event_group from financial_events` e ajustar filtros em `v_order_item_fees_real`.
5. `npm run sync -- inventory`, `traffic`, `fee_estimates`.
6. Deploy (preparado na sessão 2: git iniciado, `apps/web/vercel.json` + `prebuild` compilam `@amz/db` antes do `next build`, build de produção testado):
   a) criar repo no GitHub e `git push`; b) Railway: serviço a partir do repo, Dockerfile `apps/worker/Dockerfile`, env vars = `apps/worker/.env`
   (sem `WORKER_PORT` fixo se o Railway injetar PORT — hoje o worker usa `WORKER_PORT`, default 8080), gerar domínio público;
   c) Vercel: importar repo, Root Directory `apps/web`, env vars = `apps/web/.env.local.example` com `WORKER_URL` = domínio do Railway
   e `SYNC_SECRET` igual ao do worker; d) Supabase Auth → URL Configuration: Site URL = domínio da Vercel.
7. ~~Fase 4: Ads API~~ feito na sessão 2. Falta só Sponsored Brands/Display se um dia forem usados (hoje só SP).
8. Fase 5: resumo diário por Telegram (hook já existe em `syncRun.ts → notifyFailure`, reutilizar).
9. Tela "Detalhe do produto" (gráficos por ASIN + lotes de compra via `v_purchase_lots`, mostrando `qty_in_stock_cost`) — ainda não criada.
10. Gerar tipos com `supabase gen types typescript` e substituir `packages/db/src/types.ts`.
11. **Custo histórico (FIFO)** — migrations **0024** (calcula + compara, seguro) e **0025** (troca as
    margens para FIFO) escritas em 12/09/2026, aguardando aplicação. Simulação sobre os dados reais:
    custo FIFO R$ 366.294,60 vs R$ 370.673,62 da regra atual → a margem histórica sobe R$ 4.379,01,
    com só 6 unidades sem lastro. Aplicar a 0024, conferir `v_cost_compare_monthly` /
    `v_cost_compare_product`, e só então a 0025. Contexto original: Hoje existe UM custo por produto (últimas N compradas, N = estoque
    Amazon) aplicado a todas as vendas, inclusive as de meses atrás, e ele muda quando entra nota nova.
    Plano: view de FIFO com fila de lotes por produto (EAN) consumida em ordem cronológica **pelos dois
    canais juntos** (mesmo estoque físico), congelando o custo de cada venda. Divisão acertada nas telas:
    coluna "Custo" = reposição (regra atual, decisão de preço); margem/P&L = FIFO (resultado realizado).
    Pontos a resolver na implementação: desempate por horário do pedido (não só data), `units_per_sku`
    consumindo N unidades por venda, devolução vendável voltando para a fila, e um confronto periódico
    entre o saldo teórico da fila e o estoque real (FBA + Full) para detectar perdas/saídas não registradas.
    O histórico completo de notas subiu em 12/09 (430 linhas, set/2025→set/2026). O que parecia falta
    de nota era **vínculo trocado**: `MBA024-VIT` (Amazon) apontava para o produto da Supermedy em vez
    do da Mobil (custo R$ 99 em vez de R$ 115,02; a margem 30d do item foi de +0,55 para −127,61), e as
    duas variações do estetoscópio Rappaport apontavam para a cor mais barata. Ambos corrigidos.
    Sobram 6 unidades sem lastro (estoque anterior à primeira nota). A view `v_product_link_health`
    (0024) automatiza esse cruzamento — foi ele que achou os dois erros.
12. **Canal Mercado Livre** — **mergeado na `main` e no ar** (12/09/2026). Migrations 0017–0023 aplicadas.
    Para o ML se atualizar sozinho falta só o ambiente: `ML_CLIENT_ID`, `ML_CLIENT_SECRET`, `ML_USER_ID`,
    `ML_SITE_ID`, `ML_REDIRECT_URI` no Railway e `NEXT_PUBLIC_ML_ENABLED=true` na Vercel. **Enquanto o
    Railway tiver as ML_*, não rodar job do ML na máquina local** — o refresh token é de uso único e os
    dois processos brigam. Fase E (webhooks) não iniciada; Ads (F) foi feita na 0023.
13. **Bot do Telegram** — pedido em 12/09/2026, desenho combinado: alertas determinísticos em SQL
    (ruptura, ACOS acima do alvo, dia negativo, job falho) + briefing diário gerado por Claude
    (`claude-opus-5`) a partir de um pacote de dados vindo das views, com a regra de que o modelo
    interpreta e nunca calcula. Cadência: alertas na hora, briefing 7h, análise semanal no domingo.
    Falta `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` e `ANTHROPIC_API_KEY`. Não iniciado.

## Histórico

- **2026-12-21** — Visual glass e Teste A/B pedidos para produção. Site leva o rebranding e `/teste-ab`; worker leva o job `ab_test` e a tag de anúncio próprio no listings. Zernio ficou de fora.

- **2026-12-21** — Custo do produto reembolsado que não voltou vendável passou para a coluna Reemb. (0090). No 04/12/2026: Custo R$ 1.885,31, Reemb. −R$ 265,85, líquida −R$ 16,57. A margem não mudou. Fotos atualizadas. Site publicado em produção no commit `c597b97` (Vercel). Worker sem alteração. Glass, A/B e Zernio ficaram de fora.

- **2026-12-21** — Reembolso Amazon passou a sair da receita no dia da venda (0089). Imposto só sobre o que ficou. Reemb. = taxa retida (20% da comissão + FBA). Custo some só se voltou SELLABLE. 04/12/2026: receita R$ 3.192,20, Reemb. −R$ 42,22, líquida −R$ 16,57. Fotos atualizadas. Sem commit e sem deploy do site.

- **2026-12-21** — Tema claro: blobs roxo e verde-água saíram; o fundo ficou só em laranja/âmbar, igual ao escuro. Conferido na Visão geral clara. Sem commit e sem deploy.

- **2026-12-21** — Front do painel refeito em Glassmorphism: blobs, painéis foscos, Outfit/DM Sans, CTA âmbar. Segunda passada: menu com ícones, tema abaixo da marca, títulos 24px, KPIs de Produtos em 3 colunas, inputs e selects de formulário em pílula, barras do gráfico mais opacas. Conferido em Visão geral, Produtos, Estoque, Teste A/B, Configurações, ML, login e viewport 390px. Typecheck e build do web passaram. Sem commit e sem deploy.

- **2026-12-21** — Tela Teste A/B: a busca da tag ganhou botão **Buscar** com cursor de clique. A lista só aparece depois do clique. Conferido: SUPERMEDY lista 11 SKUs de catálogo; Limpar volta aos 11 anúncios próprios. Sem commit e sem deploy.

- **2026-12-21** — Tela Teste A/B: a correção da tag deixou de listar os 122 SKUs. Embaixo fica só a busca; SUPERMEDY e antirefluxo aparecem ao procurar, como catálogo. Sem busca a página mostra os 11 anúncios próprios. Typecheck e build do web passaram. Sem commit e sem deploy.

- **2026-12-21** — Tela Teste A/B de preço. Anúncio próprio = listing com título e bullets na Listings Items API (11 SKUs; marca não serve: BENG-DOBR-TAKE é Genérico e é próprio, SHIAFOOT-VIT é oferta de catálogo). Tag em `sku_map.own_listing`, com override manual. Teste sequencial: duração, preço A, preço B; worker aplica A, troca para B na metade, devolve o original no fim. Pausa se o preço mudar por fora, faltar estoque, ou o SKU estiver no ciclo de preço/Kelogel. 0088 aplicada. Conferido em localhost: formulário, 5 elegíveis, tag manual e busca. Sem commit e sem deploy.

- **2026-12-21** — Tabelas do painel não ordenavam. O cabeçalho agora ordena no clique (`SortableTable`), com valor em `data-sort` nas células compostas. Totais de ML Vendas por dia e Publicidade ficam no rodapé. Conferido: Estoque por Disponível (84 → 0), Produtos por Margem 30d, Pedidos por Total, Vendas por dia por SKU, Visão geral por Receita, ML Anúncios por Vendas 30d e ML Vendas por dia com Unidades/Receita no fim. Typecheck e build do web passaram. Publicado em produção no commit `e60e4a7` (Vercel). Worker sem alteração. Zernio ficou de fora.

- **2026-12-21** — Telas lentas porque recalculavam a view a cada visita. Estoque varria 51.579 snapshots (~6,2 s); o último sync, em toda página, fazia seq scan (~0,4 s). 0086 grava fotos de unidades, P&L, estoque e resumo do ML, e as views com o nome antigo passam a ler a foto. 0087 faz o worker atual continuar atualizando essas fotos e marca a hora em `dashboard_cache_state`. Botão Atualizar no cabeçalho espera a foto nova. Conferido: estoque 128 linhas, visão geral, vendas por dia, ML visão geral, ML estoque e ML anúncios. Publicado em produção no commit `05e445b` (Vercel + Railway). Zernio ficou de fora.

- **2026-12-21** — Navegação do painel: o clique numa página nova não dava sinal e a tela antiga ficava parada até os dados chegarem. Agora o clique troca a área da página pelo esqueleto na hora (`NavigationShell`), o item do menu marca, e o `loading.tsx` segura o esqueleto até a consulta terminar. Conferido em Pedidos → Produtos, Produtos → Estoque, filtro 7 dias e ML → Anúncios. Publicado junto no commit `05e445b`.

- **2026-12-17** — Tela Produtos vazia ("Nenhum SKU mapeado") com 122 SKUs no banco. `v_product_summary_30d` ao vivo estoura os 8 s do PostgREST (ORDER BY + LIMIT) e o site trata o erro como lista vazia. 0085 grava `mv_product_summary_30d` e a view com o mesmo nome passa a ler a foto. O worker refresca no passo `refresh_mv_product_summary_30d`, junto dos jobs que mudam venda, custo ou estoque.

- **2026-12-09** — Ciclo da Kelogel só no worker (0083, `kelogel_dips`), sem tela. A cada minuto: se a oferta em destaque tem margem positiva e está mais barata, desce até ela, fica 2 h e volta ao piso (sugerido × 0,90). Espera 1 h no piso antes de repetir. Pisos: areolar 114,21, placa 3×70 121,91, tape 94,41. A T mama fica de fora (0084, `enabled = false`), mesmo com a oferta em destaque muito abaixo. Anúncio inativo não entra. Areolar está em 91,44, abaixo do piso: a primeira passada sobe para 114,21.

- **2026-12-08** — **0082**: `entrada_entrega_futura` (CFOP 6117, `considerar_estoque`) entra em `v_purchase_items`. A 6922 continua de fora. O brinde da 0016 cola nessa compra. OR60-3 VIT saiu de custo R$ 0 / margem 72,6% para lote de 11 un. a R$ 81,09 (10 × R$ 89,20 + 1 brinde) e margem ~26%. A mesma NF 195805 corrige OR1026, OR1028, OR1454, RV04 e as tipoias. O andador SC300 ganha os lotes de 48 e 100 que estavam marcados como estoque e a view ignorava. Caches de custo e margem atualizados.

- **2026-12-04** — Hellen Atacado Yamase (Amazon `+5518997185265`): template `apresentacao_fornecedor_novo`, conv `6b13253547a864798cb749fb`. Número do bot (`+5518997840045`) fica como recepção.

- **2026-12-04** — Sites da leva: Couro50/Mariart = e-commerce B2C (Tray), revenda exige loja física+CNPJ, carteira RFID 620 a R$ 94,90 no site = Amazon. Yamase = distribuidora D M Yamamoto (Araçatuba), site é varejo Vonixx/Zacs; Keepa marcou kits Vonixx como marca Yamase; atacado só com Hellen. Speedo/Casa Dona não mandaram catálogo.

- **2026-12-04** — 2º tempo do zap (gama / marca nova): pede o **catálogo completo**, não despeja EAN. Rank &lt; 15k continua só como corte de *quem* entra na fila. Reposição segue com lista curta de SKU.

- **2026-12-04** — Template `apresentacao_fornecedor_novo` enviado no WhatsApp (Zernio) para 24 números frios da lista rank&lt;15k (Yamase, Penalty, Mood/Basic Pet, Cozzilar, Pretorian, Mariart, Speedo, MADOG, NOVADIGITAL, Braziline, Casa Dona, F.V Enxovais, Traxart, Wolff, Essencial Estofados, EOS, BullPad, Naja, Adcos, Petyc, Marluvas, EBF, Mimo Style, Artely). Fora da fila (sem lista EAN): Apolodog, Brastoy, Sol & Lua, Torcida Baby. Teto diário do job voltou a 2.

- **2026-12-04** — Ranking de `src_suppliers` por produtos Keepa `sales_rank_90d` &lt; 15.000, sem categoria de suplemento. Telefone = WhatsApp senão comercial; 0800 e números fake (Barganha Mix, Sestini) à parte. Multimóveis/Madesa/Pro Tork mapeados sem fone.

- **2026-12-01** — MyBaby novembro: exclusivo Vittare 41 un (areia 20, rosa 15, branca 4, azul 2) vs anúncio geral 55 un (branca Copespuma 30, rosa 15, azul 10). Já em trânsito FBA: 16 areia/azul/branca no SKU exclusivo. Rosa exclusivo sem inbound. Recomendação do lote novo (16/16/16/8): azul e branca no anúncio geral; rosa e areia no exclusivo.

- **2026-11-23** — Queda de vendas 18–22/11 vs 4–17/11 (~27 → ~17 un/dia, −37%). Não é ads (gasto estável, TACOS sobe porque a receita cai). Causa: ruptura FBA dos giradores (B20, D30, Higifral, Cóccix, tape Kelogel com 1 un) + perda de Buy Box no SHIAFOOT (BB 1–7% em 14–20/11 com 64 un livres; recuperou ~48% em 21/11) e D100 (15 un, BB ~2% em 17–18/11). Tráfego do catálogo caiu no fim de semana (21/11: 743 sessões vs ~1.300). 71 de 128 SKUs FBA em 0.

- **2026-11-17** — Fila BR sem ficha com rank 90d &lt; 20.000 **ou** ≥ 30 avaliações: **1.597 marcas**, todas com linha em `src_suppliers`. Lotes em `docs/sourcing/_lote_r20/` (40 arquivos). Desta noite: ~858 `contato_ok`, 550 `sem_contato`, 190 `descartado`. Dois aliases Keepa: `Lazer e Voc&ecirc;` → Lazer e Você; `PÁSSADOS DO VALE` → PÁSSAROS DO VALE. Nada enviado.

- **2026-11-17** — Censo sourcing: o bot de detalhe parou porque a fila `v_src_asins_pendentes` está em **0**, não porque quebrou. `src_candidates` 120.176 (tudo com título; último `synced_at` 14/11, 670 no dia — os dias anteriores ~2 mil). `src_asin_ignorado` 1.452.963 (919k sem EAN, 421k EUA/Canadá, 79k outro país, 18k China, 10k Alemanha, 4k ISBN, 1.816 falha Keepa). Processados únicos ~1,57 mi. Varredura Keepa: 434 buscas, última com ASINs novos em **13/10**; o job `sourcing` ainda roda a cada 15 min em ~13 s e grava 0 — plano da `src_sweep` esgotado. 10 categorias reais truncaram no teto de 10 mil (cortina, jogo de cama, capa de celular, etc.). Banco **485 MB** (teto free 500); `src_max_candidatos` 330 mil não está prendendo (120 mil + 0). Marcas `marca_chave` 10.372; 4.781 com ficha em `src_suppliers` (2.118 `contato_ok` / 2.276 `sem_contato` / 394 `descartado`). Das 1.763 com `monthly_sold`, 22 ainda sem ficha (quase todas 1 produto). Produtos com venda medida: 6.374. Fase 3: 108 threads / 3 `src_buys`.

- **2026-11-10** — 503 marcas com `monthly_sold` e sem ficha, gravadas em `src_suppliers`. Nada enviado. Conferido: 0 nessa fila sem ficha. Canais: 95 WhatsApp (65 também com e-mail), 56 só e-mail, 29 só formulário, 261 `sem_contato`, 62 `descartado`. Distribuidores que se repetem: BIM (Dior, JPG, Paco Rabanne, Armani, Hawaiian Tropic), Hayamax (JBL, Casio), Official, Kase, World Comexx, Ingram, Softronic, EXI, Granado. Detalhe por marca está na tabela, não neste arquivo.

- **2026-11-10** — Kelogel / Medforma: piso = sugerido × 0,90. `my_price` é o anúncio, sem o 5% do Pix. Amazon ACCEPTED: areolar 87,72 → 114,21 (83 un), fita 50×3 103,98 → 111,51 (1 un), tape 4×1,5 m 79,10 → 94,41 (0 livre, 17 reservadas). Já no piso: 35×3 (13), T mama (83), placa 3×70 (103). Fita 20×3 inativa. No Pix o cliente ainda paga 5% a menos. Keepa `stock=1` (84 tokens nos 6 ASINs): estoque mais barato que o nosso, leitura de 7 dias, areolar ~122 un / 50 mês, T mama ~128 / 50, placa ~473 / 200, tape ~318 / 400. Número velho de mil unidades não conta.
- **2026-11-05** — **Banco 550 → 399 MB.** (1) 0079: `src_asin_ignorado` sem `tenant_id`, PK só `external_id`, `motivo` smallint (`src_motivo_txt()`, view `v_src_asin_ignorado`) — 143 → 79 MB com as mesmas 1.087.567 linhas. (2) **Causa do crescimento:** o trigger `src_candidates_pula_ean_gringo` estava na versão 0073/0074 (`not in ('brasil','sem_ean')`) — alguém reaplicou a 0074 depois da 0077 e sem_ean sem venda voltou a entrar (136.898 desde 26/10, ~50 mil/semana). 0080 restaura a regra da 0077. **Não reaplicar 0073/0074/0076/0077.** (3) Os 136.898 acrescentados a `backups/src_candidates_sem_ean.sqlite` (673.745 → 810.643; cópia anterior em `.antes-2026-11-05.sqlite`) por `docs/sourcing/arquiva-sem-ean-acrescenta.mjs` — o `arquiva-sem-ean.mjs` antigo APAGA e recria o arquivo, não usar para acrescentar. ASINs para `src_asin_ignorado`, apagados de `src_candidates`, `vacuum full` nas duas. Fica: `src_candidates` 63 MB / 103.605, `src_asin_ignorado` 89 MB / 1.224.465. Pendentes do bot: 245.069.
- **2026-11-05** — **Experimento de ciclo de preço** (0078, job `price_cycle`, cron a cada 10 min, no-op sem linha ativa). Hipótese do dono: baixar até o preço competitivo devolve a Buy Box e subir depois não a tira. Máquina de estados em `price_cycles` (low → ganhou BB → sobe para `high_price`; high → perdeu → volta ao competitivo; manteve `hold_minutes` → evento `kept`). Travas: `floor_price`, `max_lowers_per_day`, `ends_at`, pausa se o preço for mudado por fora (inclusive pelo botão Igualar) ou a oferta sumir. Log em `price_cycle_events`, resumo por trecho em `v_price_cycle_phases` (minutos, checagens com BB, unidades). Só o kit Bic `BIC0948-VIT` (`B099XBH72R`): alto R$ 284,60, piso R$ 245, 1 h, 5 dias. Leitura de 1 ASIN via `refreshPricingAsins` (extraído do job `pricing`); `setPrice` ganhou `resync:false`. Expectativa registrada antes do teste: a Amazon reavalia a cada mudança e tira a BB de novo ao subir; as vendas caem na janela barata.

- **2026-10-29** — Preço competitivo (SP-API `getCompetitiveSummary`, por ASIN, não precisa ter anúncio). `CompetitivePrice` é o preço para ficar competitivo; `WasPrice` é o preço riscado da página, não uma oferta. `sales7d` do ads soma venda de outro SKU depois do clique. Frete FBA zerado na ficha: assumir R$ 6 na margem unitária. Dos anúncios com preço acima do competitivo às ~17h: no prejuízo se igualar, com estoque, Relieve `JOELH-RELIEVE-HL` 75 un (71,30 → 39,48, −R$ 18), Silencioso casal 25 un (100 → 78,90, −R$ 17), Boost M 19 un (66,50 → 44,90, −R$ 11), Robust 12 un (396,24 → 323,88, −R$ 14 com frete R$ 6), ducha Moment Black 30 un (148 → 129,90, −R$ 3,70). Ainda positivos no competitivo e com estoque: shiatsu 138 un (R$ 20), kit Bic 123 un (R$ 14), sombrinha 506 22 un (R$ 15), almofada 2 em 1 13 un (R$ 44). Cóccix grande e antirrefluxo estão a caminho (20 e 18), estoque 0, margem positiva. Aparelho de pulso PA Med está sem custo. A Relieve que vende é `B09MDF7B7T`; `B09MDF38L5` é a Relive Especial e não tem CompetitivePrice.

- **2026-10-29** — Pedido Hidrolight montado para WhatsApp, não enviado por aqui. Planilha `margem_hidrolight_formulas_v3.xlsx` (Downloads). Usar `margem_liquida_%` (já tem taxa, imposto e R$ 6); `margem_pct` é antes disso e quase tudo passa de 10%. 10+1 = paga 10, chega 11, só ortopedia, pedido mínimo R$ 5.000; o custo da planilha já é o unitário com o brinde. Texto: OR1001 tipoia azul G 40 (B07CW31BVN, rank 5.969, 10,4%), OR1001 M 20 (B07LFNB2TW, 5.500, 18,9%), OR60 articulada 10 (B07CW1D5FC, 8.990, 12,6%, título sem tamanho), RV04 Recovery M 10 (B08G7XZQ3F, 9.954, 14,5%), OR1026 Comfort Air direita M 10 (B07CVZYZFT, 10.661, 17,6%), OR1028 Comfort Air longa esquerda M 10 (B07CX8QQ97, 15.710, 20,3%), OR1454 Support estreito P 10 (B09L59TF34, 21.133, 14,2%), OR1454 Support estreito M 10 (B09L58LCS5, 14.645, 17,0%). Total R$ 6.675,90, 120 pagas, 132 que chegam. OR1060 ficou de fora. O P do Support está sem oferta; a Amazon abre o largo M `B09L59SJ1D`. Recovery P `B08G816LYZ` e G `B08G82FYCY` no competitivo de R$ 115 ficam em 0,7%. Reposição de 2 meses só pedia tipoia G e M; Relieve não repor (75 paradas, competitivo abaixo do custo).

- **2026-10-27** — Ads × margem dos 57 SKUs com estoque FBA, 11–24/10. Sete fecharam no negativo: Giro Fácil, kit Bic, Eternity, MyBaby azul, bengala dobrável, tipoia G e esfigmo infantil. Canvas `ads-vs-margem`. Depois: a MyBaby azul nova `B0HKYXMXN2` nunca vendeu; os R$ 284 atribuídos ao ads são a My Baby branca Copespuma. O −R$ 12 do kit Bic é uma devolução `CUSTOMER_DAMAGED` do pedido `702-7312314-7869068` (17/10, volta 22/10), não o anúncio em si.

- **2026-10-27** — Mais 1.046 marcas ainda não procuradas, agora por produtos com sales rank 90d < 20.000 (a fila abaixo de 5.000 tinha acabado). Gravadas em `src_suppliers`: 368 `contato_ok`, 487 `sem_contato`, 191 `descartado`. Nada enviado.

- **2026-10-26** — Prospecção de 587 marcas ainda não procuradas, ordenadas por produtos com sales rank 90d < 5.000. Gravadas em `src_suppliers`: 214 `contato_ok`, 240 `sem_contato`, 133 `descartado` (loja ou nome genérico). Nada enviado.

- **2026-10-26** — Arquivados no PC 250.018 `src_candidates` sem EAN e sem venda (`backups/src_candidates_sem_ean.sqlite`, 673.745 linhas no total). ASIN gravado em `src_asin_ignorado`. Ficaram 84.438 no Supabase (82.242 EAN Brasil + quem tem venda mensal). `VACUUM FULL` levou `src_candidates` de 233 MB para 51 MB. Freio de 330 mil liberado.

- **2026-10-24** — Zagonel igualada ao menor preço do anúncio, Amazon ACCEPTED, frete assumido R$ 6: Robust `AQUECEDOR ROBUST` 399 → 396,24 (margem 10,6%), resistência Moment `RESITENCIA6800W-220V` 37 → 33,23 (8,0%), Prática Touch `TORN-PRATICA TOUCH 127V BRCO` 329 → 299,90 (12,9%). Luna 4T e ducha Moment Black ficaram de fora: no menor preço a margem é negativa.

- **2026-10-22** — Preço subiu até o menor do anúncio, Amazon ACCEPTED: shiatsu `SHIAFOOT-VIT` 139 → 144,73 (próximo FBA 144,74), Giro Fácil `202177-GIRO-VIT` 177,80 → 186,90 (próximo FBM 187), trena Cescorf `TRENA CESCORFI 197` 75 → 79,80 (próximo FBM 79,90), bengala `BENG-DOBR-TAKE` 55 → 58,90 (único vendedor). Tipoia G ficou em 64,90, empatada com um FBM.

- **2026-10-08** — Inbox só leitura. Zoetis apontou a Social Pet, tel. (19) 3886-1427, protocolo 81286. Brinox mandou o contato da consultora Monique, WhatsApp (54) 4009-7410. Sultan mandou mais dois catálogos no WhatsApp logo depois do “vou olhar”. Sem resposta nova de Porto Brasil, Pro Tork, Newton, Paramount, Braskit, Elba e DM Toys.

- **2026-10-07** — Margem DM Toys no formato da Relaxshop: canvas `dmtoys-tabela-keepa`. Tabela 02/10, 1.001 linhas, 48 ASINs. 6 fecham 20% sem monthly sold. Os 3 que vendem: barraca 6%, patinete 6%, caixa registradora −2%.

- **2026-10-07** — Respostas enviadas. E-mail: Zoetis (cadastro, sem CRMV, cães e gatos), Porto Brasil/Priscila (cadastro, sem loja física nem rede social), Pro Tork/Renata (não devolve a ficha em Excel), Sunny/Newton (pede tabela). WhatsApp: Brinox (só Amazon), DM Toys, Sultan e Elba (vou avaliar). Template `apresentacao_fornecedor_novo` para Newton Takaki 5511999655284, conversa `6ac6a8e0ce884ad6c471df4f`.

- **2026-10-07** — Arquivo local `backups/src_candidates_sem_ean.sqlite` (423.727 linhas, 231 MB, fora do git). Apagados do Supabase os **423.130** sem EAN e sem `monthly_sold`. Ficaram 49.003 candidatos (BR + quem tem venda). Os ASINs apagados estão em `src_asin_ignorado` para não voltarem à fila do bot (0076/0077). Banco **269 MB**. Varredura Keepa estava parada no meio de Papelaria pelo freio de 330 mil linhas; esse freio agora está folgado.

- **2026-10-07** — Varredura Keepa parada desde 03/10 no meio de **Papelaria e Escritório**. Fechadas: Saúde (sem medicamentos e vitaminas), Bebês, Pet Shop, Brinquedos, Cozinha, Casa, Automotivo, Esporte. Faltam o resto de Papelaria, Beleza, Ferramentas, e os ramos parciais de Moda, Eletrônicos e Computadores. Na hora, 472 mil `src_candidates` contra teto de 330 mil.

- **2026-10-05** — Margem Usual em `docs/sourcing/usual_margem_keepa.xlsx`.
  Catálogo 2026 de brinquedos e catálogo Usual Play, em Downloads. Custo =
  preço do catálogo × 1,065. Dezenove dos 45 produtos Keepa fecharam margem.
  A linha Mega (códigos 21000) não tem anúncio no Keepa. Utilidades não está
  nesses PDFs.

- **2026-10-05** — Margem Pimpolho em `docs/sourcing/pimpolho_margem_keepa.xlsx`.
  Quatro PDFs Sul e Sudeste em Downloads. Custo = preço do catálogo × 0,85.
  Sete dos 17 produtos Keepa fecharam margem (12,4% a 17,3%). Os outros dez
  não têm o mesmo código no catálogo, ou o Keepa está sem comissão e FBA.

- **2026-10-05** — Margem Crippa em `docs/sourcing/crippa_margem_keepa.xlsx`.
  Quatro dos 11 produtos Keepa da marca Crippa (utilidades) têm par no
  catálogo logado. Custo é o preço do portal mais IPI 6,5%. Usare logada
  sem permissão de preço. Soprano ainda inativa.

- **2026-10-05** — Cadastro da Crippa concluído em crippa.meuspedidos.com.br
  com vittarehomeandcare@gmail.com. O login entrou e o catálogo mostra preço.

- **2026-10-05** — Cadastro de revenda enviado na Soprano
  (revenda.soprano.com.br), e-mail vittarehomeandcare@gmail.com, segmento
  Toda Loja. Aguardando aprovação. Crippa e Usare ficaram preenchidos e
  pararam no reCAPTCHA.

- **2026-10-05** — Margem dos que responderam o e-mail não fechou: o PDF de
  preços da Stolf está no Gmail e a leitura da caixa não baixa o anexo. O
  catálogo público da Stolf não tem preço. Elba, Crippa, Usare e Soprano
  escondem o preço atrás de cadastro ou anti-bot.

- **2026-10-02** — E-mail de apresentação enviado a 250 marcas (Dog Trip Brasil
  até Quick Clean), mais a Mimo Style mais cedo. Remetente
  `compras@vittarehomeandcare.com.br`, resposta no Gmail. Plano grátis do
  Brevo: cerca de 49 envios ainda hoje. Poliplac estava salvo com espaço
  no endereço e saiu para `sac@poliplac.com.br`.

- **2026-10-02** — Lista de contato por e-mail em
  `docs/sourcing/contato_por_email.xlsx`. 515 marcas com e-mail real,
  ordenadas por produtos de EAN Brasil, com a média do sales rank de 90 dias.
  60 endereços de formulário vazio ficaram na aba E-mail inválido.
  E-mail de apresentação enviado à Mimo Style (`vendas@mimostyle.com.br`), entregue.

- **2026-10-02** — Brevo no plano grátis (300/dia). Domínio
  `vittarehomeandcare.com.br` autenticado. Remetente criado:
  `compras@vittarehomeandcare.com.br`. A chave está no `.env` local.
  O disparo de e-mail ainda não existe no worker.

- **2026-10-02** — Contato gravado de Persianet (+5541999555057, vendas@) e
  Braziline atacado (+5524998258353). Das marcas com mais de 5 produtos de
  EAN Brasil, 330 já têm WhatsApp e ainda não receberam mensagem. Disparo
  de e-mail em massa não existe: o job de outreach só manda WhatsApp.

- **2026-10-02** — Lista de marcas Keepa com sales rank 90d < 5.000 em
  `C:\Users\ADM\Downloads\marcas_keepa_rank5000.xlsx`. 1.333 marcas, 439 com
  contato (WhatsApp, e-mail ou formulário), 27 já receberam mensagem.

- **2026-10-02** — Margem Buba (rank 90d < 5.000) em `C:\Users\ADM\Downloads\buba_margem.csv`.
  Custo = preço com imposto do catálogo Trovata. 783 casaram pelo EAN, 2 pelo nome,
  37 não estão no catálogo. Comissão e FBA do Keepa, imposto 9,5%, ads 4%.

- **2026-10-01** — Margem Zagonel em `docs/sourcing/zagonel_keepa.xlsx`.
  Custo = valor com IPI e ST da tabela rev. 03/2026 (sem DIFAL extra, sem 12/13).
  FBA R$ 6, referral do Keepa, imposto 9,5%, ads 4%. 112 anúncios casados,
  8 com margem ≥ 20% e quase sem giro. Moment 7500 220 branco (300/mês) e
  Prima Touch 220 (100/mês) ficam no prejuízo com a Buy Box atual.

- **2026-10-01** — Margem Fazzoletti e Benetton em
  `docs/sourcing/fazzoletti_benetton_keepa.xlsx` e no canvas
  `fazzoletti-benetton-keepa`. Custo = catálogo × 12/13 + DIFAL 14%
  (notas Access RS→SP do 906 azul: ICMS 4%, interna 18%). FBA R$ 6.
  Benetton só com código impresso no catálogo (56519 saiu). 68 anúncios,
  15 fecham 20%. Mini Golf 906: 50 un/mês, margem 9,7%.

- **2026-09-30** — Briefing Telegram passou de Opus 5 para **Sonnet 4.5**. Deploy:
  push no GitHub (Railway puxa sozinho) + `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`,
  `ANTHROPIC_API_KEY` nas variáveis do worker.

- **2026-09-30** — Telegram diário `vendas_ontem` 07:15: SKU, unidades de ontem
  (Pending conta; Canceled não) e estoque `fulfillable` + `reserved`. View
  `v_daily_units_ops` (0075), fora do P&L/`v_order_item_margin` (0009).

- **2026-09-29** — Dump PostgREST de `src_candidates`/`src_suppliers` passou a
  ler por **chave única + cursor** (`restTodas` em `docs/sourcing/env.mjs`).
  Range sem ORDER BY pulava linha (Attiva: 0 un/mês no 1º CSV, 100 no 2º).
  CSV de demanda regenerado com essa leitura.

- **2026-09-29** — Prospecção extra: **279** marcas do CSV de demanda,
  `nao procurada` e `unidades_mes_keepa > 10`. Após sanitizer: 40 WhatsApp,
  30 e-mail, 4 formulário (74 `contato_ok`), 204 sem canal, 1 descartado.
  Nada no Zernio.
  `VACUUM FULL` → 422 MB. Depois **0073**: apagados 178.571 `src_candidates`
  com EAN gringo sem `monthly_sold` (ficaram 455 gringos que vendem + BR +
  sem_ean). Tabela 255→125 MB, banco **292 MB**. Constraint impede o Keepa de
  repor o corte.

- **2026-09-23** — Prospecção Fase 2: **todas as 256** marcas nunca procuradas
  com **3 ASINs BR**. 127 `contato_ok` (58 WhatsApp, 66 e-mail, 3 form), 126
  `sem_contato`, 3 `descartado`. Sem Zernio. Fila seguinte: 2 ASINs.

- **2026-09-23** — Prospecção Fase 2: **todas as 232** marcas nunca procuradas
  com **5 ou 4 ASINs BR** (58+174). 117 `contato_ok` (61 WhatsApp, 55 e-mail,
  1 form), 115 `sem_contato`. Sem Zernio. Fila seguinte: 3 ASINs.

- **2026-09-23** — Prospecção Fase 2: **+300 marcas** (2º lote do dia, 10–5
  ASINs BR: 123útil … Jalice Alumínios). 171 `contato_ok` (87 WhatsApp, 75
  e-mail, 9 form), 128 `sem_contato`, 1 `descartado`. Host que não casava com
  a marca teve canal zerado. Sem Zernio.

- **2026-09-23** — Prospecção Fase 2: **+300 marcas** nunca procuradas (topo
  restante por `produtos_br`, a partir de ~34 ASINs: FTW … Campineira). 193
  `contato_ok` (90 WhatsApp, 98 e-mail, 5 form), 106 `sem_contato`, 1
  `descartado` (seller “Clicando e Comprando…”). Host que não casava com a
  marca teve canal zerado. Sem Zernio. Kendall/Multikids/Monzillo continuam
  na fila (já procuradas, sem canal escrito).

- **2026-09-23** — Prospecção Fase 2: **+60 marcas** em `src_suppliers` (lote
  depois das 20). 48 `contato_ok`, 12 `sem_contato`. Preferência: 13 WhatsApp
  (Clic Store, Apolodog, Babebi, Forbis, Dogvix, Furacão Pet, Cotiplas,
  Maderacco, JEL Plast, Papi, Carimbras, Outlet dos Quadros, NF Pet), 8 form,
  27 e-mail. Sem Zernio. Fila seguinte por ASINs BR sem canal escrito: Kendall,
  Multikids Baby, Monzillo.

- **2026-09-23** — Prospecção Fase 2: 20 marcas com mais ASINs BR gravadas em
  `src_suppliers` (não `src_brands`, drop 0050). WhatsApp comercial: JPS INFO,
  Mood Pet, Wolff/Lyor (Rojemac, mesmo WA vendedor), MADOG, Mimo Style,
  Bucaneiros, Basic Pet. Form: Funko/Candide, Chicky. E-mail: o resto.
  Mood Pet / Basic Pet / Dog Trip compartilham (11) 96509-0401 (Bali Pet).
  Nada enviado no Zernio. Próxima fila: Maxi Baby, Baby Style, Cegonha Reborn,
  Porto Brasil, Mileva.

- **2026-09-23** — View `v_src_marcas_busca_cat` (0072): mesma marca fatiada por
  `category_root` + 1º nó + 2º nó (ex. Pet Shop › Cachorros › Brinquedos; Saúde ›
  Máscaras › Ortopedia). `v_src_marcas_busca` (0071) segue uma linha por marca.

- **2026-09-23** — View `v_src_marcas_busca` (0071): uma linha por marca_chave com
  produtos, produtos_br, sum(monthly_sold), canal (WhatsApp/e-mail/form/telefone)
  e ja_vendo. `v_src_brands` continua; não tinha monthly_sold nem o contato.
  Fila sem contato com EAN BR: 3.325 marcas. Topo por un/mês BR: AVERT, Zoetis,
  Special Dog, Premier Pet (Pet Shop puxa porque a varredura tem mais monthlySold).

- **2026-09-23** — Revisão cruzada dos catálogos já vistos (HF, Salvape, Relaxshop,
  Biotron, Cescorf, For-ty, Indaiá): **42 ASINs com lucro > 0**, **4 com sinal
  de venda** (Δ avaliações; monthlySold nulo em todos). Augusta G/P, kit
  pompoarismo Hot Flowers, apoio anti-equino P. Canvas
  `catalogos-margem-positiva-vende`. DNAC: enviado “vou me cadastrar no site”.

- **2026-09-23** — Lote 2 WhatsApp: Lucitex Lúcia, Korui, VinoWipe, Mebuki,
  Indaiá, Útil, Sexy Fantasy, Casa Km, MiniDini, Tognato, Legeé, DNAC,
  Luckspuma, Acqua Aroma, Laço Bebê (sem atacado), Opta Corpus (sem revenda),
  Flape, Dita Cuja, Lefal, Darling, Monster D. Sem pedido, sem volume.
  Pulados: Cescorf/Ramuza (pedido), New Form/NCS/Trydal/Lenços/For-ty/Mobil/
  Wyfort/Siliforma/MD Spirit/Relaxshop/Biotron/Hot Flowers, Tupan ramal,
  Medicate SAC, Oasis (já passou representante).

- **2026-09-23** — Lote 1 WhatsApp (aprovado): Joyce SalvaPé (vou avaliar), Reliza
  (cadastro + arquivo), Fisiovital/Bia (mix e preços, sem citar pedido), Decolab
  (Amazon não encaixa), Essence Dental/Amanda (cadastro + CNAE).

- **2026-09-23** — SalvaPé LJE (Joyce, Zernio) × Keepa: 742 refs OCR da tabela
  atacado, 36 ASINs da marca, **0 fecha 20%**. Melhor: Bio Air cotação R$ 388
  vs BB R$ 689,90 (+15,9%, 8 reviews) e Augusta G +12% (41 reviews). Tipoia e
  tala de punho no prejuízo. Canvas `salvape-tabela-keepa`. Sem WhatsApp.

- **2026-09-23** — Biotron jun/2026 × Keepa: 86 linhas, 3 ASINs odontológicos
  (câmara −4%, negato +9–10%). 6 ASINs Keepa são ração de outra linha. Canvas
  `biotron-tabela-keepa`. WhatsApp da tabela ainda sem “vou avaliar”.

- **2026-09-23** — Relaxshop: 3 PDFs do Zernio (massagem, Catálogo 2026, churrasco)
  cruzados com 10 ASINs Keepa. Tabela única no canvas `relaxshop-todos-catalogos-keepa`.
  Foot Ultra +27% (382 reviews); Bio Plus prejuízo; churrasco sem Keepa. monthlySold nulo.

- **2026-09-23** — Hot Flowers: baixei de novo a tabela atacado do Zernio (325 SKUs). Cruzamento
  com 13 ASINs Keepa: nenhum fecha 20%. Peridell e combo Dell+Peridell (melhor rank/reviews) saem
  no prejuízo — custo à vista acima da BB. Melhor margem é Ylang ~17% com demanda parada.
  Canvas `hotflowers-tabela-keepa`. Joyce Salvapé já respondida pelo dono; próximo WhatsApp era
  Hot Flowers (ainda não enviei).

- **2026-09-22** — Respostas Zernio: Ramuza/New Form/Trydal passaram WhatsApp de compras. `src_suppliers.whatsapp` atualizado e `apresentacao_fornecedor_novo` enviado nesses 3 números (one-shot). Tupan = ramal/e-mail; Medicate/Jamir = SAC, comercial por telefone.

- **2026-09-22** — Primeiro WhatsApp marcado em `src_suppliers.primeiro_contato_em` (`0070`). Quem já recebeu `apresentacao_fornecedor_novo` não recebe esse template de novo.

- **2026-09-22** — FBA esperado ignora faturamento com taxa R$ 0,00 (`0069_amazon_fba_ignora_zero.sql`).
  B20-BANHO-SUPERMEDY e BIC0948-VIT copiavam o último pedido zerado; a tarifa normal é R$ 6,00.

- **2026-09-21** — Produtos: faturamento e lucro do estoque se vender tudo no preço da oferta em destaque (disponível + a caminho, com custo e Buy Box). Sem oferta ou sem custo fica de fora dos dois totais.

- **2026-09-21** — Taxa fixa do preço Amazon é só o FBA (`0068_amazon_so_taxa_fba.sql`).
  Embrulho (`GiftwrapChargeback`) e estorno de frete (`ShippingChargeback`) saíram de
  `v_sku_fee_profile.fixed_fee`: o comprador paga e a Amazon estorna, o líquido é zero.
  BIC0948-VIT tinha aparecido com R$ 9,90 (6 + 3,90 de embrulho). `CORRETOR-BOOST-G`
  estava em R$ 13,90 em vez de R$ 5,00.

- **2026-09-21** — Dono: **não subir bot WhatsApp/Zernio em produção.** Worker local que ficou
  dias no ar mandou o `alerts` 18:30 no Telegram (prod sem bot). Processo na 8080 morto.
  Contexto da Fase 3 atualizado (margem desmembrada no Telegram, Keepa reviews/monthSold,
  vendas 30d, `ia volta`).

- **2026-09-18** — Teste Copespuma/Buba no zap de teste. Cotação em texto = preço, não MOQ.
  Webhook + túnel. `0061`–`0067` no overview. Kill switch off. Sem tela no amz-dash.

- **2026-09-17** — Sessão 11 (cont.): **Blindagem contra remessas parciais na Amazon (`0060_amazon_remessas_completas.sql`)**:
  - Investigado caso do guarda-chuva `CHUVA-906AZUL`: no pedido mais recente (702-3323166-5629042, de 2 un. a R$ 159,77 cada = R$ 319,54), a Amazon postou a remessa de apenas 1 das 2 unidades (Principal R$ 159,77 e FBA R$ 6,00), mas cobrou a comissão das duas unidades juntas (R$ 43,13).
  - Isso gerava duas distorções absurdas:
    1. A comissão parecia ter dobrado para 27,00% (`R$ 43,13 / R$ 159,77`), fazendo a margem no preço de R$ 150 parecer negativa (-R$ 9,58).
    2. O FBA era dividido por 2 unidades (`R$ 6,00 / 2`), aparecendo como R$ 3,00 em vez de R$ 6,00.
  - `0060_amazon_remessas_completas.sql`: exige que o pedido adotado na view seja de 1 unidade (`quantity = 1`) ou que todo o principal já tenha sido faturado (`abs(principal - item_price) < 1.00`). Com isso, seleciona o pedido faturado integralmente de 02/09: comissão real de 13,50%, FBA de R$ 6,00 e margem a R$ 150 volta a ser positiva (+R$ 7,66 / +5,1%).

- **2026-09-17** — Sessão 11 (cont.): **Amazon: comissão e frete FBA do último pedido (`0059_amazon_ultimo_frete_comissao.sql`) e conciliação de margem**:
  - **Diferença de margem 30d (Produtos R$ 16.774 vs Visão Geral R$ 10.414)**:
    - Explicado e conciliado: a aba de Produtos exibe a **Margem Bruta** dos produtos (`Receita - Taxas - Custo - Imposto` = R$ 16.773,82). A aba Visão Geral exibe como KPI de destaque a **Margem Líquida** (`Margem Bruta - R$ 6.140,28 de Publicidade/Ads` = R$ 10.633,54). Na tabela diária da Visão Geral, a soma da coluna Margem Bruta bate centavo por centavo com os R$ 16.773,82 de Produtos.
  - **Comissão e frete FBA do último pedido na Amazon (`0059_amazon_ultimo_frete_comissao.sql`)**:
    - O SKU `BIC0948-VIT` aparecia com frete FBA de R$ 3,19 porque no início do ano o item tinha FBA zerado/promocional, e a view fazia a média simples dos últimos 90 dias diluindo os R$ 6,00 atuais com os zeros passados.
    - `0059_amazon_ultimo_frete_comissao.sql`: atualiza `v_sku_fee_profile` para usar `distinct on (seller_sku) order by purchase_date desc, last_event_at desc`, pegando a comissão real e a taxa FBA unitária do **último pedido faturado**. Assim, alterações na tarifa de frete ou na alíquota de comissão da categoria entram em vigor imediatamente nas margens esperadas, Breakeven e Simulador de Recompra.

- **2026-09-17** — Sessão 11 (cont.): **Detalhamento de taxas no preço atual e calibração de comissão Amazon (13,5%)**:
  - **Detalhamento visual de taxas/frete embaixo do preço atual**:
    - Em `/ml/anuncios` e em `/produtos`: adicionada linha discreta em cinza (`text-faint`) abaixo do Preço Atual exibindo a dedução da comissão e frete/FBA no formato `-R$ X,XX · -R$ Y,YY`, com tooltip descritivo completo da alíquota e valores.
  - **Diagnóstico e correção da comissão da Amazon (`0058_amazon_comissao_13_5.sql`)**:
    - Investigação de por que a Amazon mostrava 12,0% em vez de 13,5%: nos eventos financeiros reais (`financial_events`), a Amazon debita a taxa de indicação em duas linhas separadas a cada pedido: `Commission` (12,0%) e `AmazonForAllFee` (1,5% do programa "Amazon para Todos").
    - Na view `v_order_item_fees_real`, o filtro de `referral_fee` incluía apenas `'Commission'` e `'ReferralFee'`. Com isso, o 1,5% sobrava e caía no cálculo de `fixed_fee` (taxa FBA fixa), inflando a tarifa FBA de ~R$ 6,00 para ~R$ 10,20 e fazendo a comissão parecer 12,0% em vez de 13,5%. Além disso, tratava 1,5% como valor fixo em reais no breakeven e simuladores.
    - `0058_amazon_comissao_13_5.sql`: inclui `'AmazonForAllFee'` no cálculo de `referral_fee` em `v_order_item_fees_real`, ajusta `v_sku_fee_profile` para isolar a tarifa pura de FBA (~R$ 6,00) e comissão de 13,50%, e refresca `mv_sku_pricing`. Ajustados também os fallbacks do simulador em `/produtos`.

- **2026-09-17** — Sessão 11 (cont.): **Busca inteligente, reordenação de colunas e correção de margem/frete no ML**:
  - `TableSearchBar.tsx` e `normalizeSearch` (em `lib/format.ts`): busca responsiva sem acentos/case por SKU, Título e ASIN/MLB em `/produtos` e `/ml/anuncios`.
  - Reordenação de colunas em ambas as telas unificadas (Amazon e ML) priorizando: SKU/Identificação, Preço Atual, Vendas 30d, Margem 30d, Tráfego e Estoque antes de colunas complementares.
  - **Diagnóstico e correção da margem unitária/frete no Mercado Livre (`/ml/anuncios`)**:
    - `0056_ml_frete_provisorio.sql`: cobre a janela de 24–48h na qual a comissão é faturada mas a linha de frete da transportadora ainda não caiu na fatura, provisionando o frete do pedido para evitar margem ilusória.
    - `0057_ml_ultimo_frete_pedido.sql`: expõe `last_order_date`, `last_shipping_seller` e `last_commission_pct` em `v_ml_product_summary_30d` via `distinct on` nos pedidos, permitindo que a margem unitária esperada hoje e o Simulador de Recompra adotem imediatamente o frete mais recente do item em vez de diluir na média dos 30 dias se o frete subir.
    - Corrigido o cálculo de margem unitária e breakeven em `/ml/anuncios`: removida trava rígida de 20% de comissão máxima que quebrava produtos com frete pesado pago pelo vendedor (ex.: Cadeira D400 `MLB6574788182`, onde as deduções totais do ML chegam a ~24,2%). Para itens com vendas recentes, prioriza a taxa e o frete da última venda apurada (`last_shipping_seller` + `last_commission_pct`), sincronizando perfeitamente a exibição do Preço Atual, Breakeven e Simulador de Recompra.

- **2026-09-17** — Sessão 11: **Link do anúncio nos SKUs do Mercado Livre**: `urlMl(permalink, itemId)`
  adicionada a `components/LinkAnuncio.tsx` e aplicada em todas as telas do ML onde o SKU é exibido
  (Anúncios, Estoque, Conversão, Vendas Diárias, Publicidade e Configurações vinculados/não vinculados).
  Abre o anúncio do Mercado Livre em nova aba com `rel="noreferrer"` usando o permalink real com
  fallback por `item_id`.

- **2026-09-17** — Sessão 11 (cont.): **Unificação da página de Produtos da Amazon**: antes dividida em
  duas seções/tabelas separadas (desempenho vs preços/Buy Box), agora consolidada em uma única tabela
  linha-a-linha por SKU contendo foto, identificação/ofertas, Meu Preço (com margem/un. e breakeven),
  Oferta em Destaque (Buy Box e concorrente), Preço p/ Destaque (FOEP estimado), custo unitário, vendas 30d
  (un. e R$), margem bruta 30d (R$ e %), tráfego/conversão/BB histórico, estoque/dias de cobertura e
  botão de ação (Igualar/Subir) fixo à direita. KPIs consolidados no topo e `PricingTable` unificado.
  Adicionado também o componente interativo `RecompraSimulador`: coluna na tabela que permite digitar
  qualquer novo custo de fornecedor em tempo real para simular a margem líquida resultante na Buy Box
  e no próprio preço de venda.

- **2026-09-17** — Sessão 11 (cont.): **Tabela unificada e simulador de recompra no Mercado Livre (`/ml/anuncios`)**:
  a tela de anúncios do ML recebeu a mesma arquitetura unificada da Amazon: cards de KPI no topo (Receita 30d,
  Margem Bruta, Margem pós-Ads, Unidades e Anúncios Ativos) e tabela completa com foto, SKU/Título com hyperlink,
  Preço Atual (com margem unitária líquida e breakeven), Custo unitário de estoque, Simulador de Recompra interativo
  (`RecompraSimulador`) calculando margem líquida R$ e % em tempo real para novos custos de compra, Vendas 30d,
  Margem Bruta 30d, Visitas/Conversão, Mercado Ads/ACOS, Margem pós-Ads e Estoque Fulfillment/cobertura.

- **2026-09-17** — Sessão 11 (cont.): **Favicon dinâmico da aba**: adicionado `apps/web/app/icon.tsx` gerando
  o ícone (gráfico de alta em teal `#0f766e` com cantos arredondados, combinando com a paleta do dashboard)
  via Next.js ImageResponse (Edge runtime), e atualizados metadados de título global.

- **2026-09-14** — Sessão 7 (Claude Code): **Fase 2 do sourcing montada** — migration `0034`
  (`src_suppliers` + as duas views), a skill `prospectar-fornecedores` e
  `docs/sourcing/fornecedores.mjs`. O que aprendemos prospectando 6 marcas à mão virou CHECK no
  banco: `whatsapp` recusa 0800 (é SAC de consumidor, não canal de revenda), exige evidência de que
  o número atende WhatsApp, e aceita fixo — porque o melhor fornecedor do lote atende WhatsApp em
  fixo. O formulário "Seja um Revendedor" ganhou colunas próprias em vez de virar "sem contato".
  De quebra, o `401 Invalid API key` que travou a sessão era o leitor de `.env` caseiro engolindo o
  comentário inline da linha da chave — não rotação. Corrigido em `docs/sourcing/env.mjs`, agora
  compartilhado pelos três scripts. **0034 aplicada pelo dono** no fim da sessão.

- **2026-09-15** — Sessão 8 (Claude Code): **o pipeline de sourcing foi refeito de ponta a ponta**, e
  no fim a **árvore de categorias da Amazon BR foi mapeada** (0044/0045): 454 nós de nível 1–3 por
  ~45 tokens, com `sold_by_amazon_pct` e concorrência de cada um. A escolha de categoria deixa de
  ser herdada. Apareceu `Casa › Móveis` — 349 mil produtos, 3,8% de Amazon, ticket R$ 738 — e ficou
  claro que Ferramentas é território da Amazon (35,4% na parte manual).
  A varredura de 14/09 foi descartada (filtros não uniformes) e refeita com filtros novos: sem teto
  de avaliações, **sem filtro de ofertas** e preço até R$ 1.500. O filtro de ofertas custava **60× o
  nicho** — medido contra o catálogo completo da Copespuma, respondia por 58 de 66 produtos
  perdidos. Resultado: **8.740 ASINs** contra 146 nas mesmas 5 categorias.
  O bot do dono assumiu o detalhamento (lê `v_src_asins_pendentes`, exporta no Keepa, grava em
  `src_candidates`) e carregou **8.720 candidatos**. Migrations 0034–0043: histórico de buscas,
  schema alinhado ao export real, `origem_ean` como coluna gerada, marca dos SKUs vinda do Catalog
  Items da Amazon, e a fila qualificada por EAN brasileiro (2.714 → 280 marcas).
  Três correções de método que valem mais que o código: **filtro de busca é de graça mas o que ele
  corta não volta**; **classificação derivada é coluna calculada, não estado gravado**; e **quando o
  casamento aproximado precisa de regra sobre regra, falta chave, não esperteza** (a marca existia
  na Amazon o tempo todo). A prospecção de fornecedor **será refeita**.
  Antes disso, na mesma sessão: **dois lotes de prospecção — 35 marcas gravadas**,
  10 com WhatsApp comercial verificado, 103 ainda na fila. E o **teto de custo passou a usar a
  conta real** (0036): comissão 13,5%, frete R$ 6 acima de R$ 79, imposto 9,5% e ads 4% — os ads
  não existiam na fórmula. Primeira marca testada de ponta a ponta foi a **Camesa**: com os preços
  do B2B na mão, 4 dos 5 produtos não fecham e um dá prejuízo — o pipeline entregou a resposta que
  se esperava dele, que é dizer "não" cedo. Ver "Sourcing — Fase 2" para os achados.
  Dois ajustes nasceram do lote: o PostgREST recusa lote cujas linhas não tenham as mesmas chaves
  (`fornecedores.mjs` agora completa com `null`, que é o valor certo — significa "não achei"), e a
  `como_abordar` da 0034 ignorava `contato_preferencial` (migration `0035`, falta aplicar).
  A regra do 0800 se pagou duas vezes: barrou o número que a Kacyumara rotula como WhatsApp, e
  separou o 0800 de lojista da Karsten e da Duoflex do 0800 de consumidor.

- **2026-09-14** — Sessão 6 (Claude Code): **frente de sourcing saiu do papel.** Plano completo em
  `docs/PLANO_SOURCING.md`, com o desenho em 7 estágios, as regras de segurança do WhatsApp e o
  limite de que a IA não negocia. O Keepa foi testado contra a conta real e **aprovado** (8/8 ASINs
  do dono encontrados, histórico de 4–6 mil pontos, marca limpa) — o receio de cobertura rasa no
  Brasil não se confirmou; o gargalo é a taxa de 1 token/min. Migration **0032** aplicada; busca em
  10 subcategorias rendeu 1.223 ASINs por ~120 tokens; o filtro de EAN brasileiro (789/790) separou
  595 nacionais de 628 importados — sinal que funciona onde o filtro de marca genérica falha, porque
  pega a Amazon Global. CSV da UI importado com comissão, FBA e EAN. Prospecção validada à mão em 6
  marcas, e o padrão de busca está documentado: procurar "seja um revendedor", não "contato".
  Duas marcas que o dono já compra (Hidrolight, Dellamed) apareceram sozinhas na busca, o que afere
  o método. Ficam abertos: nicho errado dominando o resultado, proxy de avaliações que quebra em
  silêncio, e a conversão avaliação→venda que precisa ser calibrada com dado real.

- **2026-09-13** — Sessão 5 (cont.), tarde. **Publicidade**: os 8 dias mais negativos do ano eram
  todos dia de cobrança do cartão — o fallback das Finances não é gasto diário, e nove meses estavam
  espremidos em 26 dias de ~R$ 2.500. **0031** rateia e corta o fallback explicitamente (aplicada e
  validada). **Visão geral** ganhou período personalizado e agrupamento por dia/semana/mês, nos dois
  canais; `agrupar` virou genérico porque os dois P&L têm colunas diferentes. **Auditoria do ML**:
  só faltava o seletor de período — 0028 e 0031 não se aplicam lá (o `mlItems` já busca anúncio
  `closed`; a cobrança de ads do ML é diária) e a 0030 herda de graça porque a resolução é na origem.
  Corrigido um **BOM** que eu mesmo introduzi em dois arquivos do web e que teria desarmado
  `"use client"` / `"use server"` sem erro de typecheck. Limpeza de `sync_runs` órfãos passou a usar
  o instante de boot como referência, em vez de "10 minutos atrás".

- **2026-09-13** — Sessão 5 (Claude Code), manhã. Confirmado que o backfill do `orders` fechou
  (12.831 pedidos, um ano de histórico, itens completos) e feito o `git push` represado. O
  `refresh_dashboard()` falhou como estrutural, não como azar: o site passou o dia com a foto
  anterior ao backfill (`mv_order_item_margin` em 2.725 de ~11.276 linhas) → **0026** quebra o
  refresh em um passo por função. Com as matviews em dia, apareceram os dois achados da sessão:
  **vendas com custo zero** (os totais que se anotou eram de histórico parcial), causadas sobretudo
  por SKUs que vendem mas não têm anúncio ativo e por isso nunca entravam no `sku_map` → **0028**
  + `seedSkuMap()`;
  e o **banco acima do limite do free tier** (0,513 de 0,5 GB), com 77% de `financial_events` sendo
  uma coluna `raw` que nenhuma view lê e que é duplicada por tipo de taxa → **0027** (retenção +
  job `prune`). **0029** põe as views de conferência do FIFO para ler o cache, destravando a revisão
  do custo histórico. 0026 aplicada; 0027–0029 aguardando.

- **2026-09-13** — Sessão 4 (Claude Code), madrugada. Retomada em máquina nova: repo clonado do zero, Git + chave SSH
  + Node 22 portátil instalados (ver "Ambiente de desenvolvimento no Windows"). Diagnóstico do backfill deixado
  rodando na sessão 3: `orders` saudável (12.827 pedidos, histórico desde 17/09/2025, fase de itens em andamento) e
  `finances` **quebrado desde o primeiro minuto** — a Finances API recusa intervalo > 180 dias e o job pedia 365,
  falhando antes do `setCursor`, o que fazia toda execução repetir o mesmo erro. Corrigido com janelas de 175 dias
  e cursor por janela; depois, com upsert adaptativo (parte o lote ao meio) porque lote de 500 estourava o statement
  timeout de 8 s com o `orders` escrevendo em paralelo. Backfill de finanças rodado da máquina local, de propósito,
  para não redeployar o Railway e matar as horas já gastas do `orders`. Descoberto no caminho que `orders.ts` reseta
  `items_synced` de todo pedido paginado, o que torna qualquer reinício muito caro (anotado em Próximos passos).

- **2026-09-12/13** — Sessão 3 (Claude Code), longa. Canal **Mercado Livre** do zero até produção (plano, OAuth com
  refresh token rotativo, cliente, 6 jobs, migrations 0017–0023, 8 telas em `/ml`, Mercado Ads por anúncio).
  **Custo histórico FIFO** (0024/0025) com fila única por EAN consumida pelos dois canais. **Bot do Telegram** com
  alertas em SQL e briefing escrito por Claude. Correções de margem no ML achadas investigando dias negativos:
  frete do comprador é receita (0020), acréscimo de parcelamento também (0022), dia sem venda sumia do P&L (0022),
  custo sobrevive à variação removida (0021). Dois vínculos anúncio→produto trocados foram corrigidos
  (`MBA024-VIT` apontava para o fornecedor errado; as duas variações do estetoscópio para a cor mais barata),
  escondendo R$ 1.858 de custo. Descoberto que o histórico de pedidos da Amazon só ia até junho/2026 → backfill de
  1 ano disparado no fim da sessão.

- **2026-09-11** — Sessão 1 (Claude): plano, schema, views, RLS, worker completo (exceto Ads), site com 7 telas, build OK. Ponte com `itens_nfe` definida. Custo por estoque (0004). SQL validado só sintaticamente (pglast). Nada executado contra APIs reais.
- **2026-09-11** — Sessão 2 (Claude Code, terminal): primeira execução real. Build do `@amz/db`, `.env` do worker e `.env.local` do site preenchidos, `SYNC_SECRET` gerado. listings/inventory OK; orders/finances rodando; traffic parcial (quota). Retry 429 mais paciente, cursor por janela (traffic) e cursor antecipado + retomada de itens (orders). Site rodando em `http://localhost:3000`.
- **2026-09-12** — Sessão 2 (cont.): migrations 0005–0013 (cache de margem/custo, SEM GTIN, kits, pending, frete grátis, imagens,
  preços/Buy Box, devoluções); Ads API; dark mode; SubmitButton; tabela de preços com Igualar/Subir (Listings API); git iniciado,
  build de produção OK, roteiro de deploy (Railway + Vercel) em "Próximos passos". Worker local em `npm run dev:worker` sem sync na largada.
- **2026-09-12** — Sessão 3 (cont.): Mercado Ads integrado (0023). A conta já tinha acesso com o mesmo token
  (advertiser 993237); o caminho é `/advertising/{site}/advertisers/{adv}/product_ads/{campaigns,ads}/search` com
  header `Api-Version: 2` — sem o header responde 404, e a doc pública bloqueia leitura automática (403).
  Achado: R$ 271,46 de ads em 30 dias contra R$ 114,70 de margem bruta dos anúncios patrocinados → o canal fica
  negativo por causa da publicidade. Tela `/ml/publicidade` e colunas Ads/ACOS/margem−ads em `/ml/anuncios`.
- **2026-09-12** — Sessão 3 (Claude Code): canal **Mercado Livre** completo na branch `feat/mercado-livre`.
  Decisão do dono: **canais totalmente separados** (nada de view unificada nem de somar visitas/vendas), compartilhando
  só o custo das notas fiscais; e tudo testável em dev sem tocar em produção. Entregue: `docs/PLANO_MERCADO_LIVRE.md`,
  migrations 0017 (8 tabelas `ml_*`) e 0018 (views `v_ml_*` + `mv_ml_order_item_margin` + `refresh_ml_dashboard()`),
  `meli/{auth,client}.ts`, `npm run ml:auth`, jobs `ml_items|ml_orders|ml_stock|ml_billing|ml_visits`, e 7 telas em
  `/ml` com navegação própria. Primeira carga real: 32 anúncios, 872 pedidos (872 fretes), 5.078 linhas de
  faturamento (12 meses), 1.338 dias-anúncio de visitas.
