-- ============================================================
-- 0027_retencao_de_payloads.sql — Poda dos payloads brutos (o banco estourou o free tier)
--
-- Problema (13/09/2026): o banco chegou a 0,513 GB contra o limite de 0,5 GB do plano free do
-- Supabase. Passar do limite coloca o projeto em SOMENTE-LEITURA, o que para o worker inteiro.
--
-- Onde estava o espaço (medido linha a linha pela API):
--   financial_events   ~139.000 linhas × ~1.675 B  ≈ 167 MB  ← 77% de cada linha é a coluna `raw`
--   raw_payloads        ~20.000 linhas             ≈  17 MB
--   amazon_orders       ~12.800 linhas             ≈  16 MB
--   amazon_order_items  ~12.900 linhas             ≈  11 MB
--
-- O `raw` do financial_events é o vilão, e é redundante duas vezes:
--   (a) NENHUMA view lê `financial_events.raw` — conferido em todas as migrations. As únicas
--       colunas `raw` realmente consumidas são `amazon_order_items.raw` (0011, ShippingDiscount)
--       e `ml_orders.raw` (0022, payments). Essas duas NÃO são tocadas aqui.
--   (b) a resposta crua da API já está inteira em raw_payloads (source='finances').
--   (c) pior: o mesmo bloco JSON é repetido em cada linha do item — um item com 6 tipos de taxa
--       grava 6 linhas carregando a mesma ItemFeeList completa.
--
-- Mantemos 45 dias de `raw` porque o CONTEXT lista como risco aberto "conferir os nomes de
-- FeeType/ChargeType com dados reais e ajustar v_order_item_fees_real" — é o único uso legítimo
-- do campo, e 45 dias bastam para isso.
--
-- O vazamento contínuo é o `pricing:itemOffers`: o job pricing roda de hora em hora e grava 79
-- payloads de ~1 KB que ninguém lê. São ~2 MB/dia, ~60 MB/mês. Sem poda, o limite volta em semanas.
--
-- ⚠️ Esta migration NÃO devolve o espaço sozinha. Em Postgres, delete/update só marcam as linhas
-- como mortas; quem devolve o disco é o VACUUM FULL, que não pode rodar dentro de uma função nem
-- de uma transação. Rode o bloco do fim deste arquivo À MÃO, separado, depois desta migration.
-- ============================================================

-- ---------- Política de retenção ----------
-- Uma linha por source. Sem linha = fica para sempre (caso dos relatórios, que são leves).

create table if not exists raw_retention (
  source      text primary key,
  keep_days   int not null,
  reason      text
);

insert into raw_retention (source, keep_days, reason) values
  ('pricing:itemOffers', 7,  'job de hora em hora, ~2 MB/dia, nunca lido depois de virar sku_pricing'),
  ('order_items',        60, 'util para reprocessar item recente; o pedido em si fica em amazon_order_items'),
  ('orders',             60, 'idem'),
  ('finances',           90, 'unica copia crua dos eventos financeiros depois que o raw por linha e podado')
on conflict (source) do update
  set keep_days = excluded.keep_days, reason = excluded.reason;

-- ---------- Função de poda ----------
-- Devolve o que apagou, para o worker logar. statement_timeout alto: roda no cron, não é interativo.

create or replace function prune_raw()
returns table (o_que text, linhas bigint)
language plpgsql security definer
set search_path = public
set statement_timeout = '10min'
as $$
declare
  r record;
  n bigint;
begin
  -- 1. payloads brutos por source, conforme a política
  for r in select source, keep_days from raw_retention loop
    delete from raw_payloads p
     where p.source = r.source
       and p.fetched_at < now() - make_interval(days => r.keep_days);
    get diagnostics n = row_count;
    if n > 0 then
      o_que := 'raw_payloads:' || r.source; linhas := n; return next;
    end if;
  end loop;

  -- 2. o `raw` do financial_events fora da janela de conferência de FeeType
  update financial_events
     set raw = null
   where posted_date < now() - interval '45 days'
     and raw is not null;
  get diagnostics n = row_count;
  if n > 0 then
    o_que := 'financial_events.raw'; linhas := n; return next;
  end if;
end $$;

revoke execute on function prune_raw() from public, anon, authenticated;
grant  execute on function prune_raw() to service_role;

-- ============================================================
-- RODAR À MÃO, uma vez, DEPOIS desta migration.
--
-- ⚠️ UM COMANDO POR ABA, sozinho. O SQL Editor do Supabase envolve MÚLTIPLOS statements numa
-- transação, e `VACUUM` não roda dentro de transação: colar o bloco inteiro devolve
-- `ERROR: 25001: VACUUM cannot run inside a transaction block` E REVERTE O `prune_raw()` JUNTO —
-- a poda parece ter funcionado e não foi gravada. Com um único comando na aba, o editor manda em
-- autocommit e o VACUUM passa. (Não perca tempo com o truque de forçar a reescrita via
-- `alter table … alter column raw type jsonb using raw::jsonb`: o Postgres reconhece a conversão
-- como trivial, pula a reescrita e o tamanho não muda. Foi testado.)
--
-- Não é preciso pausar o worker: o VACUUM FULL tranca a tabela por alguns minutos e um job que
-- tente escrever nesse intervalo apenas falha e refaz no ciclo seguinte. Se quiser evitar até isso,
-- a janela livre de cron é entre :25 e :44 de qualquer hora (fuso São Paulo).
--
--   select * from prune_raw();          -- marca as linhas como mortas (não devolve disco ainda)
--   vacuum full financial_events;       -- é ele que devolve o disco
--   vacuum full raw_payloads;
--   analyze financial_events;           -- a reescrita zera as estatísticas; sem isto o planejador
--                                       -- escolhe planos ruins e consultas passam a estourar o timeout
--
-- Resultado real da primeira execução (13/09/2026): `financial_events` caiu de **373 MB para 73 MB**
-- (121.591 linhas com o `raw` podado, 18.154 mantidas na janela de 45 dias, total 139.745 — nenhuma
-- linha perdida, conferido contra as contagens de antes). O banco saiu de ~513 MB para ~200 MB.
--
-- Para ver onde o espaço está antes e depois:
--   select relname,
--          pg_size_pretty(pg_total_relation_size(c.oid)) as total,
--          pg_size_pretty(pg_relation_size(c.oid))       as dados,
--          pg_size_pretty(pg_indexes_size(c.oid))        as indices
--     from pg_class c join pg_namespace n on n.oid = c.relnamespace
--    where n.nspname = 'public' and c.relkind in ('r','m')
--    order by pg_total_relation_size(c.oid) desc limit 15;
-- ============================================================
