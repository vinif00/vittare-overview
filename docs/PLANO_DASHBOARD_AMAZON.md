# Plano: Dashboard do Seller Amazon (SP-API + Supabase)

> Uso: coloque este arquivo na raiz do repositório e peça ao Claude Code para executar fase por fase. Cada fase termina com um resultado visível e testável.

---

## 1. Visão geral

**Objetivo:** um site privado, sempre online, que mostra vendas diárias, margem real por dia/produto, conversão e visitas por anúncio, gastos com Ads e estoque — tudo cruzado com o custo unitário de aquisição que já está no seu Supabase.

**Decisão de arquitetura mais importante:** o site **nunca** chama a Amazon quando você abre a página. Um *worker* roda em horário fixo, puxa os dados da SP-API, grava no Supabase, e o site só lê do banco. Motivos:

- A SP-API tem rate limits baixos (ex.: `getOrders` ≈ 1 chamada a cada 60s por conta).
- Os relatórios (tráfego, conversão) são **assíncronos**: você pede, espera 1–10 min, baixa um arquivo.
- Dados de tráfego chegam com 1–2 dias de atraso na própria Amazon.

Resultado: site instantâneo, dados "cacheados" no banco, atualizados a cada X horas + botão "Atualizar agora" (com trava anti-abuso).

---

## 2. Stack recomendada

| Camada | Escolha | Por quê |
|---|---|---|
| Frontend + API | **Next.js 15 (App Router) + TypeScript** | Padrão de mercado, Claude Code é muito bom nele, deploy trivial na Vercel |
| UI | **Tailwind + shadcn/ui + Recharts** | Gráficos e tabelas prontos, visual profissional sem esforço |
| Banco | **Supabase (Postgres)** — o que você já tem | Auth, RLS, Vault, views SQL, tudo no mesmo lugar |
| Auth | **Supabase Auth** (e-mail+senha, MFA TOTP) | Login pronto, e já nasce multi-usuário para o futuro |
| Worker de sync | **Node + TypeScript** em container (Railway ou Fly.io) | Processo sempre ligado com `node-cron`; suporta polling de relatórios por vários minutos |
| Hospedagem site | **Vercel** | Grátis para 1 usuário, HTTPS, 100% uptime |
| Segredos | Variáveis de ambiente (hoje) → Supabase Vault (quando for multi-tenant) | |
| Validação | **Zod** | Valida respostas da Amazon antes de gravar |

**Custo mensal estimado:** Vercel Hobby (US$0) + Supabase Free/Pro (US$0–25) + Railway worker (~US$5) ≈ **US$5–30/mês**.

*Alternativa mais simples (1 serviço só):* hospedar o Next.js inteiro no Railway e rodar o cron dentro dele. Perde o CDN da Vercel, mas é um deploy só.

---

## 3. APIs da Amazon que serão usadas

Marketplace Brasil: `A2Q3Y263D00KWC` · Endpoint NA: `https://sellingpartnerapi-na.amazon.com` · Auth: **LWA** (client_id, client_secret, refresh_token). Desde 2023 não precisa mais de assinatura AWS SigV4 — só o token LWA no header `x-amz-access-token`.

| Dado | API / Relatório | Frequência | Observações |
|---|---|---|---|
| Pedidos e itens | **Orders API** `getOrders` + `getOrderItems` | a cada 2h (incremental por `LastUpdatedAfter`) | Pedidos `Pending` ainda não têm preço; refazer quando mudar de status |
| Pedidos em massa (backfill) | Report `GET_FLAT_FILE_ALL_ORDERS_DATA_BY_LAST_UPDATE_GENERAL` | só no primeiro sync (últimos 90–365 dias) | Muito mais rápido que paginar Orders API |
| **Taxas reais** (comissão, FBA, reembolsos, promoções, custo de Ads) | **Finances API** `listFinancialEvents` / `listTransactions` | a cada 2h | Fonte da verdade da margem. Eventos aparecem depois do envio, não na venda |
| Taxa estimada (pedidos ainda não liquidados) | **Product Fees API** `getMyFeesEstimateForSKU` | 1x/dia por SKU ativo | Usada como *placeholder* até chegar o evento financeiro real |
| **Sessões, visualizações, conversão** por ASIN | Report `GET_SALES_AND_TRAFFIC_REPORT` (granularity `DAY`, level `ASIN`) | 1x/dia (pedir D-2 até D-1) | Assíncrono: `createReport` → poll `getReport` → `getReportDocument` → download gzip |
| Estoque FBA | Report `GET_FBA_MYI_UNSUPPRESSED_INVENTORY_DATA` ou **FBA Inventory API** | a cada 6h | Para alerta de ruptura e "dias de estoque" |
| Mapa SKU ↔ ASIN ↔ EAN | Report `GET_MERCHANT_LISTINGS_ALL_DATA` + **Catalog Items API** (identifiers) | 1x/dia | Necessário para cruzar com seu banco (que usa EAN) |
| **Publicidade** (gasto, cliques, ACOS por campanha/ASIN) | **Amazon Ads API** (reports v3) | 1x/dia | ⚠️ É **outra API, outra aprovação** (advertising.amazon.com → "Get access to the API"). Enquanto não vem: o gasto total de Ads já aparece na Finances API como "Cost of Advertising" |

**Boas práticas obrigatórias no worker:**
- Respeitar rate limit com *token bucket* por operação (a Amazon manda `x-amzn-RateLimit-Limit` no header).
- Retry com backoff exponencial em 429 e 5xx.
- Tudo *idempotente*: gravar com `upsert` por chave natural (`amazon_order_id`, `order_item_id`, `financial_event_id`...).
- Gravar o **JSON bruto** de cada resposta numa tabela `raw_payloads` (permite recalcular sem chamar a Amazon de novo).

---

## 4. Modelo de dados (Supabase)

Desde o dia 1 **toda tabela tem `tenant_id uuid`** + RLS. Hoje só existe um tenant (você); amanhã cada cliente é um tenant. Isso custa nada agora e evita reescrever tudo depois.

### Tabelas que você já tem (ajustar)
- `products` — garantir colunas: `id, tenant_id, ean, name, active`
- `purchases` / `purchase_items` — `product_id, quantity, unit_cost, purchased_at`

### Tabelas novas
```
sku_map              tenant_id, seller_sku, asin, ean, product_id (FK), fulfillment_channel
amazon_orders        tenant_id, amazon_order_id (PK natural), purchase_date, last_updated,
                     status, fulfillment_channel, buyer_state, total_amount, currency, raw jsonb
amazon_order_items   tenant_id, order_item_id (PK), amazon_order_id, seller_sku, asin,
                     quantity, item_price, item_tax, shipping_price, promotion_discount, raw jsonb
financial_events     tenant_id, event_id (PK), event_type (Shipment/Refund/ServiceFee/...),
                     amazon_order_id, order_item_id, posted_date, fee_type, amount, currency, raw jsonb
fee_estimates        tenant_id, seller_sku, estimated_at, referral_fee, fba_fee, total_fee
traffic_daily        tenant_id, date, asin, sessions, page_views, unit_session_pct,
                     ordered_units, ordered_revenue, buy_box_pct     -- PK (tenant, date, asin)
ads_daily            tenant_id, date, campaign_id, campaign_name, asin, impressions,
                     clicks, spend, sales_7d, orders_7d              -- PK (tenant, date, campaign, asin)
inventory_snapshots  tenant_id, snapshot_at, seller_sku, asin, fulfillable_qty, inbound_qty, reserved_qty
sync_runs            tenant_id, job, started_at, finished_at, status, rows_written, error
settings             tenant_id, cost_method ('avg'|'fifo'), tax_pct, refresh_hours, ...
amazon_credentials   tenant_id, refresh_token (Vault), marketplace_id, seller_id
```

### Custo unitário — regra de negócio
Você compra em lotes com custos diferentes. Regra: **média das últimas N unidades compradas, onde N = estoque atual na Amazon** (disponível + reservado + a caminho). Percorre os lotes do mais recente para trás até somar N; o último lote entra parcialmente. Sem estoque conhecido → custo do último lote. `settings.cost_method` permite `avg` (média geral) e `last` (último lote). Implementado em `0004_cost_from_stock.sql`.

```sql
create view v_product_unit_cost as
select tenant_id, product_id,
       sum(quantity * unit_cost) / nullif(sum(quantity), 0) as avg_unit_cost
from purchase_items group by 1,2;
```

### View de margem por item de pedido
```
receita_liquida  = item_price + shipping_price − promotion_discount
taxas_amazon     = Σ financial_events (referral, FBA, outras) do order_item_id
                   → se ainda não houver evento: usar fee_estimates do SKU (flag `estimated = true`)
custo_aquisicao  = quantity × avg_unit_cost (via sku_map → product)
impostos         = receita_liquida × settings.tax_pct   (Simples/ICMS etc., configurável)
margem_bruta     = receita_liquida − taxas_amazon − custo_aquisicao − impostos
reembolsos       = eventos Refund do pedido (subtraem)
```

### View de P&L diário
```
v_daily_pnl(tenant_id, date):
  pedidos, unidades, receita_liquida, taxas_amazon, custo_aquisicao, impostos,
  reembolsos, margem_bruta, ads_spend (de ads_daily ou financial_events "Cost of Advertising"),
  margem_liquida = margem_bruta − ads_spend, margem_pct
```
Ads é alocado **por dia** (e por ASIN quando a Ads API existir), nunca por pedido.

### 4.1 Vendas diárias por item e cobertura de estoque

**View de unidades vendidas por produto por dia** (base de tudo abaixo):
```sql
create view v_daily_units as
select oi.tenant_id, oi.asin, oi.seller_sku,
       (o.purchase_date at time zone 'America/Sao_Paulo')::date as date,
       sum(oi.quantity) as units,
       sum(oi.item_price - oi.promotion_discount) as revenue
from amazon_order_items oi
join amazon_orders o using (tenant_id, amazon_order_id)
where o.status not in ('Canceled')
group by 1,2,3,4;
```
Isso alimenta a grade *produto × dia* da tela 6.

**Estoque por SKU** — duas fontes, mostradas lado a lado:
- **Na Amazon (FBA):** último `inventory_snapshots` → `fulfillable_qty`, `inbound_qty`, `reserved_qty`.
- **Em mãos / não enviado (opcional):** `Σ purchase_items.quantity − Σ enviado para FBA − Σ vendido FBM`. Só ativar se você mantiver estoque fora da Amazon; senão usar apenas o FBA.

**Cobertura (dias de estoque restantes):**
```
media_diaria_7d   = Σ units últimos 7 dias  / 7
media_diaria_30d  = Σ units últimos 30 dias / 30
media_usada       = média ponderada: 0.6 × 7d + 0.4 × 30d   (reage a tendência sem oscilar demais)
                    → se houve ruptura no período, contar só os dias com estoque > 0
estoque_total     = fulfillable_qty + inbound_qty
dias_restantes    = estoque_total / media_usada          (null se média = 0 → "sem giro")
data_ruptura      = hoje + dias_restantes
sugestao_compra   = max(0, media_usada × (lead_time_dias + dias_cobertura_alvo) − estoque_total)
```
`lead_time_dias` (tempo do pedido ao fornecedor até estar vendável na Amazon) e `dias_cobertura_alvo` (ex.: 45) ficam em `settings`, editáveis por produto.

```sql
create view v_stock_coverage as
with sales as (
  select tenant_id, asin,
         sum(units) filter (where date >= current_date - 7)  / 7.0  as avg7,
         sum(units) filter (where date >= current_date - 30) / 30.0 as avg30
  from v_daily_units group by 1,2),
inv as (
  select distinct on (tenant_id, asin) tenant_id, asin, fulfillable_qty, inbound_qty, reserved_qty
  from inventory_snapshots order by tenant_id, asin, snapshot_at desc)
select i.tenant_id, i.asin, i.fulfillable_qty, i.inbound_qty,
       coalesce(s.avg7,0) as avg7, coalesce(s.avg30,0) as avg30,
       0.6*coalesce(s.avg7,0) + 0.4*coalesce(s.avg30,0) as avg_used,
       case when 0.6*coalesce(s.avg7,0) + 0.4*coalesce(s.avg30,0) > 0
            then (i.fulfillable_qty + i.inbound_qty) / (0.6*coalesce(s.avg7,0) + 0.4*coalesce(s.avg30,0))
       end as days_left
from inv i left join sales s using (tenant_id, asin);
```

**Diário (opcional, Fase 5):** o worker, às 8h, gera um resumo do dia anterior — unidades e margem por item, itens com < 14 dias de estoque — e envia por e-mail ou Telegram. Mesmo conteúdo fica na home do site como "Resumo de ontem".

---

## 5. Telas do site

1. **Visão geral** — cards: receita, margem líquida, margem %, pedidos, ACOS, unidades (hoje / 7d / 30d, com comparação ao período anterior) + gráfico diário de receita × margem + tabela de P&L por dia.
2. **Produtos** — tabela por ASIN/SKU: unidades, receita, custo, taxas, margem %, sessões, conversão, estoque, dias de cobertura. Ordenável, com filtros de período.
3. **Detalhe do produto** — gráficos diários de vendas, sessões, conversão, Buy Box %, gasto de Ads; histórico de compras (lotes e custos).
4. **Publicidade** — gasto, cliques, ACOS/TACOS por campanha e por dia.
5. **Pedidos** — lista com status, itens, taxas reais vs. estimadas.
6. **Vendas diárias por item** — grade *produto × dia* (linhas = SKU/ASIN, colunas = últimos 14/30 dias, células = unidades vendidas), com heatmap de cor, total da linha e média diária. Clique na linha abre o detalhe do produto.
7. **Estoque e cobertura** — ver seção 4.1. Tabela por SKU: estoque disponível, inbound, reservado, média diária de vendas (7d / 30d), **dias de estoque restantes**, data prevista de ruptura, quanto comprar. Ordenada pelos que acabam primeiro, com semáforo (vermelho < 14 dias, amarelo < 30).
8. **Configurações** — credenciais Amazon, método de custo, % de imposto, frequência de sync, botão "Sincronizar agora", log de `sync_runs`.

Regras de UX: seletor de período global (hoje, 7d, 30d, custom), indicador "última atualização há X min", badge "estimado" quando a taxa ainda não é real.

---

## 6. Segurança

- **Supabase Auth** com e-mail+senha e **MFA (TOTP)** ligado. Cadastro público desligado — usuários criados manualmente no painel do Supabase (allowlist).
- **RLS em todas as tabelas**: `tenant_id = (select tenant_id from profiles where id = auth.uid())`. O front usa a *anon key* e só enxerga o próprio tenant.
- **Middleware do Next.js** redireciona qualquer rota não autenticada para `/login`.
- **Worker** usa a *service role key* (nunca exposta ao browser) e roda fora do site.
- **Credenciais da Amazon** (refresh token) nunca vão ao front. Hoje: env vars do worker. Multi-tenant: Supabase Vault, coluna cifrada.
- Rota `/api/sync/now` protegida por sessão + limite de 1 execução a cada 15 min.
- Backups automáticos do Supabase (Pro) ou `pg_dump` semanal via cron.

---

## 7. Fases de execução (com Claude Code)

Cada fase = um pedido ao Claude Code. Não pule para a próxima sem ver a anterior funcionando.

### Fase 0 — Fundação (1 sessão)
- `create-next-app` com TS, Tailwind, shadcn, ESLint; monorepo simples: `apps/web`, `apps/worker`, `packages/db` (tipos + client Supabase compartilhados).
- Migrations SQL do modelo acima (`supabase/migrations`), RLS, tabela `profiles` + `tenant_id`.
- Login funcionando com sua conta; rota protegida vazia.
- **Entregável:** você faz login e vê "Dashboard" em branco no localhost.

### Fase 1 — Pedidos → primeiro gráfico (1–2 sessões)
- Cliente SP-API no worker (LWA token cache, rate limiter, retry, `raw_payloads`).
- Backfill via relatório de pedidos (90 dias) + sync incremental Orders API.
- Tela "Visão geral" só com receita/pedidos/unidades por dia.
- **Entregável:** gráfico de vendas diárias real.

### Fase 2 — Margem (1–2 sessões)
- `sku_map` via relatório de listings + Catalog Items (EAN).
- Finances API → `financial_events`; Product Fees → `fee_estimates`.
- Views `v_product_unit_cost`, `v_order_item_margin`, `v_daily_pnl`.
- Cards de margem + tabela de P&L diário + tela Produtos.
- **Entregável:** margem por dia e por produto, com badge "estimado/real".

### Fase 3 — Tráfego e conversão (1 sessão)
- Pipeline de relatório assíncrono genérico (create → poll → download → parse gzip/JSON).
- `GET_SALES_AND_TRAFFIC_REPORT` diário → `traffic_daily`.
- Sessões, conversão e Buy Box na tela de produtos e no detalhe.

### Fase 4 — Publicidade (após aprovação da Ads API)
- Enquanto isso: gasto diário total via Finances API ("Cost of Advertising") já entra no P&L.
- Depois: Ads API reports v3 → `ads_daily`; tela Publicidade; ACOS/TACOS por ASIN.

### Fase 5 — Estoque, deploy e operação (1 sessão)
- Inventory → `inventory_snapshots`, alerta de ruptura.
- Deploy: web na Vercel, worker no Railway com `node-cron`; env vars; domínio próprio (opcional).
- Página de configurações + "Sincronizar agora" + log de sync.
- Alerta por e-mail/Telegram se um job falhar 2x seguidas.

### Fase 6 — Preparar para vender (futuro)
- Onboarding OAuth da Amazon (fluxo "Authorize" do Seller Central) em vez de refresh token manual.
- Credenciais no Vault por tenant; fila de jobs por tenant (BullMQ/Redis ou `pg-boss`).
- Cobrança (Stripe) e planos.

---

## 8. Cronograma de sync (worker)

| Job | Cron | Janela |
|---|---|---|
| orders_incremental | `*/120 min` | `LastUpdatedAfter` = último sync − 10 min |
| finances_incremental | `*/120 min` | `PostedAfter` = último sync − 1 dia (eventos chegam atrasados) |
| traffic_report | `0 6 * * *` | D-2 e D-1 (Amazon consolida com atraso) |
| ads_report | `0 7 * * *` | D-1 |
| inventory | `0 */6 * * *` | snapshot |
| listings_map | `0 5 * * *` | completo |
| fee_estimates | `0 5 * * *` | SKUs vendidos nos últimos 30 dias |

Horários em `America/Sao_Paulo`. Primeiro run faz backfill de 90 dias (ajustável).

---

## 9. Variáveis de ambiente

```
# web
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=

# worker
SUPABASE_URL=
SUPABASE_SERVICE_ROLE_KEY=
LWA_CLIENT_ID=
LWA_CLIENT_SECRET=
SPAPI_REFRESH_TOKEN=
SPAPI_MARKETPLACE_ID=A2Q3Y263D00KWC
SPAPI_SELLER_ID=
ADS_CLIENT_ID= / ADS_CLIENT_SECRET= / ADS_REFRESH_TOKEN= / ADS_PROFILE_ID=   # Fase 4
TENANT_ID=
TZ=America/Sao_Paulo
```

---

## 10. O que fazer hoje (antes de abrir o Claude Code)

1. **Solicitar acesso à Amazon Ads API** agora — é o único item com fila de aprovação.
2. No Seller Central → Apps & Services → Develop Apps: confirmar que o app tem os *roles* **Orders, Finance (Finance and Accounting), Reports (Selling Partner Insights / Brand Analytics), Inventory, Product Listing** e gerar o refresh token de self-authorization.
3. Conferir no Supabase se `products` tem EAN preenchido em 100% dos itens — é a chave de ligação com a Amazon.
4. Decidir `tax_pct` inicial (alíquota efetiva do seu regime) para a margem já sair realista.
5. Criar contas na Vercel e no Railway (ou Fly.io).

---

## 11. Riscos e como tratar

- **Pedido "Pending" sem preço** → grava sem valor, refaz quando `LastUpdated` mudar.
- **Taxa real ≠ estimada** → margem muda retroativamente nos primeiros 3–7 dias; mostrar badge e "última reconciliação".
- **Reembolsos tardios** → P&L do dia da venda pode cair semanas depois; tratar reembolso no dia do evento (não no dia da venda) e mostrar ambos.
- **SKU sem EAN mapeado** → tela de "produtos sem custo" para você resolver manualmente.
- **Rate limit / relatório falhando** → job marca erro em `sync_runs`, tenta de novo no próximo ciclo; nada quebra o site.
- **Ads API não aprovada** → P&L continua correto usando o custo de Ads da Finances API; só perde a quebra por campanha.
