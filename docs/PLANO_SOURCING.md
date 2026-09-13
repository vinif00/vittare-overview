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

Cada fase entrega algo utilizável sozinha. Não construa a 4 antes da 1 dar dinheiro.

| Fase | Entrega | Por que primeiro |
|---|---|---|
| **A** | Estágios 1–2 + tela Oportunidades | Valor imediato, risco zero. Você já garimpa melhor. |
| **B** | Estágio 3–4: marca → fornecedor + contato, **sem enviar nada** | Valida a qualidade do contato antes de qualquer disparo. |
| **C** | Estágio 6–7 **manual**: você cola o PDF, o sistema lê e calcula | Testa a parte que decide dinheiro sem envolver o Meta. |
| **D** | Estágio 5 e a tela de Conversas: e-mail primeiro, depois WhatsApp | Só agora o risco de número entra. |
| **E** | Agente respondendo dentro da janela, com escalonamento | Só depois de ver 20 conversas reais na tela. |

A ordem inverte a intuição de propósito: o pedido natural é "faz o bot falar com fornecedor", mas
**a fase C é a que gera lucro** e não depende de aprovação de template, nota de número nem LGPD. Se
o projeto parar em C, você ganhou um analisador de catálogo que calcula margem com as suas taxas
reais — o que já é muito.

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

## 12. O que eu não faria

- **Não** disparar em massa sem aprovação humana no início. É o erro que custa o número.
- **Não** deixar a IA fechar compra ou confirmar preço. Nunca.
- **Não** construir a tela de Conversas depois do envio. Sem ela você está mandando mensagem no
  escuro — a Cloud API não tem inbox.
- **Não** calcular margem em TypeScript. A régua é o ativo; ela vive em SQL.
- **Não** confiar em scraping de UI para dado que decide compra.
- **Não** começar pela fase D porque é a mais divertida. A C é a que paga.
