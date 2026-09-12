# Painel Amazon Seller

Dashboard privado: vendas diárias, margem real, unidades por item/dia, conversão, estoque e cobertura — para uma conta seller da Amazon Brasil, cruzando a SP-API com o banco de produtos/compras que já existe no Supabase.

Documentos: `CONTEXT.md` (estado e decisões), `CLAUDE.md` (convenções para IA), `docs/PLANO_DASHBOARD_AMAZON.md` (plano completo).

## Setup

### 1. Supabase
1. No SQL Editor, rode em ordem `supabase/migrations/0001_init.sql`, `0002_views.sql`, `0003_rls.sql`, `0004_cost_from_stock.sql`, `0005_performance.sql`, `0006_cost_cache.sql`, `0007_nfe_sem_gtin.sql`, `0008_kits.sql`, `0009_pending_orders.sql`, `0010_sku_image.sql`, `0011_shipping_discount.sql`, `0012_pricing.sql`, `0013_returns.sql`, `0014_ads_spend_cache.sql`, `0015_bonificacao.sql`, `0016_bonificacao_vinculada.sql`.
2. O 0001 cria views sobre a sua tabela `itens_nfe` (mesmo banco, schema `public`). Se ela estiver em outro schema, ajuste `from itens_nfe` nas views `v_purchase_items` e `v_products`.
3. Copie o `id` gerado em `tenants` → `TENANT_ID`.
4. Authentication → Providers → Email: desligue "Enable sign ups". Authentication → Users: crie seu usuário.
5. Insira o perfil: `insert into profiles (id, tenant_id, email) values ('<id do usuário>', '<TENANT_ID>', 'seu@email');`
6. (Recomendado) Authentication → Multi-factor: ative TOTP.

### 2. Amazon
Seller Central → Apps & Services → Develop Apps → seu app → "Authorize" (self-authorization) → copie o **refresh token**. Pegue client id/secret em Login With Amazon. Seller ID = Merchant Token (Configurações da conta).

### 2b. Amazon Ads (opcional, Fase 4)
Security Profile em developer.amazon.com → Login with Amazon (mesma conta do Advanced Tools Center). Allowed Return URL: `http://localhost:8080/ads/callback`. Atribua o escopo `advertising::campaign_management` em advertising.amazon.com → My Apps. Depois `npm run ads:auth`.

### 3. Local
```bash
cp .env.example .env                              # worker — preencha os PLACEHOLDER
cp apps/web/.env.local.example apps/web/.env.local # site
npm install
npm run sync -- listings                          # primeiro: mapa SKU↔ASIN↔EAN
npm run sync -- orders                            # backfill (BACKFILL_DAYS)
npm run sync -- finances
npm run dev:web                                   # http://localhost:3000
```

### 4. Deploy
- **Worker → Railway** (ou Fly.io): novo serviço a partir do repo, Dockerfile em `apps/worker/Dockerfile` (contexto = raiz do repo). Env vars do `.env`. Ele expõe `:8080` com `/health`.
- **Site → Vercel**: importar repo, Root Directory `apps/web`, env vars de `.env.local.example` (`WORKER_URL` = domínio público do Railway).

## Jobs e horários (America/Sao_Paulo)
| Job | Quando | Fonte |
|---|---|---|
| orders + finances | a cada 2 h | Orders API, Finances API |
| inventory | a cada 6 h | FBA Inventory API |
| listings + fee_estimates | 05:00 | Relatório de listagens, Catalog Items, Product Fees |
| traffic | 06:00 | GET_SALES_AND_TRAFFIC_REPORT |
| ads | 07:00 | Ads API (Fase 4) |
