# Plano: canal Mercado Livre (API ML + Supabase)

> **Duas regras que mandam neste plano:**
> 1. **Mercado Livre é um segundo site, apartado.** Tabelas próprias, views próprias, telas próprias, jobs próprios.
>    Nada de view unificada, nada de somar visitas, vendas ou estoque com a Amazon. A **única** coisa compartilhada
>    é o custo das notas fiscais (`itens_nfe` → `v_purchase_items` / `v_products` / `v_product_unit_cost_cached`), lido sem escrita.
> 2. **Nada do que já roda na Vercel e no Railway pode mudar.** A migration é aditiva (só `create table`/`create view`
>    com nome novo — zero `alter` e zero `create or replace` em objeto existente), o worker só liga os jobs do ML
>    quando as variáveis do ML existem, e o site só mostra o menu do ML quando a flag existe. Produção não tem nenhuma
>    das duas coisas → comportamento idêntico ao de hoje.
>
> Escopo: pedidos, taxas, itens, estoque Full e visitas/conversão. **Mercado Ads fora** (Fase F, se um dia interessar).
> Pré-leitura: `CONTEXT.md`.

## 1. O que a API do ML entrega

| Necessidade | Endpoint | Observações |
|---|---|---|
| Anúncios | `GET /users/{user_id}/items/search?status=active&search_type=scan` → `GET /items?ids=` (até 20) | `scan` usa `scroll_id`, sem o teto de 1000. Os endpoints antigos de busca **são desligados em 25/10/2026** — já nascer em `/items?ids=` |
| Pedidos | `GET /orders/search?seller={id}&order.date_last_updated.from=…&sort=date_desc&offset&limit=50` | JSON direto, sem relatório assíncrono. Traz `order_items[].sale_fee` (comissão) e `payments[]` |
| Detalhe | `GET /orders/{id}` | Dados pessoais do comprador não vêm mais no GET com ME2 |
| Frete | `GET /shipments/{id}` + `GET /shipments/{id}/costs` | `costs.senders[].cost` = o que **o vendedor** pagou; `receiver.cost` = o que o comprador pagou |
| Taxas reais | `GET /billing/integration/periods/key/{YYYY-MM-01}/group/ML/details?document_type=BILL` (linha a linha, com `order_id` e `item_id`) e `.../summary/details?group=ML&document_type=BILL` (totais por tipo) | Confirmado na conta: 12 períodos, ~5.000 linhas. A lista `/periods` devolve 404 — as chaves são geradas por mês. `document_type` é obrigatório. Rate limit bem mais apertado que o resto da API (429 fácil): buscar em série com pausa |
| Estoque Full | `GET /inventories/{inventory_id}/stock/fulfillment` (e `/operations`) | Resolver o `inventory_id` a partir do item; histórico de 12 meses |
| Visitas | `GET /items/{item_id}/visits/time_window?last=N&unit=day` | Únicas por dia, atraso de até **48 h**, janela máxima de **150 dias**, **uma chamada por item**. Confirmado: 32 anúncios em ~14 s |
| Devoluções | pedido `cancelled` + `GET /post-purchase/v1/claims/search` | Fase C |
| Tempo real (opcional) | Webhooks `orders_v2`, `items`, `shipments`, `stock-locations` | Fase E |

Três diferenças em relação à SP-API que mudam o código:

1. **Refresh token de uso único.** O `access_token` dura 6 h e cada renovação devolve **um novo refresh token**,
   invalidando o anterior. Não pode ficar no `.env` como o `ADS_REFRESH_TOKEN` — vive em `ml_credentials`,
   com renovação serializada. Se o token rotacionado se perder, é refazer o OAuth no navegador. Sem nenhuma
   chamada por 4 meses, a autorização morre.
2. **Sem relatório assíncrono.** Nada equivalente a `spapi/reports.ts` (create → poll → download → gunzip → TSV).
   O cliente é um `fetch` com Bearer, `offset/limit` e retry no 429.
3. **Rate limit generoso** (~1500 req/min por vendedor) — o token-bucket por operação do `spRequest` é desnecessário;
   basta limitar concorrência (~8) com backoff em 429/5xx.

## 2. O que é compartilhado (e só isso)

| Objeto | Uso pelo ML | Escrita? |
|---|---|---|
| `itens_nfe` → `v_purchase_items`, `v_products` | catálogo de produtos (EAN) e lotes de compra | nunca |
| `v_product_unit_cost_cached` (0004/0006) | **preço médio unitário por produto** — o mesmo número que a Amazon usa | nunca |
| `tenants`, `profiles`, `current_tenant_id()` | RLS e login (mesma conta, mesmo tenant) | nunca |
| `sync_runs`, `sync_cursors`, `raw_payloads` | log de execução, com `job` prefixado `ml_` | insert/update só de linhas `ml_*` |

**Tudo o mais é duplicado, não reaproveitado:** `sku_map` não é tocado (o ML tem o seu mapa dentro de `ml_items`),
`settings` não é tocado (o ML tem `ml_settings`), e nenhuma view existente é redefinida.

### O detalhe do custo, explicitado

`v_product_unit_cost` é "média das últimas N unidades compradas, **N = estoque na Amazon**" (0004). O ML lê esse
mesmo valor — é literalmente o mesmo preço médio das notas, como pedido. Duas consequências, ambas aceitáveis:

- Produto que existe nos dois canais: mesmo custo unitário nos dois dashboards. É o desejado.
- Produto que **só** é vendido no ML (sem estoque na Amazon): `N` fica nulo e a regra cai para o **último lote**
  (fallback que a 0004 já tem). Se isso incomodar, `ml_settings.cost_method` pode passar para `'avg'` (média
  ponderada de todas as compras) — sem tocar em nada da Amazon.

O caminho de N = estoque Full existe, mas exigiria uma segunda regra de custo para o mesmo produto físico.
Fora de escopo; se um dia for necessário, vira `v_ml_product_unit_cost` própria e ainda assim não mexe na Amazon.

## 3. Migration `0017_mercado_livre.sql` — aditiva, nada mais

Regra de ouro do arquivo: **só `create table if not exists` / `create index if not exists` / `create ... view` com
nome novo, `create policy` em tabela nova e uma `create or replace function refresh_ml_dashboard()` nova.**
Se aparecer um `alter table` numa tabela existente, um `create or replace view v_...` de view existente ou uma
alteração em `refresh_dashboard()`, o arquivo está errado. Aplicar essa migration no Supabase de produção não muda
uma linha do que a Amazon lê.

```sql
ml_credentials (tenant_id pk, ml_user_id, access_token, refresh_token, expires_at, updated_at)
  -- só service_role; nenhuma policy de select para authenticated

ml_settings (tenant_id pk, cost_method default 'stock', tax_pct default 0,
             lead_time_days default 30, coverage_target_days default 45, stock_alert_days default 14,
             timezone default 'America/Sao_Paulo', updated_at)
  -- cópia independente de settings: mudar o imposto do ML não mexe no da Amazon

ml_items (tenant_id, item_id, variation_id default '', pk (tenant_id, item_id, variation_id),
          seller_sku, inventory_id, product_id, units_per_sku numeric default 1,
          title, status, listing_type_id, logistic_type, price, available_quantity, sold_quantity,
          permalink, thumbnail, catalog_product_id, raw jsonb, synced_at)
  -- product_id = EAN (v_products); é o mapa SKU→produto do ML, equivalente ao sku_map da Amazon
  -- logistic_type: fulfillment (Full) | self_service (Flex) | drop_off | xd_drop_off | cross_docking

ml_orders (tenant_id, order_id, pk (tenant_id, order_id),
           date_created, date_closed, last_updated, status, status_detail,
           pack_id, shipping_id, buyer_nickname,
           total_amount, paid_amount, coupon_amount, shipping_cost_buyer, shipping_cost_seller,
           tags text[], raw jsonb, synced_at)

ml_order_items (tenant_id, order_item_id, pk (tenant_id, order_item_id),  -- order_id:item_id:variation_id
                order_id, item_id, variation_id, seller_sku, title,
                quantity, unit_price, full_unit_price, sale_fee, listing_type_id,
                raw jsonb, synced_at, fk (tenant_id, order_id) → ml_orders on delete cascade)

ml_billing_charges (tenant_id, charge_id, pk (tenant_id, charge_id),
                    period_key date, document_id, order_id, item_id,
                    charge_type, detail, amount, currency, charged_at, raw jsonb, synced_at)
  -- charge_id = stableId(period, document, linha) quando não houver id estável (padrão de financial_events)

ml_inventory_snapshots (tenant_id, snapshot_at, inventory_id, pk (tenant_id, snapshot_at, inventory_id),
                        item_id, seller_sku, available_qty, not_available_qty, total_qty,
                        not_available_detail jsonb, raw jsonb)

ml_visits_daily (tenant_id, date, item_id, pk (tenant_id, date, item_id), visits int, synced_at)
```

RLS em todas, no formato da 0003 (select por `current_tenant_id()`; `ml_credentials` sem select para `authenticated`;
update liberado só em `ml_settings` e `ml_items`, que são editáveis pela UI).

Índices: `ml_orders(tenant_id, date_created desc)`, `ml_order_items(tenant_id, seller_sku)`,
`ml_billing_charges(tenant_id, order_id)`, `ml_items(tenant_id, seller_sku)`, `ml_visits_daily(tenant_id, date desc)`.

## 4. Migration `0018_ml_views.sql` — as regras de negócio do ML

Espelham as da Amazon em intenção, mas são views separadas, com nomes próprios, lendo só tabelas `ml_*` + o custo compartilhado.

| View | Equivalente Amazon | Regra |
|---|---|---|
| `v_ml_sku_cost` | `v_sku_cost` | `ml_items` (product_id, units_per_sku) × `v_product_unit_cost_cached` |
| `v_ml_order_item_margin` | `v_order_item_margin` | receita − taxas − custo − imposto (detalhe abaixo) |
| `v_ml_daily_pnl` | `v_daily_pnl` | agregado por dia, sem coluna de ads |
| `v_ml_daily_units` | `v_daily_units` | unidades por SKU/dia |
| `v_ml_inventory_latest` / `v_ml_stock_coverage` | idem | estoque Full e cobertura, **só do Full** |
| `v_ml_item_conversion` | `traffic_daily` | `ml_visits_daily` × unidades vendidas por item/dia |
| `v_ml_product_summary_30d` | `v_product_summary_30d` | resumo por anúncio |

Margem (`v_ml_order_item_margin`):

- `net_revenue` = `unit_price × quantity` − rateio do cupom bancado pelo vendedor. Frete pago pelo comprador **não** é receita.
- `ml_fees` (negativo) = real quando houver `ml_billing_charges` do pedido; senão estimado =
  `−(sale_fee × quantity) − shipping_cost_seller`, com `fees_estimated = true` (o mês ainda não fechou).
- `acquisition_cost` = `v_ml_sku_cost.avg_unit_cost × units_per_sku × unidades não devolvidas`.
- `taxes` = `net_revenue × ml_settings.tax_pct`.
- `gross_margin` = soma dos anteriores. Pedido `cancelled` entra com receita e taxa zeradas e o custo de volta.

Cache: `mv_ml_order_item_margin` + view-porteira `v_ml_order_item_margin_cached`, no molde da 0005/0006 (RLS degrada
o plano e estoura os 8 s do PostgREST — já aconteceu duas vezes neste projeto), atualizado por uma função **nova**
`refresh_ml_dashboard()`. A `refresh_dashboard()` da Amazon **não é tocada**.

Conversão fica em view própria e a UI mostra "visitas únicas/dia (ML)". Não existe soma com as sessões da Amazon
em lugar nenhum do banco nem da tela — são métricas diferentes e canais diferentes.

## 5. Worker — como conviver com o que já roda no Railway

O worker é o mesmo processo, mas os jobs do ML **só existem quando as variáveis do ML existem**. Produção não tem
essas variáveis → nenhum cron novo é agendado, `runFullSync()` roda exatamente os mesmos 9 jobs de hoje.

```
apps/worker/src/lib/env.ts     ← ML_* todas .optional() (nunca required, senão o worker de produção quebra no boot)
                                 + mlConfigured(): boolean   (mesmo padrão do adsConfigured() que já existe)
apps/worker/src/meli/
  client.ts   ← mlRequest({ method, path, query, body }): token, backoff 429/5xx, concorrência limitada
  auth.ts     ← getAccessToken(): lê ml_credentials, renova se expires_at < agora+5min, grava o novo
                refresh token na mesma escrita (lock otimista por updated_at) e serializa com um mutex em memória
  paginate.ts ← offset/limit e scroll (search_type=scan)
apps/worker/src/ml-auth.ts     ← `npm run ml:auth`: imprime a URL, recebe o code em /ml/callback, grava ml_credentials
apps/worker/src/jobs/
  mlItems.ts    ← anúncios → ml_items (+ inventory_id do Full)
  mlOrders.ts   ← incremental por date_last_updated + backfill; frete via shipment
  mlBilling.ts  ← períodos → documentos → detalhes → ml_billing_charges (mês corrente e anterior)
  mlStock.ts    ← estoque Full → ml_inventory_snapshots
  mlVisits.ts   ← visitas por item, last=3&unit=day → ml_visits_daily
```

Pontos de contato com arquivos existentes (todos com guarda, todos reversíveis):

- `jobs/index.ts`: as chaves `ml_*` entram no `JOBS`, mas `FULL_SYNC_ORDER` só as inclui `if (mlConfigured())`.
- `index.ts`: o bloco de `cron.schedule` do ML fica dentro de `if (mlConfigured()) { … }`.
- `syncRun.ts`: `REFRESH_AFTER` ganha os jobs `ml_*`, mas eles chamam `refresh_ml_dashboard()` — a função da Amazon
  continua sendo chamada só pelos jobs da Amazon (um `if` no `refreshDashboard()` decidindo pelo prefixo do nome).

Cron do ML (só em dev, por enquanto):

```
0 */1 * * *   ml_orders     (barato, é JSON)
30 */6 * * *  ml_stock
10 5 * * *    ml_items
40 6 * * *    ml_visits     (dado de D-2 já consolidado)
0 9 * * *     ml_billing    (dia 3 de cada mês refaz o mês fechado)
```

Backfill de visitas: no primeiro run, `last=150&unit=day` por item (teto da API); depois, 3 dias. Cursor em `sync_cursors`.

## 6. Site — um segundo dashboard dentro do mesmo app

Rotas novas em `apps/web/app/(ml)/ml/*`, com **layout e navegação próprios** (Visão geral, Anúncios, Vendas diárias,
Estoque Full, Pedidos, Conversão, Configurações do ML). O grupo `(app)` da Amazon não é alterado — nem o layout,
nem as queries, nem as telas.

- `apps/web/lib/ml/queries.ts` — arquivo novo; nenhuma função de `lib/queries.ts` é modificada.
- O link para `/ml` no menu da Amazon só aparece com `NEXT_PUBLIC_ML_ENABLED=true`. Sem a variável (produção),
  a rota até existe mas ninguém chega nela e nada muda visualmente.
- `middleware.ts` já cobre `/ml` pelo matcher genérico (login continua valendo). Não precisa mexer.
- Uma faixa fixa no topo do dashboard do ML deixando claro qual canal está sendo visto — sem número da Amazon em
  lugar nenhum da tela, e vice-versa.

## 7. Testar em dev sem encostar em produção

Checklist, na ordem:

1. **Branch:** `git checkout -b feat/mercado-livre`. Nada vai para `main` até você decidir. Se o repo já estiver
   ligado à Vercel, o push da branch gera um **Preview deployment** com URL própria — a produção não é tocada.
   (Se preferir nem isso, é só não dar push enquanto testa.)
2. **Banco:** as migrations 0017/0018 são aditivas e podem ser aplicadas no mesmo projeto Supabase sem risco.
   Um projeto separado **não serve**, porque `itens_nfe` (o custo) vive nesse projeto — e é justamente o que os dois
   canais compartilham. Aplicar pelo SQL Editor, como sempre. Rollback: `drop table ml_* cascade` +
   `drop function refresh_ml_dashboard()`.
3. **Worker local:** as `ML_*` vão só em `apps/worker/.env` (local). O `.env` do Railway **não é alterado** →
   o worker de produção continua sem saber que o ML existe. Rodar sob demanda com
   `npm run sync -- ml_items` / `ml_orders` / `ml_stock` / `ml_visits` / `ml_billing`, que não sobe cron nenhum.
   Se quiser o cron do ML rodando local, `npm run dev:worker` com `RUN_ON_START=false`.
4. **Site local:** `NEXT_PUBLIC_ML_ENABLED=true` só em `apps/web/.env.local`. Na Vercel, não criar a variável.
5. **Redirect URI:** cadastrar as duas no DevCenter (`http://localhost:8080/ml/callback` para dev e a de produção
   para depois). O OAuth do ML roda na sua máquina; o token fica no banco e serve para os dois ambientes.
6. **Verificação de que nada mudou:** antes de mexer, `npm run typecheck` e `npm run build -w apps/web`;
   depois, os mesmos dois comandos, mais um confere na Visão geral da Amazon local (mesmos números de antes)
   e `git diff main --stat` mostrando que os arquivos existentes tocados são só os cinco com guarda da §5/§6.

Quando quiser ligar em produção: mergear a branch, adicionar as `ML_*` no Railway e `NEXT_PUBLIC_ML_ENABLED` na
Vercel. Desligar é remover as variáveis — o código volta a ficar inerte sem redeploy de nada da Amazon.

## 8. Fases

| Fase | Entrega | Estado |
|---|---|---|
| **A** | `ml_credentials`, `meli/client.ts`, `npm run ml:auth` | **feito** (12/09/2026) |
| **B** | migration 0017, `ml_items` + `ml_orders` + `mlStock` | **feito** — 32 anúncios, 872 pedidos, 15 no Full |
| **C** | `ml_billing` + migration 0018 (margem real, cobertura, resumo) + telas `/ml` | **feito** — 5.078 linhas de faturamento, 12 períodos |
| **D** | `ml_visits` + tela de conversão | **feito** — 150 dias de histórico, 1.338 dias-anúncio |
| **E** *(opcional)* | Webhooks `orders_v2`/`shipments` → `POST /ml/notifications`; cron cai para 6 h | C |
| **F** *(fora de escopo)* | Mercado Ads — endpoints legados desligados em 27/05/2026; a API nova usa ROAS, não ACOS | — |

A → B → C → D. A B já entrega um dashboard do ML utilizável; a C torna a margem confiável; a D responde
"por que esse anúncio não vende".

## 9. Variáveis de ambiente (só em `apps/worker/.env` local, por enquanto)

```bash
ML_CLIENT_ID=PLACEHOLDER          # app em https://developers.mercadolivre.com.br/devcenter
ML_CLIENT_SECRET=PLACEHOLDER
ML_USER_ID=PLACEHOLDER            # id numérico do vendedor (o `npm run ml:auth` imprime)
ML_SITE_ID=MLB
ML_REDIRECT_URI=https://vittare-overview-web.vercel.app/ml/callback
```

> **O ML não aceita `localhost` no redirect** (nem com https: "O endereço deve ser válido/conter https://").
> Usamos o domínio da Vercel com um caminho que não existe: o navegador para num 404 e o `ml:auth` só precisa
> do `code` que está na barra de endereços — a troca por token é um POST server-side. Nada é publicado na Vercel
> por causa disso.

E em `apps/web/.env.local`: `NEXT_PUBLIC_ML_ENABLED=true`.
O refresh token **não** vai no `.env` (é rotativo) — vive em `ml_credentials`. No DevCenter, a `redirect_uri`
precisa bater exatamente, e o app precisa de permissão de leitura de pedidos, itens, envios, faturamento e métricas.

## 10. Riscos e pontos em aberto

- **Refresh token de uso único**: duas renovações simultâneas invalidam a sessão. Mutex em memória + um retry que
  relê `ml_credentials` antes de desistir. Com duas instâncias de worker, virar advisory lock no Postgres.
- **Visitas são por item**: com ~50 anúncios é trivial; com centenas, o backfill de 150 dias é uma chamada por item —
  rodar em lotes com cursor por item.
- **Faturamento com atraso**: o mês corrente fica `fees_estimated = true` até fechar. Mesmo comportamento da Amazon.
- **Nomes de `charge_type`** variam (comissão, tarifa por venda, custo de envio, bonificação de frete). Como já
  aconteceu com `v_order_item_fees_real`, rodar `select distinct charge_type from ml_billing_charges` com dados reais
  antes de fechar os filtros da view.
- **Anúncio sem SKU** no ML fica sem `product_id` → `cost_missing`, igual à Amazon. A tela de Configurações do ML
  precisa do vínculo manual anúncio → produto (dá para reusar `apps/web/lib/match.ts` por semelhança de título).
- **Variações**: `variation_id` faz parte da chave em `ml_items` e `ml_order_items`; cada variação pode apontar para
  um `product_id` diferente.
- **Migração dos endpoints de busca de itens até 25/10/2026**: escrever `mlItems.ts` já em `/items?ids=`.
