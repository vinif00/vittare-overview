# Prompt para o bot de navegador — detalhar ASINs no Keepa

Cole o bloco abaixo como instrução do bot. Ele assume que o bot já tem: acesso ao navegador com a
sessão do Keepa logada, e as credenciais do Supabase (URL + service role key) configuradas.

O `<TENANT_ID>` é `4b07f169-0fc0-4fef-b137-7dc9537fd0bd`.

---

> **Antes de começar, confira o schema.** `src_candidates` tem **41 colunas**, das quais você
> escreve **40** — conferido em 16/09/2026, depois da migration 0050.
>
> A que você NÃO escreve é `origem_ean`: ela é **gerada pelo banco** a partir do prefixo GS1 do EAN
> (789/790 = Brasil) e escrever nela dá erro. `brand_id` e a tabela `src_brands` não existem mais.
>
> Se a inspeção mostrar número diferente de 41, ou faltar alguma das 40 que você escreve, pare e
> avise — aí é drift de verdade. Conferir em vez de confiar neste documento é o comportamento
> certo; este aviso existe para você saber o que esperar encontrar.

## Objetivo

Todo dia, pegar até 10.000 ASINs que a busca do Keepa já encontrou mas que ainda não foram
detalhados, passar pelo Product Viewer do Keepa, e gravar o resultado na tabela `src_candidates`
do Supabase.

## Passo 1 — Buscar os ASINs pendentes

Consulte a view `v_src_asins_pendentes`, que já devolve só o que falta detalhar:

```
GET {SUPABASE_URL}/rest/v1/v_src_asins_pendentes?select=asin&limit=10000
Headers: apikey: {SERVICE_ROLE_KEY}
         Authorization: Bearer {SERVICE_ROLE_KEY}
```

Em SQL, se preferir:

```sql
select asin from v_src_asins_pendentes limit 10000;
```

**Se vier vazio, pare — não há nada a fazer hoje.** Não invente ASINs, não repita os de ontem.

O limite de 10.000 é da interface do Keepa. Se a fila for maior, o resto fica para amanhã: como o
passo 3 grava o que foi lido, a consulta do dia seguinte já exclui sozinha o que entrou hoje.

## Passo 2 — Product Viewer do Keepa

1. Abra `https://keepa.com/#!viewer`
2. Cole a lista de ASINs (um por linha) no campo de entrada
3. Marque o domínio **Amazon.com.br**
4. Configure as colunas **exatamente** com estas 29, nesta ordem:

```
Locale · Image · Title · Item Highlights · Sales Rank: 90 days avg. ·
Monthly Sales Trends: Bought in past month · Reviews: Rating · Reviews: Rating Count ·
Reviews: Rating Count - 30 days avg. · Reviews: Rating Count - 90 days avg. ·
Reviews: Rating Count - 180 days avg. · Reviews: Rating Count - 365 days avg. ·
Buy Box: Current · Buy Box: 90 days avg. · Buy Box: % Amazon 90 days ·
Buy Box: Flipability 90 days · FBA Pick&Pack Fee · Referral Fee % ·
New Offer Count: Current · Categories: Root · Categories: Sub · Categories: Tree ·
ASIN · Product Codes: EAN · Brand · Package: Dimension (cm³) · Package: Weight (g) ·
Item: Dimension (cm³) · Item: Weight (g)
```

5. Exporte em CSV

**Se o CSV vier com colunas diferentes destas, PARE e avise.** O mapeamento do passo 3 depende
delas; gravar com outro layout põe dado na coluna errada em silêncio.

## Passo 3 — Gravar em `src_candidates`

Uma linha do CSV vira uma linha da tabela. Faça **upsert**, nunca insert puro:

```
POST {SUPABASE_URL}/rest/v1/src_candidates?on_conflict=tenant_id,source,external_id
Headers: apikey / Authorization / Content-Type: application/json
         Prefer: resolution=merge-duplicates,return=minimal
```

Envie em lotes de até 500 linhas. **Todas as linhas do mesmo lote precisam ter exatamente as mesmas
chaves** — o PostgREST recusa o lote inteiro com `All object keys must match` se faltar uma. Onde
não houver valor, mande `null` explicitamente.

### Campos fixos, em toda linha

| campo | valor |
|---|---|
| `tenant_id` | `4b07f169-0fc0-4fef-b137-7dc9537fd0bd` |
| `source` | `keepa` |
| `marketplace` | `amazon` |
| `synced_at` | timestamp ISO do momento da importação |

### Mapa das 29 colunas

| coluna do CSV | campo | tipo |
|---|---|---|
| `ASIN` | `external_id` | text — **chave, se faltar pule a linha** |
| `Locale` | `locale` | text |
| `Image` | `image_url` | text — **só a 1ª URL**, o campo vem com várias separadas por `;` |
| `Title` | `title` | text — corte em 300 caracteres |
| `Item Highlights` | `item_highlights` | text |
| `Brand` | `brand_raw` | text |
| `Product Codes: EAN` | `ean` | text — mantenha como texto, zeros à esquerda importam |
| `Categories: Root` | `category_root` | text |
| `Categories: Sub` | `category_name` | text |
| `Categories: Tree` | `category_tree` | text |
| `Buy Box: Current` | `price` | numeric |
| `Buy Box: 90 days avg.` | `price_90d_avg` | numeric |
| `Buy Box: % Amazon 90 days` | `amazon_bb_pct` | numeric |
| `Buy Box: Flipability 90 days` | `flipability_90d` | int |
| `Referral Fee %` | `referral_fee_pct` | numeric |
| `FBA Pick&Pack Fee` | `fba_fee` | numeric |
| `New Offer Count: Current` | `offer_count` | int |
| `Sales Rank: 90 days avg.` | `sales_rank_90d` | int |
| `Monthly Sales Trends: Bought in past month` | `monthly_sold` | int |
| `Reviews: Rating` | `rating` | numeric |
| `Reviews: Rating Count` | `reviews_count` | int |
| `Reviews: Rating Count - 30 days avg.` | `reviews_avg_30d` | int |
| `Reviews: Rating Count - 90 days avg.` | `reviews_avg_90d` | int |
| `Reviews: Rating Count - 180 days avg.` | `reviews_avg_180d` | int |
| `Reviews: Rating Count - 365 days avg.` | `reviews_avg_365d` | int |
| `Package: Dimension (cm³)` | `package_dim_cm3` | int |
| `Package: Weight (g)` | `weight_g` | int |
| `Item: Dimension (cm³)` | `item_dim_cm3` | int |
| `Item: Weight (g)` | `item_weight_g` | int |

### Campos que NÃO vêm do CSV — deixe nulos

A tabela tem colunas que não são do export. Não tente derivá-las nem preencher com zero:

| campo | por quê |
|---|---|
| `reviews_delta_30`, `reviews_delta_90` | são avaliações/mês CALCULADAS depois (`reviews_count` − `reviews_avg_*`, normalizado). Não confunda com `reviews_avg_*`, que são os valores crus de cada janela e esses SIM vêm do CSV |
| `category_id` | o CSV traz só os nomes da categoria, não o id numérico |
| `status`, `discarded_reason`, `first_seen_at` | de outros processos |

### Campos derivados

| campo | como calcular |
|---|---|
| `amazon_sells` | `true` se `amazon_bb_pct > 10`, `false` se `<= 10`, `null` se vazio |

### O que NÃO enviar, por dois motivos diferentes

**`brand_id` não existe mais** (migration 0050). Não derive, não mande a chave nem como `null`. A
normalização da marca virou `marca_chave()` no banco, então `brand_raw` deve ir **cru, como o Keepa
devolve** — sem maiúscula, sem tirar acento, sem limpeza. É a grafia original que a `v_src_brands`
usa para escolher o rótulo da marca.

**`origem_ean` existe mas é somente leitura.** É coluna gerada: o banco calcula pelo prefixo GS1 do
EAN (789/790 = Brasil). Escrever nela dá erro.

**A tabela `src_brands` não existe mais.** Foi substituída pela view `v_src_brands`, derivada de
`src_candidates`. Não upserte, não recrie.

### Regras de conversão — as que mais dão erro

**Vazio vira `null`, NUNCA zero.** O CSV usa `""` e `"-"` para ausente. Zero significa "não vende
nada"; a verdade é "não sei". Confundir os dois corrompe toda análise de demanda.

**Percentuais vêm com o símbolo:** `"12 %"` → `12`. `"0 %"` → `0`.

**Decimal com ponto:** `"631.73"` → `631.73`. Se aparecer vírgula, troque por ponto.

**O CSV tem aspas, vírgulas e quebras de linha DENTRO dos campos.** Use um parser de CSV de
verdade, não `split(",")`.

**BOM no início do arquivo:** remova o `﻿` antes de ler o cabeçalho.

## Passo 4 — Conferir e reportar

Depois de gravar, confira e informe:

```sql
select count(*) as importados_hoje
  from src_candidates
 where synced_at::date = current_date;

select count(*) as ainda_pendentes from v_src_asins_pendentes;
```

Reporte: quantos ASINs foram pedidos, quantas linhas o CSV trouxe, quantas foram gravadas, quantas
foram puladas (e por quê), e quantos ainda restam na fila.

**Se o número de linhas gravadas for muito menor que o de ASINs pedidos, avise.** O Keepa às vezes
não devolve todos — e essa diferença é informação, não erro a esconder.

## O que NÃO fazer

- Não preencher campo que o CSV não trouxe com valor inventado ou com zero
- Não apagar nem sobrescrever linhas de outras fontes: o upsert é por `(tenant_id, source, external_id)`
- Não mexer em `status`, `discarded_reason` nem `first_seen_at` — são de outros processos
- Não rodar mais de uma vez por dia sem checar a fila antes: o limite é da UI do Keepa, não do banco
