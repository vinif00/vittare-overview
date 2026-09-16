-- ============================================================
-- 0047_fim_do_raw_por_evento.sql — para de inchar `financial_events` em vez de podar depois
--
-- A 0027 resolveu o estouro do free tier podando `financial_events.raw` (373 MB → 73 MB). Três
-- dias depois de rodar, a tabela já estava em 94 MB de novo. A poda diária funciona, mas não
-- resolve, por um motivo estrutural:
--
--   `update financial_events set raw = null` NÃO libera espaço. Em Postgres todo update escreve
--   uma linha nova e deixa a antiga morta — podar 120 mil linhas gordas cria 120 mil linhas
--   MORTAS do tamanho original. Só o VACUUM FULL devolve isso ao disco, ele tranca a tabela, e
--   precisa de espaço livre igual ao tamanho dela para reescrever. Num banco que está justamente
--   sem espaço, o conserto depende da coisa que está faltando.
--
-- Então em vez de podar melhor, a coluna deixa de ser escrita (mudança no `finances.ts` desta
-- mesma leva). Ela é redundante desde sempre:
--
--   (a) NENHUMA view lê `financial_events.raw` — reconferido em 16/09 em todas as migrations,
--       no worker e no web. As colunas `raw` realmente consumidas são `amazon_order_items.raw`
--       (0011, ShippingDiscount) e `ml_orders.raw` (0022, payments), e nenhuma é tocada aqui.
--   (b) a resposta crua da API continua inteira em `raw_payloads` (source='finances'), com 90
--       dias de retenção pela política da 0027.
--   (c) o mesmo bloco JSON era repetido linha a linha: um item com 6 tipos de taxa gravava 6
--       cópias da mesma ItemFeeList.
--
-- As 17.958 linhas que ainda tinham `raw` foram exportadas para
-- `backups/financial_events_raw_2026-09-16.ndjson` (25,9 MB) antes desta migration.
--
-- A coluna NÃO é removida aqui de propósito. `drop column` quebraria o job de finances enquanto
-- a versão antiga do worker ainda estiver no ar — o insert manda a chave e o PostgREST recusa a
-- linha inteira. Fica nula e sem uso; remover é um passo separado, depois do deploy.
-- ============================================================

-- ---------- 1. autovacuum apertado nas duas tabelas que mais giram ----------
-- O padrão do Postgres só dispara o autovacuum quando 20% da tabela está morta — em
-- `financial_events`, 28 mil linhas. Com 2%, ele passa muito mais cedo e o espaço morto volta a
-- ser reutilizável antes de virar inchaço permanente. Não devolve disco ao sistema (isso só o
-- VACUUM FULL faz), mas impede a tabela de crescer atrás de espaço que ela já tem.
alter table financial_events set (
  autovacuum_vacuum_scale_factor  = 0.02,
  autovacuum_analyze_scale_factor = 0.01
);

-- `raw_payloads` é o outro lado: a política da 0027 apaga linhas todo dia (pricing:itemOffers
-- sozinho são 79/dia). Delete também só marca como morto.
alter table raw_payloads set (
  autovacuum_vacuum_scale_factor  = 0.02,
  autovacuum_analyze_scale_factor = 0.01
);

-- ---------- 2. limpeza final do que sobrou ----------
-- Depois desta linha nenhuma linha de `financial_events` carrega `raw`, e o passo 2 do
-- `prune_raw()` passa a não achar nada para fazer — fica lá como rede de segurança, de graça,
-- caso uma versão antiga do worker volte a gravar por engano.
update financial_events
   set raw = null
 where raw is not null;

comment on column financial_events.raw is
  'SEM USO desde 0047 (16/09/2026). Nao e mais gravada pelo worker e nenhuma view a le. A resposta crua vive em raw_payloads (source=finances, 90 dias). Sera removida num passo separado.';

-- ============================================================
-- RODAR À MÃO depois desta migration, para devolver o disco.
--
-- ⚠️ UM COMANDO POR ABA, sozinho. O SQL Editor do Supabase envolve múltiplos statements numa
-- transação e `VACUUM` não roda dentro de transação: colar o bloco inteiro devolve
-- `ERROR: 25001: VACUUM cannot run inside a transaction block` e REVERTE a migration junto.
--
-- ⚠️ `vacuum full` reescreve a tabela num arquivo novo antes de apagar o velho: precisa de espaço
-- livre do tamanho da tabela. Com `financial_events` em 94 MB e ~256 MB livres, passa. Se um dia
-- não passar, use `vacuum` simples (sem FULL), que não devolve disco mas também não precisa dele.
--
--   select * from prune_raw();
--   vacuum full financial_events;
--   vacuum full raw_payloads;
--   analyze financial_events;
--
-- A reescrita zera as estatísticas do planejador; sem o `analyze` as consultas passam a estourar
-- o statement timeout de 8 s. Não é opcional.
-- ============================================================
