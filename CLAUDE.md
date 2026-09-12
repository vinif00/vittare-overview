# CLAUDE.md — instruções para agentes de IA (Claude Code, Cursor, Codex, etc.)

Leia `CONTEXT.md` primeiro. Ele tem o estado, as decisões e os próximos passos. Atualize-o ao terminar.

## Comandos
```bash
npm install                       # raiz (workspaces)
npm run typecheck                 # todos os pacotes
npm run build                     # db → worker → web
npm run dev:web                   # Next.js em http://localhost:3000 (precisa apps/web/.env.local)
npm run dev:worker                # worker com cron + HTTP :8080 (precisa .env na raiz)
npm run ads:auth                  # OAuth da Amazon Ads API (uma vez) → ADS_REFRESH_TOKEN, ADS_PROFILE_ID
npm run sync -- <job|all>         # roda um job uma vez: listings | orders | finances | fee_estimates | inventory | traffic | ads
```

## Convenções
- Compras/custo vêm da tabela do usuário `itens_nfe` via views `v_purchase_items`/`v_products` (0001). Não escreva nessa tabela.
- TypeScript strict, ESM (`"type": "module"`), imports relativos com sufixo `.js` no worker/db.
- Regras de negócio ficam em SQL (`supabase/migrations/0002_views.sql`). Não recalcule margem em TS/React.
- Toda tabela tem `tenant_id`; toda escrita do worker inclui `tenant_id: env().TENANT_ID`.
- Escritas são `upsert` por chave natural. Nunca `insert` puro em tabelas de dados da Amazon.
- Cada job usa `runJob(name, fn)` de `src/lib/syncRun.ts` (log em `sync_runs`, cursor em `sync_cursors`).
- Chamadas SP-API só via `spRequest({ op, path, query, body })`; `op` define o rate limit.
- Site: Server Components + Server Actions; leituras em `apps/web/lib/queries.ts`; nada de service role no web.
- UI em português (pt-BR), moeda BRL, fuso America/Sao_Paulo. Tailwind v4 com tokens em `globals.css`.
- Novas migrations: `supabase/migrations/000N_descricao.sql`, sempre `create or replace` / `if not exists`.

## Onde estão os placeholders
- `.env.example` → tudo marcado `PLACEHOLDER`.
- `apps/worker/src/jobs/ads.ts` → Fase 4, esqueleto comentado.
- `apps/worker/src/jobs/orders.ts` → `ordersBackfillReport` não implementado.

## Ao terminar uma sessão
1. `npm run typecheck` e `npm run build -w apps/web` devem passar.
2. Atualize `CONTEXT.md`: "Estado atual", "Próximos passos", "Histórico".
