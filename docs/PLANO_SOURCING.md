# PLANO_SOURCING.md — Buscador de produtos e prospecção de fornecedores

> Escrito em 13/09/2026, a pedido do dono. Plano, não implementação: nada aqui foi construído.
> Leia `CONTEXT.md` antes — este documento assume a arquitetura que já existe (worker no Railway,
> site na Vercel, Supabase, canais Amazon e Mercado Livre).

## 1. O que é

Um pipeline que descobre produtos com potencial de venda, identifica a marca, encontra e aborda o
fornecedor, lê o catálogo que ele mandar, calcula a margem com os **custos reais deste negócio** e
manda no Telegram uma sugestão de compra com retorno estimado.

Sete estágios, cada um com uma fonte e um gate humano definido:

```
1 DESCOBRIR    Keepa (Amazon) + JoomPulse (ML/Shopee) → produtos/categorias com oportunidade
2 QUALIFICAR   filtros do dono + as views de custo deste projeto → o que vale perseguir
3 IDENTIFICAR  marca do produto → fabricante/distribuidor
4 ENCONTRAR    web search → site, e-mail, WhatsApp, CNPJ do fornecedor
5 ABORDAR      WhatsApp Cloud API (template) ou e-mail → pedir catálogo e tabela de preços
6 LER          PDF/Excel/texto que o fornecedor mandar → produtos, preços, MOQ, prazo
7 DECIDIR      margem pelas regras que já existem em SQL → sugestão no Telegram
```

O estágio 7 reaproveita o ativo mais valioso do projeto: **já existe uma régua de custo e margem
auditada** (`v_sale_cost`/FIFO, `v_sku_fee_profile`, `settings.tax_pct`, comissão e taxa fixa reais
por SKU vindas de eventos financeiros). Um produto novo pode ser avaliado com as mesmas taxas que
os produtos atuais pagam de verdade, não com estimativa de planilha. Nenhum concorrente de
"ferramenta de sourcing" tem isso: eles não conhecem a sua operação.

## 2. O que já está validado (feito em 13/09/2026)

Não é especulação — rodei as consultas.

**JoomPulse cobre ML e Shopee e é um product finder completo.** Cubos relevantes:

| Cubo | Para quê |
|---|---|
| `MlbCategoriesMonthly` | GMV, vendedores, crescimento, ticket médio e **`opportunityLevel`** por categoria, L1–L7 |
| `MercadoProductsWeekly` (família) | listing/produto: preço, vendas estimadas, **marca**, reviews, buy box, concorrentes |
| `MlbCategoryKeywords` | palavras em tendência por categoria (grupos `growth`/`search`/`trend`) |
| `MlbSellersSnapshot`, `MlbCategoryShop` | perfil e ranking de vendedores |
| `Shb*` | equivalentes da Shopee Brasil |
| `JprProductsMeli` | produto JoomPro ↔ melhor match no ML (sourcing na China) |

Prova de conceito, no nicho atual (Saúde, `MLB264586`, R$ 797 M/mês de GMV estimado):

```
Subcategorias com opportunityLevel=high, nível ≥ 3:
  MLB438498 Controle e Medição        R$ 46,6 M   14.507 vendedores   R$ 3.212/vendedor
  MLB409095 Instrumentos Médicos      R$ 46,3 M   24.370 vendedores   +9,5% MoM
  MLB264197 Nebulizadores/Inaladores  R$ 16,2 M    4.574 vendedores   +50,3% MoM  ← crescimento
  MLB264181 Cadeiras de Rodas         R$ 15,3 M    3.530 vendedores   ticket R$ 1.307
```

Depois, marcas dentro de Cadeiras de Rodas — o estágio 3 funcionando:

```
DELLAMED     R$ 3,04 M/mês   215 vendedores   727 produtos
WINNERMED    R$ 1,06 M/mês    15 vendedores   ← R$ 1 M com 15 concorrentes
PROLIFE      R$ 356 k/mês      34 vendedores
ORTOBRAS     R$ 149 k/mês      67 vendedores
```

**Você já vende cadeira de rodas** (`CADEIRA DE RODAS D100/D400`, `CADEIRA 4 RODAS HIGIENICA`). Ou
seja, o buscador já apontaria oportunidade adjacente ao que você conhece — que é o melhor tipo.

⚠️ **As vendas do JoomPulse são estimativas, não transações.** Toda tela e todo alerta que usar
esses números tem de dizer isso. É a mesma disciplina do `fees_estimated` e do `source` em
`v_ads_spend_daily`.

## 3. A parte que a API da Anthropic já resolve

Quatro coisas que eu ia propor construir **já existem nativamente** e mudam o desenho:

| Estágio | O que eu ia construir | O que usar |
|---|---|---|
| 4 ENCONTRAR | scraper do Google | server tool `web_search_20260209` (roda na Anthropic) |
| 6 LER PDF | OCR + parser | input `document` nativo (base64 ou Files API), 32 MB / 600 páginas |
| 6 LER Excel | biblioteca de xlsx | server tool `code_execution` (pandas no sandbox) |
| 5/6 loop | máquina de estados à mão | Tool Runner (`client.beta.messages.tool_runner`) |

Duas mais, importantes:

- **Structured outputs** (`output_config: {format: {...}}`) e `strict: true` nas tools: a extração de
  catálogo devolve JSON validado por schema, em vez de texto para eu parsear com regex.
- **Citations** (`citations: {enabled: true}` no bloco `document`): cada preço extraído carrega
  `page_location`. Quando a margem der estranha, você vê a página do PDF de onde veio o número. Isso
  é o equivalente do `raw_payloads` para catálogo de fornecedor — e depois do que aprendemos hoje
  sobre auditoria de dados, não é opcional.

**Modelo e custo** (preços de tabela, Claude API): Opus 5 `claude-opus-5` $5/$25 por MTok; Sonnet 5
`claude-sonnet-5` $2/$10; Haiku 4.5 `claude-haiku-4-5` $1/$5. Batches API = 50% de desconto para o
que não é urgente. Prompt caching ≈ 90% mais barato no prefixo repetido.

Divisão recomendada: **Opus 5 decide** (qualificar produto, avaliar margem, redigir abordagem,
conversar com fornecedor), **Haiku 4.5 extrai** (normalizar marca, achar contato numa página,
transcrever tabela). Não desça o Opus para economizar no estágio que decide compra: o erro custa
mais que o token.

## 4. O problema do JoomPulse, e como resolver

**O JoomPulse não tem API HTTP — só MCP.** É o buraco arquitetural deste plano, porque o worker no
Railway precisa consultar sozinho, às 4 da manhã, sem mim na frente.

Três caminhos, em ordem de preferência:

1. **MCP connector da Anthropic API.** Se o servidor JoomPulse for um MCP **remoto com URL**, o
   worker chama a Messages API passando `mcp_servers: [{type: "url", url, name}]` **e**
   `tools: [{type: "mcp_toolset", mcp_server_name: <o mesmo name>}]`, com beta `mcp-client-2025-11-20`.
   As duas metades são obrigatórias — só `mcp_servers` é rejeitado como erro de validação. Isso
   resolve de forma limpa: o worker não implementa nada de JoomPulse, só pede ao Claude.
   **A confirmar:** se o MCP é remoto/URL ou se é local ao claude.ai. Isso decide tudo neste item.
2. **Cache local materializado.** Uma sessão minha (ou um agente agendado) roda as consultas
   CubeJS periodicamente e grava em tabelas `srcCategorias`/`srcProdutos` do Supabase. O worker lê
   só do Supabase. Mais trabalho, porém desacopla e dá histórico — que o JoomPulse não guarda para
   você.
3. **Grok bot no site.** Último recurso. Scraping de UI quebra sem avisar, e "quebra sem avisar" é
   exatamente a categoria de falha que mais nos custou hoje.

**Recomendação:** tentar (1); se não der, (2) — que tem valor próprio: uma categoria que você
acompanha há seis meses conta uma história que um snapshot não conta.

## 4.1 Keepa — o que é, o que custa e o que ele acrescenta

Keepa é o oposto do JoomPulse: **tem API HTTP documentada e autenticada por chave**. O worker fala
com ela direto, no mesmo padrão de `spapi/client.ts`.

**Cobre a Amazon Brasil — `domain = 12`.** Mas com uma ressalva que muda o desenho: o endpoint
**Best Sellers não é suportado no Brasil**. (Num rascunho anterior deste plano eu listei Best
Sellers como fonte; estava errado.) A descoberta no BR tem de sair do **Product Finder**, não de
lista de mais vendidos.

### Mecânica de tokens — é o mesmo padrão que já existe aqui

Bucket que enche a uma taxa fixa por minuto conforme o plano, 24/7, **usando ou não**; tokens não
usados expiram em 60 min; toda resposta traz `tokensLeft` e `refillIn`. É exatamente a forma do
`spRequest({op})` com token bucket por operação — reaproveite a estrutura, não reinvente.

| Operação | Custo |
|---|---|
| **Product Finder** (busca por filtros) | 10 tokens + 1 por 100 ASINs retornados |
| **Product** (detalhe de 1 ASIN) | 1 token, mais os opcionais |
| **Offers** (`offers=N`, vendedores da oferta) | +6 tokens por página de 10 ofertas; mínimo 5 se nada vier |
| Opcionais `stock`, `buybox`, `rating`, `stats` | somam ao custo base |

Dimensionamento de um ciclo diário: varrer 1.000 produtos custa ~20 tokens (Finder) + ~1.000
(detalhe) ≈ **1.020 tokens**. Pedir a lista de vendedores desses 1.000 custa **+5.000 a 6.000**.
Conclusão de arquitetura: **peça `offers` só para os candidatos que passaram no filtro**, nunca na
varredura. É a diferença entre caber num plano barato e não caber.

**A confirmar no seu painel:** plano contratado e tokens/minuto. O resto do dimensionamento sai daí.

### O que o Keepa acrescenta sobre a SP-API que você já tem

Esta é a pergunta que importa, porque você já paga (em cota) uma API da Amazon — e boa parte do que
o Keepa vende, você já tem melhor.

| Dado | Você já tem | Keepa acrescenta |
|---|---|---|
| Preço e Buy Box **dos seus ASINs** | `pricing`, de hora em hora (`getItemOffersBatch`, `getCompetitiveSummary`, FOEP) — **dado real** | Nada. **Não gaste token aqui.** |
| Taxas reais | Finances + `v_sku_fee_profile` — comissão e taxa fixa efetivas | Nada. O seu é melhor: é o que a Amazon cobrou. |
| Suas vendas, estoque, tráfego | SP-API | Nada |
| **Produtos que você NÃO vende** | ❌ nada | **Tudo.** É a razão de existir do Keepa aqui |
| **Histórico** de preço/BSR de concorrentes | ❌ nada | Série temporal longa por ASIN |
| **Descoberta por filtro** no catálogo inteiro | ❌ nada | Product Finder, com mais de mil filtros (`_gte`/`_lte`, categoria, BSR, preço, avaliações, nº de ofertas, `buyBoxSellerId`…) |
| Vendas estimadas de terceiros | ❌ nada | Estimativa (**não é transação** — mesma disciplina do §10.2) |

**Regra que sai daí:** o Keepa serve para olhar **para fora**; a SP-API para olhar **para dentro**.
Todo ASIN que já está em `sku_map` é consultado pela SP-API, não pelo Keepa — economiza token e usa
dado real. O `srcDiscover.ts` deve filtrar contra `sku_map` **antes** de pedir detalhe ao Keepa.

### O risco específico do Keepa no Brasil

O Keepa nasceu para EUA/Europa. No `amazon.com.br` a cobertura é historicamente **mais rasa**:
menos ASINs rastreados, histórico mais curto, estimativa de vendas menos calibrada — porque depende
do volume de usuários observando aquele marketplace. Some-se a isso a ausência de Best Sellers.

**Não dá para saber de antemão se é bom o bastante para o seu nicho.** Então o teste é barato e
vem primeiro: com a chave em mãos, rodar um Product Finder nas categorias de saúde/ortopedia e
comparar com o que você **sabe** — seus próprios ASINs, seus concorrentes conhecidos. Se o Keepa não
enxergar bem o nicho, **a Fase A roda só com JoomPulse** (que é ML e Shopee, e já se provou nas
consultas do §2), e a Amazon entra por outro caminho. Isso é um gate, não um detalhe: define se
metade da fonte de descoberta existe.

## 5. Como encaixa no que existe

Regra: **canal novo não contamina canal existente.** É a mesma decisão que manteve o ML apartado da
Amazon, e ela se paga.

```
apps/worker/src/
  jobs/
    srcDiscover.ts    estágio 1–2  cron diário   Keepa + JoomPulse → src_candidates
    srcSupplier.ts    estágio 3–4  cron diário   marca → fornecedor + contato
    srcOutreach.ts    estágio 5    cron útil     dispara os aprovados (fila, nunca em lote cego)
    srcInbox.ts       estágio 6    webhook       lê resposta, extrai catálogo
    srcAnalyze.ts     estágio 7    cron          margem + sugestão no Telegram
  lib/
    keepa.ts          cliente HTTP + rate limit (espelha spapi/client.ts)
    agent.ts          Anthropic SDK: tools, MCP connector, structured outputs
    whatsapp.ts       Meta Cloud API: envio, template, janela de 24h
supabase/migrations/
  0032_sourcing.sql   tabelas src_*
  0033_sourcing_views.sql  v_src_opportunity (margem estimada em SQL, não em TS)
apps/web/app/(src)/    telas: Oportunidades, Fornecedores, Conversas (a "tela do WhatsApp")
```

Três coisas herdadas de graça, e é por isso que este plano é viável aqui e não num projeto novo:

- **`runJob()`** dá log em `sync_runs`, cursor, captura de erro e alerta de falha.
- **`agendarRefresh()`** (0026/0031) já sabe coalescer refresh de matview.
- **A régua de margem em SQL.** `v_sku_fee_profile` tem comissão % e taxa fixa **reais** por SKU,
  de eventos financeiros de 90 dias. Para um produto novo, usa-se o perfil da categoria mais
  próxima — muito melhor que chutar 16%.

Convenção a manter (CLAUDE.md): **a margem do produto candidato é calculada em SQL**, em
`v_src_opportunity`. O TypeScript só orquestra e exibe. Se a regra de margem viver em dois lugares,
ela divergirá — e esse foi o problema que a sessão de hoje passou o dia consertando.

## 6. WhatsApp: a parte que pode dar errado de verdade

Aqui é onde eu recomendo cautela, e não é cautela genérica — são regras do Meta com consequência.

### 6.1 O que a Cloud API impõe

- **Template de marketing** exige aprovação prévia por categoria (`MARKETING`), e o Meta rejeita
  texto que pareça spam. Você disse que já tem um aprovado — ótimo, é o pré-requisito.
- **Janela de 24 h.** Fora dela você só manda template. Quando o fornecedor responde, abre uma
  janela de serviço de 24 h em que a conversa é livre. **Todo o diálogo do agente tem de acontecer
  dentro dessa janela**; se ela fechar, só um novo template reabre. O agente precisa saber que hora
  é — e responder rápido é vantagem competitiva aqui.
- **Qualidade do número.** Bloqueios e denúncias derrubam a nota do número; nota baixa reduz o
  limite e pode suspender o envio. Um disparo automático para 200 fornecedores que não te conhecem
  é o cenário clássico de queimar o número.
- **Tier de volume.** Começa baixo (na faixa de 250–1.000 conversas iniciadas por 24 h) e escala com
  histórico e qualidade. Confirme o seu tier antes de dimensionar o funil.

### 6.2 As regras que eu colocaria no sistema

1. **Rate limit de abordagem muito abaixo do tier.** Comece em **10–20 fornecedores por dia**. Não é
   timidez: é proteção do ativo. Um número banido custa mais que dois meses de funil lento.
2. **Fila com aprovação humana no primeiro contato.** O agente **monta** a lista e o texto; você
   aprova no Telegram com um toque (ou na tela de Conversas). Abordagem fria automática em massa,
   sem revisão, é o caminho mais rápido para o banimento e para uma primeira impressão ruim com um
   fornecedor que você talvez queira pelos próximos dez anos.
3. **Opt-out obrigatório e respeitado para sempre.** "Não quero receber" → `src_suppliers.blocked` e
   nunca mais, em nenhum canal. Registre data e texto.
4. **E-mail primeiro quando existir.** Menos risco, mais espaço para apresentar a empresa, anexo
   permitido, e não queima número. WhatsApp é melhor para *continuar* uma conversa que o fornecedor
   já aceitou do que para *começar* uma.
5. **Identifique-se como empresa, sempre.** Nome da loja, CNPJ, e que é uma abordagem comercial.
   Fornecedor sério responde melhor e é o que a LGPD espera.

### 6.3 O limite duro: a IA não negocia

**A IA pede catálogo, responde dúvidas factuais sobre quem você é, e agenda.** Ela **não**:

- confirma preço, prazo, quantidade ou condição de pagamento;
- fecha pedido;
- fala de exclusividade, volume futuro ou qualquer coisa que crie expectativa.

Qualquer mensagem do fornecedor que contenha proposta, número ou pergunta comercial → **escala para
você** e o agente responde só "vou confirmar e te retorno". O motivo não é técnico e sim contratual:
no Brasil, mensagem de WhatsApp de quem se apresenta como a empresa **é prova** em disputa
comercial. Um agente que "concorda" com um preço cria obrigação.

Implementação: um classificador (Haiku, barato) roda em toda mensagem recebida e decide
`auto_ok | escalar`. O default em dúvida é **escalar**. E toda mensagem enviada pelo agente fica em
`src_messages` com o texto exato e o modelo que a gerou — auditoria, não log.

## 7. A tela do WhatsApp no site

**Sim, é possível — e é necessário.** A Cloud API **não tem inbox**: o WhatsApp Manager mostra
pouco, e o número, quando ligado à Cloud API, não funciona no app do celular. Se você não construir
a tela, **você não vê as conversas**. Isso não é um extra, é parte do estágio 5.

Como funciona: o Meta manda **webhook** a cada mensagem recebida e a cada mudança de status
(enviada/entregue/lida/falhou). Você grava tudo e renderiza.

```
POST /whatsapp/webhook   no worker (Railway já tem domínio público HTTPS)
  GET  → verificação do Meta (hub.mode/hub.verify_token/hub.challenge)
  POST → valida a assinatura X-Hub-Signature-256 (HMAC-SHA256 com o app secret) e grava
```

Três armadilhas que valem estar escritas antes de implementar:

- **Valide a assinatura.** Sem isso, qualquer um que descubra a URL injeta mensagem falsa no seu
  banco — e o agente responde a ela. O endpoint é público por necessidade.
- **Responda 200 imediatamente** e processe depois. O Meta reenvia em caso de timeout, e reenvio com
  processamento lento gera resposta duplicada ao fornecedor.
- **Idempotência por `message.id`.** O Meta reenvia; `upsert` por chave natural, exatamente como
  toda escrita deste projeto (é a convenção do CLAUDE.md, e aqui ela evita mandar dois "olá").

A tela em si: `/fornecedores/[id]/conversa`, lista de threads + balões, Server Component lendo do
Supabase, com uma caixa para você escrever à mão. Mídia (PDF que o fornecedor mandar) baixa pela
Graph API — a URL do Meta expira, então baixe e guarde no Supabase Storage na hora do webhook, ou o
catálogo se perde.

**Railway hospeda isso bem.** O worker já é um container persistente com HTTP público e cron —
exatamente o que um webhook 24/7 precisa, e o motivo pelo qual serverless não serviria. O `POST
/refresh` que criamos hoje é o mesmo padrão. Custos e limites do plano Railway: a confirmar.

## 8. Schema (esboço)

```sql
src_candidates      -- estágio 1-2: o que achamos
  tenant_id, id, source ('keepa'|'joompulse'), marketplace ('amazon'|'meli'|'shopee'),
  external_id (ASIN/MLB), title, brand_raw, brand_id, category_id, category_path,
  price, est_units_1m, est_gmv_1m, num_sellers, reviews_count, reviews_rating,
  opportunity_score numeric,          -- calculado em SQL, não em TS
  estimates_disclosed bool default true,
  status ('novo'|'qualificado'|'descartado'|'em_prospeccao'|'comprado'),
  discarded_reason, raw jsonb, synced_at
  primary key (tenant_id, source, external_id)

src_brands          -- estágio 3: marca normalizada
  tenant_id, brand_id, name_normalized, names_seen text[], cnpj, site, is_manufacturer, notes

src_suppliers       -- estágio 4: fornecedor
  tenant_id, supplier_id, brand_id, company_name, cnpj, site, email, phone_e164,
  source_url, confidence numeric, blocked bool default false, blocked_at, blocked_reason

src_threads         -- estágio 5: uma conversa
  tenant_id, thread_id, supplier_id, channel ('whatsapp'|'email'),
  state ('fila'|'aprovado'|'enviado'|'respondeu'|'catalogo_recebido'|'encerrado'|'escalado'),
  window_expires_at,                  -- a janela de 24 h do WhatsApp
  approved_by, approved_at

src_messages        -- toda mensagem, nos dois sentidos
  tenant_id, message_id (id do Meta = idempotência), thread_id, direction ('in'|'out'),
  body, media_url, media_storage_path, template_name, model_used, classified_as,
  status ('sent'|'delivered'|'read'|'failed'), error, raw jsonb, created_at

src_catalog_items   -- estágio 6: o que o fornecedor ofereceu
  tenant_id, id, supplier_id, thread_id, source_message_id,
  description, brand, ean, unit_cost, moq, lead_time_days, currency,
  citation jsonb,                     -- página/trecho do PDF de onde saiu o número
  matched_product_id,                 -- liga em v_products via product_aliases
  confidence numeric
```

`v_src_opportunity` junta `src_catalog_items` + `v_sku_fee_profile` + `settings.tax_pct` e devolve
margem estimada, ponto de equilíbrio, payback e capital necessário (`unit_cost × moq`). **Em SQL.**

## 9. Fases

Ordem definida pelo dono em 13/09/2026, e ela segue a dependência real do pipeline: cada fase
alimenta a seguinte.

| Fase | Entrega | O que destrava |
|---|---|---|
| **1 · BUSCADOR** | Estágios 1–3: Keepa (Amazon) + JoomPulse (ML) → candidatos **com marca** + tela Oportunidades | Nada existe sem isto. É a fase que gera o fluxo de tudo o que vem depois |
| **2 · CONTATO** | Estágio 4: marca → fornecedor, com site, e-mail, WhatsApp e CNPJ | Transforma marca em alguém para falar |
| **3 · CONVERSA + CATÁLOGO** | Estágios 5–7: abordagem, diálogo, leitura de catálogo, margem e sugestão no Telegram | O produto completo |

> Registro de uma divergência, para quem ler depois: num rascunho anterior eu propus começar pela
> leitura de catálogo (a antiga "fase C"), argumentando risco menor — não depende de Keepa, Meta nem
> LGPD. O dono manteve a ordem acima e **está certo**: a análise de catálogo sem o buscador roda
> vazia, porque hoje chegam poucos catálogos. Quem cria a demanda para as etapas seguintes é o
> buscador. O argumento antigo era de risco de engenharia, não de valor.

Dentro da Fase 3, a sequência interna continua valendo por segurança: **e-mail antes de WhatsApp**,
e **a tela de Conversas antes do primeiro disparo** (§7 — sem ela ninguém vê as mensagens).

---

## 9.1 Fase 1 — o buscador, tarefa a tarefa

Objetivo: toda manhã, uma lista de produtos com potencial, **com a marca identificada**, nos dois
marketplaces, já descontado o que você vende.

### T0 · Teste de cobertura do Keepa — ✅ FEITO em 13/09/2026, APROVADO

Rodado contra a conta real, `domain 12`, custo ~19 tokens. **A cobertura no Brasil é boa** e o meu
receio do §4.1 não se confirmou — a Fase 1 nasce com **Amazon + ML**.

Gabarito: 8 ASINs que o dono vende, escolhidos do `sku_map`. **8 de 8 encontrados**, todos com
histórico de preço e **todos com marca preenchida** — que é a peça de que a Fase 2 depende.

```
B0CHN8H4QQ  6 categorias  4.493 pts de histórico  marca=Dellamed    monthlySold=50
B099XBH72R  2 categorias  5.493 pts               marca=BIC.        monthlySold=100
B0CGSMPW4J  2 categorias  5.700 pts               marca=BUBA        monthlySold=300
B099P3HDTG  5 categorias  6.027 pts               marca=CLINK       monthlySold=50
B0CH92Y1JQ  2 categorias  4.849 pts               marca=Hidrolight
B0CKLWKWSB  2 categorias    407 pts               marca=SUPERMEDY
B0CSPBK8DB  2 categorias  5.040 pts               marca=BUBA
B0HHBZPDZR  sem rank         1 pt                 marca=Genérico   ← anúncio novo/fraco
```

Três achados que melhoram o plano:

1. **O histórico é profundo, não raso** — 4.000 a 6.000 pontos de série de rank, anos de dados. Era
   exatamente o risco que eu levantei e ele não existe neste nicho.
2. **`monthlySold` vem preenchido** (50, 100, 300). Esse é o "comprado no mês passado" **da própria
   Amazon** — dado real, não estimativa do Keepa. É um sinal muito melhor que estimativa para o
   `opportunity_score` do T5; quando existir, use-o e marque como medido.
3. **Marca vem limpa** ("Dellamed", "BUBA", "Hidrolight"), bem melhor que o JoomPulse, onde
   apareceram `DELLAMEDD800PARAPORTATIL` e afins. O T4 continua necessário para o lado ML e para
   casar as duas fontes (`BIC.` com ponto, `Genérico` como marca).

**Product Finder funciona no BR:** devolveu 50 ASINs num filtro por faixa de preço e rank.

### Product Finder (`/query`) — o que foi aprendido na prática

O `/query` devolve **só `asinList`**; o detalhe vem do `/product`, 1 token por ASIN (2 com `stats`,
6 com `offers`). **Os filtros do `/query` são grátis** — logo, filtrar duro ali é sempre melhor que
trazer lixo e pagar 1 token por produto para descobrir que não presta.

Custo do `/query`: **11 tokens** por página (10 + 1 por 100 ASINs), independente de quantos filtros.

Detalhes que custaram tentativa e erro, e que ninguém redescobre sozinho:

| Ponto | Valor |
|---|---|
| `perPage` | mínimo 50, aceita **100**. Fora disso: `combination of perPage and page exeeds limit` |
| `productType` | vai como **string** (`["0"]`), não número |
| `/category` em lote | **máximo 10 ids** por chamada |
| **Excluir marca** | prefixo **`✜`** (U+273C) em `brand` — informado pelo dono, não está óbvio na doc |
| `/search type=category` | só acha por nome **exato** ("Bancos de banho" acha, "Saúde" não) |
| Erro de parâmetro | **não consome token** (`tokensConsumed: 0`) |

Exclusão de marca genérica (produto genérico não tem fornecedor para abordar, que é o objetivo
do pipeline):

```json
"brand": ["✜generic", "✜generico", "✜genérico"]
```

Funil medido em "Bancos de banho" (`50295116011`), para calibrar expectativa:
381 produtos → 265 com preço R$ 50–800 → 39 com rating ≥ 4,0 → **33** com avaliações ≤ 300.

### A estratégia que barateia tudo: a API devolve ASIN, a UI devolve os dados

Descoberto em 14/09/2026, por ideia do dono. A UI do Keepa (Product Viewer) aceita **subir uma lista
de ASINs** e exporta CSV com todos os campos — e usa a assinatura do **site**, que é cota separada
da API. Comparando para 1.000 produtos:

```
API busca + API detalha    20 + 2.000 = 2.020 tokens  ≈ 34 h a 1 token/min
API só busca, UI detalha   20 tokens                  ≈ 20 min
```

**100× mais barato.** O detalhe é que consome, não a busca. Então o desenho final é:

1. `/query` devolve só `asinList` — todos os filtros aqui, porque **filtro é grátis**
2. o dono sobe a lista na UI e exporta o CSV
3. `docs/sourcing/importar-keepa-csv.mjs` preenche `src_candidates`

O importador existe e funciona (595 produtos importados em 14/09). O `srcDiscover.ts` da Fase 1
deve seguir esse fluxo, não o de detalhar pela API.

### Product Finder: o que só se aprende testando

| Ponto | Valor medido |
|---|---|
| `perPage` | mínimo 50, **aceita 10.000**; cobra pelo que VOLTA, não pelo que se pede |
| Teto por busca | **10.000 produtos**. Acima disso devolve subconjunto sem avisar — conferir `totalResults` |
| Custo | 10 tokens + 1 por 100 ASINs devolvidos |
| **Subárvore** | **o Finder DESCE sozinho** — passar a subcategoria de 1º nível basta, não precisa expandir folhas |
| `categories_include` | tem limite de tamanho do array; 73 ids deu `array too large`, 10 passa |
| `/category` em lote | máximo **10 ids** por chamada |
| `productType` | string (`["0"]`), não número |
| Excluir marca | prefixo **`✜`** (U+273C) em `brand` |
| Amazon na buy box | **`buyBoxStatsAmazon30_lte: 10`** — o `% Amazon` NÃO pega a Amazon Global |
| Nº de ofertas | `current_COUNT_NEW_gte` (índice 11 do CSV de stats) |
| Erro de parâmetro | **não consome token** — testar nome de campo é de graça |
| Saldo negativo | **depende do endpoint** — ver abaixo |

⚠️ **Conferir o saldo antes de CADA chamada, não antes do lote.**

Foi o erro de 15/09: a função que buscava categorias checava o saldo uma vez, no início, e depois
fazia várias chamadas em sequência. A primeira consumiu o último token e a segunda saiu com 0 —
devolvendo lista **vazia, sem `error`**, o que na primeira vez foi atribuído a id errado.
Chamada com saldo zero não avisa que falhou; ela só não traz nada.

Sobre disparar sem o custo cheio: o **`/query` executa e fica negativo** (puxou 4.999 ASINs com 12
tokens no bucket, saindo a −48), então esperar o custo total antes de chamar só atrasa a entrega —
a recarga corre igual. Mas "positivo" é requisito: **> 0 antes de cada chamada**, e dormir depois.
  Exigir saldo ≥ 2 antes de chamar.

### O filtro que separa fornecedor nacional de importador: o prefixo do EAN

O `✜generic` não pega marca inventada de importador (AKKYCVS, AIXPI, WOOKINGSTEN), e o
`buyBoxStatsAmazon30` não pega a **Amazon Global** — que apareceu em 260 dos 1.223 do primeiro lote.

O sinal que funciona é o **prefixo GS1 do EAN**: 789/790 = fabricante registrado no Brasil. Medido:

```
Amazon Global (260 produtos)  →  227 EUA/Canadá, 22 China, ~0 Brasil
EAN brasileiro (595)          →  vendidos por ABC DA CONSTRUÇÃO, LUBA ENXOVAIS,
                                 Trevisco, LE MEDICAL INSTRUMENTS — distribuidores nacionais
```

O EAN fala do **produto** (quem registrou o código); o vendedor da buy box fala de **quem está
ganhando hoje**, que muda toda semana. Por isso o EAN é o corte certo.
Implementado em `docs/sourcing/filtrar-importados.mjs` (roda em simulação; grava com `--aplicar`).

### ⚠️ O gargalo real não era cobertura: é a taxa de tokens

A conta está em **1 token/minuto** (`refillRate=1`), com bucket de 60 e expiração em 60 min. Ou
seja: **60 tokens disponíveis por vez, 1.440 por dia** se consumidos continuamente.

Traduzindo para o T3, com os custos do §4.1:

| Varredura | Custo | Tempo a 1 token/min |
|---|---|---|
| 200 produtos/dia | ~210 tokens | 3,5 h |
| 500 produtos/dia | ~510 tokens | 8,5 h |
| 1.000 produtos/dia | ~1.020 tokens | **17 h** — não cabe com folga |

**Consequências de desenho, não opcionais:**

- O `srcDiscover.ts` **não pode varrer em rajada**. Tem de ser um consumidor contínuo e paciente,
  guiado por `tokensLeft`/`refillIn` da própria resposta — mais perto do `getOrders` (1 req/min) do
  que dos outros jobs. O token bucket do T2 deixa de ser boa prática e vira requisito.
- Com o plano atual, **200–300 produtos novos por dia** é o alvo realista. Ainda são ~6.000/mês,
  o que é bastante para um funil que depois passa por aprovação humana.
- Se quiser varrer mais, é questão de subir o plano do Keepa — decisão de custo, não de arquitetura.
  O código não muda; o job simplesmente anda mais rápido.

### T0 · Teste de cobertura do Keepa (procedimento, para repetir)

Script avulso, não job. Com a chave, rodar um Product Finder em saúde/ortopedia no `domain 12` e
conferir contra o que você **sabe**: seus ASINs aparecem? seus concorrentes conhecidos aparecem?
o histórico tem profundidade?

**Decide o desenho da fase:**
- cobertura boa → T3 faz Amazon + ML;
- cobertura ruim → T3 entrega **só ML** (JoomPulse já se provou no §2) e a Amazon entra depois por
  outro caminho (ex.: catálogo próprio da SP-API + `getCompetitiveSummary`).

Não é burocracia: é o que evita construir um job para uma fonte que não enxerga o seu nicho.

### T1 · Migration `0032_sourcing.sql`

Tabelas `src_brands` e `src_candidates` do §8, com `tenant_id`, RLS por tenant, chave natural
`(tenant_id, source, external_id)` e índices por `(tenant_id, status)` e `(tenant_id, brand_id)`.
O `raw jsonb` entra **já** na política de retenção da 0027 — não repetir o erro de hoje, em que a
retenção veio depois de estourar o plano.

### T2 · `lib/keepa.ts` — cliente com token bucket

Espelha `spapi/client.ts`: fila por operação, respeita `tokensLeft`/`refillIn` da resposta, backoff
com retry. Duas regras do §4.1 viram código, não comentário:
- **`offers` nunca na varredura** — só para candidato já aprovado;
- **ASIN que está em `sku_map` não é consultado** — a SP-API já tem, e com dado real.

### T3 · `jobs/srcDiscover.ts` — a varredura

`runJob("src_discover", …)` para herdar log, cursor e alerta de falha. Por marketplace:

- **Amazon (Keepa):** Product Finder por categoria + filtros → lista de ASINs → detalhe em lote.
- **ML (JoomPulse):** consulta aos cubos do §2 — `MlbCategoriesMonthly` para achar a categoria com
  `opportunityLevel = high`, depois `MercadoProductsWeekly` para os produtos e a marca.
  **Via MCP connector se o servidor for remoto; senão, ler do cache materializado** (§4).

Depois, em ambos: descartar o que já está em `sku_map` / `ml_items`, gravar em `src_candidates` com
`upsert` por chave natural, e marcar `estimates_disclosed`.

**Filtros iniciais** (ajustar com a primeira lista na mão): categorias de saúde/ortopedia/mobilidade,
ticket R$ 80–600, `numSellers` baixo para o GMV da categoria, crescimento MoM positivo.
Guardar os filtros em `settings`, não no código — você vai querer mexer sem deploy.

### T4 · Normalização de marca

O problema já apareceu na validação: `DELLAMED`, `DELLAMEDCOMPACTA` e `DELLAMEDD800PARAPORTATIL`
são a mesma marca, e `MercadoProductsWeekly` ainda **trunca marca em 25 caracteres** (os cubos
`Sorted*` não). Sem isto, a Fase 2 aborda o mesmo fornecedor três vezes — exatamente o que queima
número.

Pipeline: normalizar (maiúscula, sem acento, tirar modelo/medida) → agrupar candidatos por prefixo →
**Haiku decide** o agrupamento duvidoso → grava em `src_brands.names_seen[]`.
É o mesmo padrão da 0030 (`product_aliases`): tabela de equivalência + sugestão automática + a
decisão final visível.

### T5 · Migration `0033_sourcing_views.sql` — o score em SQL

`v_src_opportunity`, com `opportunity_score` ponderando:

| Sinal | Peso | Por quê |
|---|---|---|
| Proximidade do catálogo atual | alto | Cadeira de rodas > eletrônico: você conhece canal, logística e cliente |
| Margem estimada com as taxas reais (`v_sku_fee_profile`) | alto | O ativo que ninguém copia |
| GMV ÷ nº de vendedores | médio | Espaço por concorrente |
| Crescimento MoM da categoria | médio | Entrar subindo |
| Concentração (`monopolisation`) | negativo | Categoria dominada por um é armadilha |
| Ticket alto demais | negativo | Capital de giro por unidade |

Em SQL, como manda o CLAUDE.md. O TS só exibe.

### T6 · Tela `/oportunidades`

Server Component com o `PeriodPicker` que já existe. Lista ordenada por score, filtro por
marketplace/categoria/marca, e três ações: **descartar** (com motivo, que vira sinal de treino),
**marcar "já vendo"** e **promover para Fase 2**. Badge de "estimativa" em toda coluna do JoomPulse
ou Keepa.

### T7 · Cron e teto de custo

Diário, fora do horário dos syncs pesados (a janela livre é `:25`–`:44`, §CONTEXT). Teto diário de
tokens Keepa e de gasto de LLM em `settings`; ao estourar, o job para e avisa — em vez de descobrir
pela fatura.

**Pronto quando:** a lista da manhã tem produtos que você olha e pensa "esse eu não conhecia", a
marca está certa em ≥90% dos casos, e nada que você já vende aparece como novidade.

---

## 9.2 Onde a Fase 1 parou em 14/09/2026

**Feito à mão, fora do worker** — o job ainda não existe, mas o caminho inteiro foi percorrido e
os scripts estão em `docs/sourcing/`.

| Etapa | Resultado |
|---|---|
| Categorias escolhidas | 5 de Saúde (Médicos Domésticos, Máscaras, Acessibilidade, Mobilidade, Cuidados c/ Bebês) + 5 de Casa (Banho, Cama Mesa Banho, Organização, Cozinha, Decoração) |
| Busca (10 chamadas) | **1.223 ASINs**, ~120 tokens, nenhuma categoria estourou o teto |
| Filtro de EAN brasileiro | **595 ativos**, 628 marcados `descartado` |
| CSV da UI importado | 595 produtos, **135 marcas**, comissão 98%, FBA 98%, EAN 100% |
| Contatos de fornecedor | **6 de 135** (`docs/sourcing/fornecedores.csv`) |

Rendimento por categoria, para calibrar a próxima escolha: Decoração 512, Cama Mesa Banho 281,
Banho 225, Máscaras e Artigos Médicos 122, Organização 77, Médicos Domésticos 14, Mobilidade 7,
Acessibilidade 2, Cozinha 1, Cuidados c/ Bebês 1.

### Filtros do `/query` — a especificação vigente (revisada em 15/09/2026)

Decisão do dono em 15/09, depois de ver o primeiro lote inteiro:

```
price                R$ 50 a 1.500        (era 50–800)
rating               >= 4,0
avaliações           SEM LIMITE           (era <= 300 — REMOVIDO)
nº de ofertas        SEM LIMITE           (era >= 4 — REMOVIDO)
Amazon na buy box    buyBoxStatsAmazon30_lte: 10
marca                exclui ✜generic, ✜generico, ✜genérico
productType          ["0"]
```

**Por que o filtro de ofertas caiu.** Ele tinha uma razão boa, que eu não tinha entendido: produto
com oferta única costuma ser **marca própria com Brand Registry**, em que não dá para anunciar de
jeito nenhum. Não era sobre concorrência, era sobre **o listing aceitar terceiro**.

O que derrubou o filtro foi a medição do catálogo da Copespuma (72 produtos, export de marca sem
filtro, 15/09): a base tinha achado **6**, e o filtro de ofertas respondia por **58 dos 66
perdidos** — 34 sem buy box e 24 com 1 a 3 ofertas. Todo o resto somado dava 8. A distribuição:

```
33 produtos com 0 ofertas     14 com 1     7 com 2     5 com 3  │  5 com 4     8 com 5+
                        ← o corte de 4 ficava aqui ────────────┘
```

Decisão do dono: **tirar, e separar depois.** `offer_count` vem no CSV da UI, então a pergunta
"dá para revender?" se responde na análise, com o dado na mão, em vez de no filtro, às cegas. É a
mesma lógica que valeu para o teto de avaliações: filtro do `/query` é de graça, mas o que ele
corta não volta.

⚠️ **Consequência a vigiar: volume e token.** O `/query` cobra 10 + 1 por 100 ASINs **devolvidos**,
e o teto é 10.000 por busca (acima disso devolve subconjunto **sem avisar** — conferir
`totalResults`). Sem o filtro de ofertas, uma categoria grande como Decoração (512 ASINs *com* o
filtro) pode devolver milhares, e uma busca de 10.000 custa ~110 tokens — quase 2 h a 1 token/min.
**Procedimento:** antes de puxar tudo, sondar com `perPage: 50` e ler `totalResults` (~11 tokens).
Se estourar, fatiar por faixa de preço, não por subcategoria.

**Por que o teto de avaliações caiu.** Ele nunca teve justificativa registrada — aparece só na
medição do funil acima. E os dados do primeiro lote mostram que ele cortava o oposto do que
interessa: dos 5 candidatos com 200+ un/mês confirmadas pela Amazon, **4 têm mais de 300
avaliações** (Fibrasca com 4.839 e 3.472, Lorenzetti 615, Zagonel 529). Como `monthly_sold` só vem
em 46% dos casos, avaliação alta é muitas vezes a **única** evidência de que o produto gira —
filtrá-la removia a prova junto com o concorrente.

O medo por trás do filtro (não entrar onde já há incumbente forte) continua legítimo, mas se
resolve na **análise**, olhando `offer_count` e `amazon_sells`, não na busca. Filtro do `/query` é
de graça, mas o que ele corta não volta.

**O teto de preço subiu para R$ 1.500** — o lote anterior parou em R$ 989,90, e produto de ticket
alto no nicho de saúde (cadeira de banho, andador, monitor) ficava de fora.

⚠️ Os filtros acima **não foram aplicados de forma uniforme** nas 10 chamadas de 14/09: 128 dos 595
ativos têm mais de 300 avaliações e 11 passam de R$ 800. Ou seja, a comparação de rendimento entre
categorias daquele lote não é confiável — as chamadas não usaram o mesmo conjunto.

### Três problemas abertos, com diagnóstico

**1. As categorias de Casa dominaram e são o nicho errado.** 65% do resultado veio de Decoração e
Cama/Mesa/Banho — jogos de cama, toalhas, torneiras, meias. O nicho do dono (saúde, mobilidade)
rendeu quase nada porque os filtros são restritivos demais para categorias pequenas: Mobilidade tem
2.629 produtos e devolveu 7. **Suspeita principal: `current_COUNT_NEW_gte: 4`** — categoria de nicho
costuma ter vendedor único. Um teste de 11 tokens removendo só esse filtro responde.

**2. Sinal de demanda fraco.** `monthly_sold` vem em 46% (sobe de 9% ao usar também a coluna
`Monthly Sold (Last Known)` do CSV). Para o resto, usa-se a variação da contagem de avaliações.

**3. O proxy de avaliações quebra quando a série tem degrau — e não avisa.** A UI exporta a contagem
atual e as médias de 30/90/180/365 dias; como a contagem só cresce, a média de um período equivale
ao valor no ponto médio, e daí sai avaliações/mês. **Mas** um ASIN real do lote (`B0BW21RHSD`,
cortina ADMIRARE) tinha atual 2.043, média30 **1.177** e média90 **1.685** — média de 30 dias MENOR
que a de 90, impossível numa série crescente. A Amazon reagrupou variações e o Keepa registrou um
degrau. A conta deu 1.732 avaliações/mês, e o produto foi parar no topo do ranking.
**Correção a fazer:** validar que `avg30 ≥ avg90 ≥ avg180 ≥ avg365` antes de calcular; se não for
monotônico, devolver **nulo** em vez de um número. E desconfiar quando as janelas divergirem muito
(1.732 contra 239 não é aceleração, é erro). Comparar com a cortina bem-comportada do mesmo lote:
416 · 413 · 408 · 400 · 381 → 5 a 6/mês, consistente nas três janelas.

### Sobre converter avaliações em unidades vendidas

Tentei `avaliações/mês × 20` (a regra de mercado de que ~1 em 20 compradores avalia) e o resultado
foi implausível: uma cortina de R$ 144 apareceu com 4.780 unidades/mês. **Não usar constante
chutada.** O caminho certo está à mão: 272 produtos do lote têm `monthly_sold` da Amazon **e**
avaliações — dá para medir a razão real por faixa de preço. Melhor ainda, o dono tem vendas reais
por SKU em `mv_order_item_margin` e esses SKUs estão na Amazon com contagem de avaliações: cruzar os
dois dá a taxa do **nicho dele**, não uma média de mercado.

### Prospecção de fornecedor: o padrão de busca que funciona

Testado à mão em 6 marcas. **Buscar "seja um revendedor" / "quero revender" / "televendas", não
"contato"** — a diferença é entre o canal comercial e o SAC do consumidor:

- **Deca** → `0800 0120 133` + `atendimento.clientes@deca.com.br`, canal exclusivo Revendas, pedido
  mínimo R$ 1.000
- **Bia Enxovais** → WhatsApp `(16) 3341-9090`, televendas `(16) 3341-9093` — o site inteiro é
  "Seja um Revendedor". Perfil ideal
- **Hidrolight** → `0800 024 7700`, página `/quero-revender` — **o dono já compra desta marca**
- **Dellamed** → WhatsApp de vendas `(54) 9991-8421` — **idem**

Hidrolight e Dellamed aparecerem serve de aferição: o método encontra os fornecedores certos.

**Consulta de CNPJ pela BrasilAPI** (`brasilapi.com.br/api/cnpj/v1/<cnpj>`) devolve razão social,
telefone, endereço, CNAE e situação cadastral, de graça. Útil para **qualificar** (a empresa existe?
é fabricante ou varejista? está ativa?), **mas o telefone de lá é o do cadastro fiscal** — costuma
ser administrativo ou do contador, não o comercial. Usar como complemento, nunca como o contato.

**Por que isto tem de virar job (`srcSupplier.ts`):** são 135 marcas e cada uma custa 1–3 buscas.
Feito por um agente no chat, consome a sessão inteira sem terminar. Com o server tool `web_search`
da Messages API, roda no worker de madrugada — sem chave de Google, sem scraper. Estimativa com
Opus 5: ~6k tokens de entrada por marca (o resultado da busca entra no contexto) → **US$ 4 a 6** por
135 marcas, mais o custo próprio da busca web (confirmar na tabela de preços antes de ligar).
Usar Opus e não um modelo menor: a parte difícil não é ler a página, é **julgar** se aquele telefone
é o canal de revenda ou o SAC — e errar isso significa abordar o número errado.

**Estado em 14/09 (sessão 7):** o destino (`src_suppliers`) e o procedimento já existem, o job não.
- `supabase/migrations/0034_fornecedores.sql` — `src_suppliers`, e a fila (hoje `v_src_marcas_a_prospectar`, 0042 — a
  fila) e `v_src_fornecedores` (`marca | telefone | email | url_revenda | precisa_formulario`).
  As três lições desta seção viraram CHECK: 0800 nunca entra em `whatsapp`, todo `whatsapp` exige
  `whatsapp_evidencia`, e fixo é aceito (a Bia Enxovais atende WhatsApp em fixo).
- `.claude/skills/prospectar-fornecedores/` — o procedimento completo, em lotes de 20 retomáveis.
  **É a especificação executável do `srcSupplier.ts`**: quando o job for escrito, ele segue aquilo,
  não um caminho paralelo.
- `docs/sourcing/fornecedores.mjs` — `fila` | `upsert` | `listar`, validando antes de escrever.

## 10. Problemas e soluções

| # | Problema | Probabilidade | Solução |
|---|---|---|---|
| 1 | **Marca suja.** Já vi na validação: `DELLAMEDD800PARAPORTATIL`, `DELLAMEDCOMPACTA` e `DELLAMED` como marcas distintas; e `MercadoProductsWeekly` **trunca marca em 25 chars** (os cubos `Sorted*` não) | Certa | Normalizar em `src_brands` (upper, sem acento, sem modelo/medida) e um passo de LLM para agrupar. Mesmo problema que a 0030 resolveu com `product_aliases` — a solução é a mesma: tabela de equivalência + candidatos sugeridos |
| 2 | **Estimativa tratada como fato.** JoomPulse e Keepa estimam vendas | Certa | Coluna `source` visível, nunca "vendas" sem "estimadas", e a decisão final sempre com o catálogo real na mão |
| 3 | **Número de WhatsApp banido** | Média, e é o pior caso | 10–20/dia, aprovação humana, opt-out perpétuo, e-mail primeiro. Ver §6.2 |
| 4 | **IA cria obrigação comercial** | Média | Limite duro da §6.3 + classificador que escala por default |
| 5 | **Fornecedor manda PDF horrível** (foto de tabela, 80 páginas) | Alta | `document` nativo lê PDF escaneado razoavelmente; se `confidence` baixa, cai para revisão humana na tela. Nunca invente preço |
| 6 | **Catálogo em Excel com células mescladas** | Alta | `code_execution` com pandas, e schema estrito na saída. Falha → revisão humana |
| 7 | **MCP do JoomPulse não acessível do worker** | Aberta | §4, caminho (2): materializar no Supabase |
| 8 | **Custo de LLM sobe sem controle** | Média | Haiku para extração, Batches para o não urgente, prompt caching, e um teto diário em `settings` que para o job. Meça `usage` por job em `sync_runs` |
| 9 | **Banco estourar de novo** | Média | Já aconteceu hoje (0,513 GB). `raw jsonb` em `src_*` entra na política de retenção da 0027 **desde o início**, não depois |
| 10 | **LGPD** | Baixa se feito certo | Contato de PJ obtido de fonte pública, finalidade comercial B2B declarada, identificação na primeira mensagem, opt-out honrado, registro da origem (`source_url`) |
| 11 | **Produto achado que você já vende** | Certa | Cruzar com `sku_map`/`ml_items` e marcar "você já vende" — isso é *bom*: fornecedor melhor para item conhecido é o ganho mais fácil |
| 12 | **Achar oportunidade que não sabe operar** | Média | `opportunity_score` pondera proximidade do catálogo atual. Cadeira de rodas vale mais que eletrônico, porque você conhece o canal, a logística e o cliente |
| 13 | **Keepa raso no Brasil** — menos ASINs, histórico curto, sem Best Sellers (`domain 12`) | Média-alta | Testar antes de construir (§4.1). Se falhar, Fase A com JoomPulse só, e Amazon por outro caminho. É gate de fase, não ajuste |
| 14 | **Queimar token do Keepa no que a SP-API já dá** | Alta se ninguém avisar | `srcDiscover.ts` filtra contra `sku_map` antes de pedir detalhe; `offers` só para candidato aprovado, nunca na varredura (§4.1) |

## 11. O que preciso decidir com você

1. **Categorias e filtros.** Você disse que ainda não sabe quais. Sugestão para começar: partir do
   que você já vende (Saúde `MLB264586`, ortopedia, mobilidade), `opportunityLevel = high`, ticket
   R$ 80–600 (acima disso o capital de giro por unidade dói), `numSellers` baixo para o GMV, e
   crescimento MoM positivo. Ajustamos vendo a primeira lista.
2. **Keepa**: qual plano e tokens/minuto — e, antes de tudo, **o teste de cobertura do §4.1**:
   o Keepa enxerga bem o nicho de saúde/ortopedia no `amazon.com.br`? Se não, a descoberta na
   Amazon muda de caminho e a Fase A começa só com o ML.
3. **JoomPulse MCP**: é remoto com URL? Decide a §4.
4. **Volume de abordagem** que você aceita por dia, sabendo o risco do número.
5. **Até onde a IA fala sozinha.** Minha recomendação é a §6.3, que é conservadora de propósito.
6. **Railway**: plano atual, para dimensionar webhook 24/7 + storage de PDF.

## 12.1 Checklist de pré-requisitos — o que é preciso para implementar

Separado por fase. **Só a coluna "bloqueia" impede começar**; o resto pode ser providenciado
enquanto o código anda.

### Fase 1 — buscador

| # | O que | Onde | Bloqueia |
|---|---|---|---|
| 1 | ~~Chave da API do Keepa~~ ✅ **feito** — está no `.env` local. **Falta copiar para o Railway** | `KEEPA_API_KEY` no Railway | T3, quando o job subir. Conta em **1 token/min** — ver o gargalo no §9.1 |
| 2 | **Como o worker fala com o JoomPulse.** Se o MCP for remoto: URL do servidor + credencial. Se não for: confirmar e seguir com cache materializado | `JOOMPULSE_MCP_URL` / `JOOMPULSE_MCP_TOKEN`, ou nada | **T3, metade ML.** Ver §4 |
| 3 | **`ANTHROPIC_API_KEY`** no Railway | Railway | **T4** (normalização de marca). *Já era pendência do bot do Telegram — a mesma chave serve para os dois* |
| 4 | Categorias e filtros iniciais | `settings`, via tela | Não — os defaults do §11.1 servem para a primeira lista |

### Fase 2 — contato

| # | O que | Onde | Bloqueia |
|---|---|---|---|
| 5 | Nada novo de credencial | — | — |

O `web_search` roda **no servidor da Anthropic** e usa a mesma `ANTHROPIC_API_KEY` do item 3. Não
há chave de Google, nem scraper, nem proxy para contratar.

### Fase 3 — conversa e catálogo

| # | O que | Onde | Observação |
|---|---|---|---|
| 6 | **Token permanente** do WhatsApp (de System User, não o token temporário de 24 h do painel) | `WHATSAPP_TOKEN` | O token de teste expira e derruba tudo em produção |
| 7 | **Phone Number ID** e **WABA ID** | `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_WABA_ID` | Ficam no painel do WhatsApp Manager |
| 8 | **App Secret** do app Meta | `META_APP_SECRET` | Para validar `X-Hub-Signature-256`. Sem isto o webhook é público e injetável (§7) |
| 9 | **Verify token** do webhook (você inventa uma string) | `WHATSAPP_VERIFY_TOKEN` | Usado só no handshake do `GET` |
| 10 | **Nome, idioma e variáveis do template** aprovado | `settings` | Você disse que já tem aprovado — preciso do nome exato e da ordem das variáveis |
| 11 | **Tier do número** (limite de conversas iniciadas/24 h) | consulta no painel | Dimensiona o funil. Ver §6.1 |
| 12 | **Provedor de e-mail** para envio | `RESEND_API_KEY` ou SMTP | Ver nota abaixo |
| 13 | **Bucket no Supabase Storage** para catálogos | Supabase | A URL de mídia do Meta **expira** — baixar no webhook ou perder o PDF |
| 14 | Domínio/remetente verificado (SPF, DKIM) | provedor de e-mail | Sem isso a abordagem cai em spam e o esforço é perdido |

> **Sobre "Gmail":** enviar prospecção pela sua conta pessoal do Gmail tem limite baixo (ordem de
> centenas/dia, e bem menos para destinatários frios), não dá rastreio de entrega, e queima a
> reputação do seu domínio se marcarem spam. Para **receber** resposta serve; para **enviar** em
> fluxo, use um provedor transacional com domínio verificado. Isso é o equivalente, no e-mail, do
> cuidado com a nota do número no WhatsApp.

### O que não precisa contratar

Vale dizer, porque economiza: **não** precisa de serviço de OCR (o input `document` lê PDF nativo),
**não** precisa de parser de Excel (`code_execution`), **não** precisa de API de busca do Google
(`web_search` é server tool), **não** precisa de servidor novo (o worker do Railway já é container
persistente com HTTP público e cron) e **não** precisa de banco novo.

### Decisões suas que travam desenho, não código

São as do §11, com o grau de urgência:

| Decisão | Quando trava |
|---|---|
| ~~Teste de cobertura do Keepa (T0)~~ | ✅ **resolvido em 13/09: aprovado.** Amazon entra na Fase 1 |
| **Subir o plano do Keepa?** 1 token/min limita a ~250 produtos/dia | Antes de dimensionar o T3 — é decisão de custo, o código é o mesmo |
| MCP remoto ou cache materializado | **Antes do T3** |
| Volume diário de abordagem | Só na Fase 3 |
| Até onde a IA fala sozinha (minha recomendação: §6.3) | Só na Fase 3 |
| Categorias e filtros | Ajustável a qualquer momento |

## 12. O que eu não faria

- **Não** disparar em massa sem aprovação humana no início. É o erro que custa o número.
- **Não** deixar a IA fechar compra ou confirmar preço. Nunca.
- **Não** construir a tela de Conversas depois do envio. Sem ela você está mandando mensagem no
  escuro — a Cloud API não tem inbox.
- **Não** calcular margem em TypeScript. A régua é o ativo; ela vive em SQL.
- **Não** confiar em scraping de UI para dado que decide compra.
- **Não** começar pela fase D porque é a mais divertida. A C é a que paga.
