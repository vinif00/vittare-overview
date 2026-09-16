-- ============================================================
-- 0037_historico_de_buscas.sql — registra cada varredura do Product Finder
--
-- Até aqui a varredura não deixava rastro. A de 14/09/2026 só existe como prosa no
-- PLANO_SOURCING, e em 15/09 foi preciso DEDUZIR quais filtros tinham sido usados olhando o efeito
-- nos 595 candidatos — e a dedução mostrou que os filtros não tinham sido aplicados de forma
-- uniforme (128 dos 595 furavam o teto de avaliações, 11 furavam o de preço). Com o registro,
-- isso seria uma consulta em vez de uma investigação.
--
-- Três perguntas que esta tabela responde e que vão aparecer sempre:
--   1. O que é NOVO desde a última varredura desta categoria?
--   2. Esta categoria já foi tentada com estes filtros? (evita gastar token repetindo)
--   3. Mudar o filtro X melhorou ou piorou o rendimento? (comparar `total_results` entre corridas)
--
-- `asins` guarda a lista devolvida. São ~90 KB para as 8.739 de uma varredura inteira — barato
-- perto do que responde, e é o que permite o diff entre corridas. Mas entra na política de
-- retenção da 0027 desde já: a lição do `financial_events` (373 MB de `raw` que ninguém lia) é
-- para não repetir.
-- ============================================================

create table if not exists src_searches (
  tenant_id      uuid not null references tenants(id),
  search_id      bigint generated always as identity,
  source         text not null default 'keepa',
  marketplace    text not null default 'amazon',

  -- o que foi pedido
  category_id    text,
  category_name  text,
  filtros        jsonb not null,          -- o `selection` exato mandado ao /query
  filtros_hash   text not null,           -- md5 do `filtros`, para achar corrida equivalente

  -- o que voltou
  total_results  integer,                 -- quantos o Keepa DIZ que existem
  returned       integer,                 -- quantos vieram de fato (difere quando estoura o teto)
  asins          text[],
  truncado       boolean generated always as (total_results is not null
                                              and returned is not null
                                              and total_results > returned) stored,

  -- quanto custou
  tokens_consumed integer,
  tokens_left     integer,

  erro           text,                    -- preenchido quando a chamada falhou
  ran_at         timestamptz not null default now(),
  primary key (tenant_id, search_id)
);

create index if not exists src_searches_cat_idx  on src_searches(tenant_id, category_id, ran_at desc);
create index if not exists src_searches_hash_idx on src_searches(tenant_id, filtros_hash);

alter table src_searches enable row level security;
drop policy if exists src_searches_tenant on src_searches;
create policy src_searches_tenant on src_searches
  using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());
grant select, insert, update, delete on src_searches to authenticated, service_role;

-- Retenção do `asins`: 180 dias. Mais que os 45 do payload do Keepa porque aqui o dado é a própria
-- memória da varredura, não cache descartável — mas não é para sempre.
insert into raw_retention (source, keep_days, reason) values
  ('keepa:search', 180, 'lista de ASINs por varredura; permite diff entre corridas')
on conflict (source) do update set keep_days = excluded.keep_days, reason = excluded.reason;

create or replace function prune_src_searches()
returns bigint language plpgsql security definer
set search_path = public set statement_timeout = '5min'
as $$
declare n bigint;
begin
  update src_searches set asins = null
   where asins is not null
     and ran_at < now() - (select make_interval(days => keep_days)
                           from raw_retention where source = 'keepa:search');
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function prune_src_searches() from public, anon, authenticated;
grant  execute on function prune_src_searches() to service_role;

-- ---------- O histórico, legível ----------

create or replace view v_src_historico_buscas as
select
  s.tenant_id, s.search_id, s.ran_at,
  s.category_name, s.category_id,
  s.total_results, s.returned, s.truncado,
  s.tokens_consumed,
  -- os filtros que mais mudam entre corridas, extraídos para coluna
  (s.filtros->>'current_BUY_BOX_SHIPPING_gte')::numeric / 100 as preco_min,
  (s.filtros->>'current_BUY_BOX_SHIPPING_lte')::numeric / 100 as preco_max,
  (s.filtros->>'current_RATING_gte')::numeric / 10            as rating_min,
  s.filtros->>'current_COUNT_NEW_gte'                          as ofertas_min,
  s.filtros->>'buyBoxStatsAmazon30_lte'                        as amazon_bb_max,
  case when s.asins is null then 'podado' else 'guardado' end  as lista,
  s.erro,
  -- quanto esta corrida rendeu contra a anterior da MESMA categoria
  s.total_results - lag(s.total_results) over (
    partition by s.tenant_id, s.category_id order by s.ran_at) as variacao_vs_anterior
from src_searches s
order by s.ran_at desc;

grant select on v_src_historico_buscas to authenticated, service_role;

-- ---------- O que é novo desde a última vez ----------
-- Responde "o que apareceu nesta categoria desde a varredura anterior" sem precisar de mais token.

create or replace function src_asins_novos(p_category_id text)
returns table (asin text)
language sql stable
as $$
  with corridas as (
    select asins, ran_at,
           row_number() over (order by ran_at desc) as n
      from src_searches
     where tenant_id = current_tenant_id()
       and category_id = p_category_id
       and asins is not null
  )
  select a
    from unnest((select asins from corridas where n = 1)) as a
   where a not in (select unnest(coalesce((select asins from corridas where n = 2), '{}')))
$$;

grant execute on function src_asins_novos(text) to authenticated, service_role;
